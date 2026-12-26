import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import manifest from "../../rin.plugin.json" with { type: "json" };
import { FRIEND_CIRCLE_CRON_ID, type ParsedFeedItem } from "../lib/types.ts";
import { ensureFriendCircleTables, readWithFriendCircleSchemaFallback } from "../migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "../server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "../server/public-routes.ts";
import { createSource, persistSourceSyncSuccess } from "../server/repository.ts";
import { createFriendCircleRoutes } from "../server/routes.ts";
import { importFromFriendsTable } from "../server/sync.ts";
import { friendCircleServerPlugin } from "../server.ts";
import { buildCircleMirrorPaths, friendCircleSsrPlugin } from "../ssr.tsx";

const DDL_OR_WRITE_RE = /^\s*(CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE|REPLACE)\b/i;

function createSqliteD1() {
  const raw = new Database(":memory:");
  const makeStmt = (sql: string, params: unknown[] = []): RinD1PreparedStatement => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStmt(sql, nextParams);
      },
      async first<T = Record<string, unknown>>() {
        return (raw.query(sql).get(...(params as never[])) as T | null | undefined) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        return {
          results: raw.query(sql).all(...(params as never[])) as T[],
          success: true,
          meta: {},
        };
      },
      async run() {
        const prepared = raw.query(sql);
        if (/\bRETURNING\b/i.test(sql)) {
          const results = prepared.all(...(params as never[]));
          return { results, success: true, meta: { changes: results.length } };
        }
        const info = prepared.run(...(params as never[]));
        return { results: [], success: true, meta: { changes: info.changes } };
      },
    };
    return stmt as unknown as RinD1PreparedStatement;
  };

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    async batch(statements: RinD1PreparedStatement[]) {
      const results = [];
      for (const s of statements) results.push(await s.all());
      return results;
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as RinD1Database;

  return { db, raw };
}

function wrapTrackedDb(db: RinD1Database, options?: { blockWrites?: boolean; errorMsg?: string }) {
  const executedSqls: string[] = [];
  const errMsg = options?.errorMsg ?? "D1_ERROR: daily row write limit exceeded";

  const wrapStmt = (stmt: unknown, sql: string): unknown => {
    const s = stmt as {
      bind: (...args: unknown[]) => unknown;
      first: () => Promise<unknown>;
      all: () => Promise<unknown>;
      run: () => Promise<unknown>;
    };
    const record = () => {
      executedSqls.push(sql);
      if (options?.blockWrites && DDL_OR_WRITE_RE.test(sql)) {
        throw new Error(errMsg);
      }
    };
    return {
      _raw: s,
      _sql: sql,
      bind: (...args: unknown[]) => wrapStmt(s.bind(...args), sql),
      first: () => {
        record();
        return s.first();
      },
      all: () => {
        record();
        return s.all();
      },
      run: () => {
        record();
        return s.run();
      },
    };
  };

  const wrappedDb = {
    prepare: (sql: string) => wrapStmt(db.prepare(sql), sql),
    async batch(stmts: Array<{ _raw: RinD1PreparedStatement; _sql: string }>) {
      for (const s of stmts) {
        executedSqls.push(s._sql);
        if (options?.blockWrites && DDL_OR_WRITE_RE.test(s._sql)) {
          throw new Error(errMsg);
        }
      }
      return db.batch(stmts.map((s) => s._raw));
    },
  } as unknown as RinD1Database;

  return {
    db: wrappedDb,
    executedSqls,
    resetSqls: () => {
      executedSqls.length = 0;
    },
    writeOrDdlSqls: () => executedSqls.filter((s) => DDL_OR_WRITE_RE.test(s)),
  };
}

function createAdminApp(db: RinD1Database) {
  const app = new Router<ServerEnv>();
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as never);
    }
    return c.json({ error: { code: "INTERNAL", message: String(err) } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("rawDb", db as never);
    c.set("user", { id: 1, role: "admin" } as never);
    return next();
  });
  app.route(
    "/",
    createFriendCircleRoutes(() => db),
  );
  return app;
}

describe("Wave 2: zero-DDL reads, unified quota 503, diff sync, import errors, and a11y", () => {
  test("readWithFriendCircleSchemaFallback swallows missing schema and rethrows other errors", async () => {
    const { db, raw } = createSqliteD1();
    const res = await readWithFriendCircleSchemaFallback(db, async () => {
      throw new Error("no such table: friend_circle_items");
    }, ["fallback"]);
    expect(res).toEqual(["fallback"]);
    await expect(
      readWithFriendCircleSchemaFallback(db, async () => {
        throw new Error("boom");
      }, []),
    ).rejects.toThrow("boom");
    raw.close();
  });

  test("cold read-only D1 executes zero PRAGMA/DDL across GET, SSR, MCP, and cron", async () => {
    const { db, raw } = createSqliteD1();
    const tracked = wrapTrackedDb(db, { blockWrites: true });

    // Public GET routes
    const pub = createFriendCirclePublicRoutes(() => tracked.db);
    expect((await pub.fetch(new Request("https://site.example/channels"))).status).toBe(200);
    expect(
      (await pub.fetch(new Request("https://site.example/channels/circle/items"))).status,
    ).toBe(404);
    const pubItems = await pub.fetch(new Request("https://site.example/items"));
    expect(pubItems.status).toBe(200);
    expect(((await pubItems.json()) as { items: unknown[] }).items).toEqual([]);
    const pubRandom = await pub.fetch(new Request("https://site.example/random"));
    expect(pubRandom.status).toBe(302);
    expect(pubRandom.headers.get("Location")).toBe("/circle");

    // Admin GET routes
    const admin = createAdminApp(tracked.db);
    for (const path of ["/sources", "/items", "/channels"]) {
      const res = await admin.fetch(new Request(`https://site.example${path}`));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { items: unknown[] }).items).toEqual([]);
    }

    // MCP list
    const listTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "list_friend_circle")!;
    const mcpRes = await listTool.execute(
      { page: 1, pageSize: 10 },
      {
        origin: "https://site.example",
        headers: new Headers(),
        user: null,
        authMode: null,
        sessionId: null,
        rawDb: tracked.db,
        internalFetch: async () => new Response(),
      },
    );
    expect((mcpRes.data as { items: unknown[]; total: number }).total).toBe(0);

    // SSR mirrorPaths, circle page, and random redirect
    expect(await buildCircleMirrorPaths({ db: tracked.db, locales: ["zh-CN", "en"] })).toEqual([]);
    const pages = new Map<string, SsrPageDefinition<unknown>>();
    friendCircleSsrPlugin.apply(
      {
        require: () => ({
          addPage: (def: SsrPageDefinition<unknown>) => {
            pages.set(def.id, def);
            return () => {};
          },
          addNavItem: () => () => {},
        }),
        onDispose: () => {},
      } as never,
      {},
    );
    const circleLoaded = await pages.get("friend-circle")!.load(
      {
        path: "/circle",
        url: new URL("https://site.example/circle"),
        db: tracked.db,
        site: {},
        preloadedSite: {},
      },
      { routePath: "/circle", page: "1" },
    );
    expect((circleLoaded!.data as { items: unknown[] }).items).toEqual([]);
    const randomLoaded = await pages.get("friend-circle-random")!.load(
      {
        path: "/circle/random",
        url: new URL("https://site.example/circle/random"),
        db: tracked.db,
        site: {},
        preloadedSite: {},
      },
      { routePath: "/circle" },
    );
    expect(randomLoaded?.rawResponse?.status).toBe(302);
    expect(randomLoaded?.rawResponse?.headers?.Location).toBe("/circle");

    // Idle cron
    let cronHandler: ((ctx: Record<string, unknown>) => Promise<void>) | undefined;
    friendCircleServerPlugin.apply(
      {
        require: (name: string) =>
          name === "db" ? { raw: tracked.db } : { route: () => () => {} },
        service: (name: string) => {
          if (name === "queue")
            return {
              register: () => () => {},
              enqueue: async () => "queue",
              enqueueBatch: async () => "queue",
            };
          if (name === "cron")
            return {
              register: (id: string, fn: (ctx: Record<string, unknown>) => Promise<void>) => {
                if (id === FRIEND_CIRCLE_CRON_ID) cronHandler = fn;
                return () => {};
              },
            };
          return undefined;
        },
        onDispose: () => {},
      } as never,
      {},
    );
    await expect(cronHandler!({ db: tracked.db, env: {}, execCtx: undefined })).resolves.toBe(
      undefined,
    );

    expect(tracked.writeOrDdlSqls()).toHaveLength(0);
    raw.close();
  });

  test("admin mutations and inline sync return 503 + X-Rin-Degraded on D1 write quota", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "QuotaSrc",
      siteUrl: "https://q.example",
      feedUrl: "https://q.example/rss.xml",
    });

    const quotaTracked = wrapTrackedDb(db, { blockWrites: true });
    const app = createAdminApp(quotaTracked.db);

    const requests = [
      new Request("https://site.example/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "New",
          siteUrl: "https://new.example",
          feedUrl: "https://new.example/feed.xml",
        }),
      }),
      new Request(`https://site.example/sources/${src.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Renamed" }),
      }),
      new Request(`https://site.example/sources/${src.id}`, { method: "DELETE" }),
      new Request("https://site.example/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: "apps2", routePath: "/apps2", title: "Apps 2" }),
      }),
      new Request("https://site.example/channels/1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Updated" }),
      }),
      new Request("https://site.example/channels/1", { method: "DELETE" }),
      new Request("https://site.example/items/1/status", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "blocked" }),
      }),
      new Request("https://site.example/items/batch-status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [1], status: "approved" }),
      }),
    ];

    for (const req of requests) {
      const res = await app.fetch(req);
      expect({ url: req.url, method: req.method, status: res.status }).toEqual({
        url: req.url,
        method: req.method,
        status: 503,
      });
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      expect(res.headers.get("X-Rin-Skip-D1-Bookmark")).toBe("1");
    }

    // Inline POST /sources/:id/sync returns 503 + X-Rin-Degraded on quota skip
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        `<?xml version="1.0"?><rss version="2.0"><channel><item><guid>1</guid><title>T</title><link>https://q.example/1</link></item></channel></rss>`,
        { status: 200 },
      )) as unknown as typeof fetch;
    try {
      const syncRes = await app.fetch(
        new Request(`https://site.example/sources/${src.id}/sync`, { method: "POST" }),
      );
      expect(syncRes.status).toBe(503);
      expect(syncRes.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
      expect(syncRes.headers.get("X-Rin-Skip-D1-Bookmark")).toBe("1");
    } finally {
      globalThis.fetch = originalFetch;
    }

    raw.close();
  });

  test("persistSourceSyncSuccess skips unchanged item UPSERTs and pruning DELETEs", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "DiffSrc",
      siteUrl: "https://diff.example",
      feedUrl: "https://diff.example/rss.xml",
    });

    const feedItems: ParsedFeedItem[] = Array.from({ length: 20 }, (_, i) => ({
      guid: `g-${i}`,
      title: `Title ${i}`,
      link: `https://diff.example/${i}`,
      summary: `Summary ${i}`,
      author: "Author",
      publishedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
      meta: i === 0 ? { version: "1.0.0" } : null,
    }));

    const tracked = wrapTrackedDb(db);
    await persistSourceSyncSuccess(tracked.db, src.id, feedItems, "2026-12-20T00:00:00.000Z");
    const firstWrites = tracked.writeOrDdlSqls();
    expect(firstWrites.filter((s) => /INSERT INTO friend_circle_items/i.test(s))).toHaveLength(20);
    expect(firstWrites.filter((s) => /DELETE FROM friend_circle_items/i.test(s))).toHaveLength(0);

    // Second sync with identical items and same timestamp -> 0 writes!
    tracked.resetSqls();
    const countSame = await persistSourceSyncSuccess(
      tracked.db,
      src.id,
      feedItems,
      "2026-12-20T00:00:00.000Z",
    );
    expect(countSame).toBe(20);
    expect(tracked.writeOrDdlSqls()).toHaveLength(0);

    // Third sync with identical items and newer timestamp -> 0 item UPSERTs/DELETEs, 1 source UPDATE
    tracked.resetSqls();
    await persistSourceSyncSuccess(tracked.db, src.id, feedItems, "2026-12-20T01:00:00.000Z");
    const thirdWrites = tracked.writeOrDdlSqls();
    expect(thirdWrites.filter((s) => /INSERT INTO friend_circle_items/i.test(s))).toHaveLength(0);
    expect(thirdWrites.filter((s) => /DELETE FROM friend_circle_items/i.test(s))).toHaveLength(0);
    expect(thirdWrites.filter((s) => /UPDATE friend_circle_sources/i.test(s))).toHaveLength(1);

    // Fourth sync with 1 modified item -> exactly 1 item UPSERT, 0 DELETEs
    tracked.resetSqls();
    const modified = feedItems.map((it, idx) => (idx === 5 ? { ...it, title: "Updated 5" } : it));
    await persistSourceSyncSuccess(tracked.db, src.id, modified, "2026-12-20T02:00:00.000Z");
    const fourthWrites = tracked.writeOrDdlSqls();
    expect(fourthWrites.filter((s) => /INSERT INTO friend_circle_items/i.test(s))).toHaveLength(1);
    expect(fourthWrites.filter((s) => /DELETE FROM friend_circle_items/i.test(s))).toHaveLength(0);

    raw.close();
  });

  test("importFromFriendsTable only skips UNIQUE constraints and rethrows quota/DB errors", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    raw.exec(`
      CREATE TABLE friends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        site_url TEXT NOT NULL,
        rss_url TEXT,
        avatar_url TEXT,
        status TEXT NOT NULL DEFAULT 'approved'
      );
      INSERT INTO friends (name, site_url, rss_url, status) VALUES
        ('DupFriend', 'https://dup.example', 'https://dup.example/feed.xml', 'approved'),
        ('QuotaFriend', 'https://quota.example', 'https://quota.example/feed.xml', 'approved');
    `);

    const uniqueFailDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        if (!/INSERT INTO friend_circle_sources/i.test(sql)) return inner;
        return {
          bind(...args: unknown[]) {
            return {
              first: async () => {
                if (String(args[2]).includes("dup.example")) {
                  throw new Error(
                    "UNIQUE constraint failed: friend_circle_sources.channel_id, friend_circle_sources.feed_url",
                  );
                }
                throw new Error("D1_ERROR: daily row write limit exceeded");
              },
            };
          },
        };
      },
    } as unknown as RinD1Database;

    await expect(importFromFriendsTable(uniqueFailDb, { discover: false })).rejects.toThrow(
      "D1_ERROR",
    );

    // Pure UNIQUE conflict is counted as skipped without throwing
    const onlyDupDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        if (!/INSERT INTO friend_circle_sources/i.test(sql)) return inner;
        return {
          bind: () => ({
            first: async () => {
              throw new Error(
                "UNIQUE constraint failed: friend_circle_sources.channel_id, friend_circle_sources.feed_url",
              );
            },
          }),
        };
      },
    } as unknown as RinD1Database;
    expect(await importFromFriendsTable(onlyDupDb, { discover: false })).toEqual({
      imported: 0,
      skipped: 2,
      tableFound: true,
    });

    raw.close();
  });

  test("manifest, a11y focus-visible, reduced-motion, and aria-hidden icon link", async () => {
    expect((manifest as { affectsPublicSite?: boolean }).affectsPublicSite).toBe(true);
    const styles = await Bun.file(new URL("../styles.less", import.meta.url)).text();
    expect(styles).toContain(":focus-visible");
    expect(styles).toContain("prefers-reduced-motion: reduce");

    const sourceRow = await Bun.file(new URL("../admin/SourceRow.vue", import.meta.url)).text();
    expect(sourceRow).toContain(":focus-visible");
    expect(sourceRow).toContain("prefers-reduced-motion: reduce");

    const cards = await Bun.file(new URL("../ssr/circle-cards.tsx", import.meta.url)).text();
    expect(cards).toContain('class="rin-circle-product-icon-wrap"');
    expect(cards).toContain('aria-hidden="true"');
    expect(cards).not.toContain("aria-label={item.title}");
  });
});
