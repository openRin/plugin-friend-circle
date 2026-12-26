import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import { FRIEND_CIRCLE_CRON_ID, FRIEND_CIRCLE_FETCH_TASK } from "../lib/types.ts";
import {
  ensureFriendCircleTables,
  FRIEND_CIRCLE_MIGRATIONS,
  isD1ReadOnlyOrQuotaError,
} from "../migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "../server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "../server/public-routes.ts";
import { createSource, persistSourceSyncSuccess } from "../server/repository.ts";
import { syncSingleSource } from "../server/sync.ts";
import { friendCircleServerPlugin } from "../server.ts";
import { friendCircleSsrPlugin } from "../ssr.tsx";

function createSqliteD1(): { db: RinD1Database; raw: Database } {
  const raw = new Database(":memory:");
  const makeStmt = (sql: string, params: unknown[] = []): RinD1PreparedStatement => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStmt(sql, nextParams);
      },
      async first<T = Record<string, unknown>>() {
        const row = raw.query(sql).get(...(params as never[])) as T | null | undefined;
        return row ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const results = raw.query(sql).all(...(params as never[])) as T[];
        return { results, success: true, meta: {} };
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

function wrapWriteBlockedD1(
  db: RinD1Database,
  options?: { errorMessage?: string; onSql?: (sql: string) => void },
): { db: RinD1Database; writeOrPragmaSqls: string[]; allSqls: string[] } {
  const errorMessage = options?.errorMessage ?? "D1_ERROR: daily row write limit exceeded";
  const writeOrPragmaSqls: string[] = [];
  const allSqls: string[] = [];
  const writeOrPragmaRe = /^\s*(CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE|REPLACE)\b/i;

  const wrapStmt = (stmt: unknown, sql: string, isBlocked: boolean): unknown => {
    const s = stmt as {
      bind: (...args: unknown[]) => unknown;
      first: () => Promise<unknown>;
      all: () => Promise<unknown>;
      run: () => Promise<unknown>;
    };
    const guard = () => {
      allSqls.push(sql);
      options?.onSql?.(sql);
      if (isBlocked) {
        writeOrPragmaSqls.push(sql);
        throw new Error(errorMessage);
      }
    };
    return {
      _raw: s,
      bind: (...args: unknown[]) => wrapStmt(s.bind(...args), sql, isBlocked),
      first: () => {
        guard();
        return s.first();
      },
      all: () => {
        guard();
        return s.all();
      },
      run: () => {
        guard();
        return s.run();
      },
    };
  };

  const wrappedDb = {
    prepare(sql: string) {
      return wrapStmt(db.prepare(sql), sql, writeOrPragmaRe.test(sql));
    },
    async batch(
      statements: Array<{ _raw?: RinD1PreparedStatement; all?: () => Promise<unknown> }>,
    ) {
      const hasBlocked = statements.some((s) => !s._raw);
      if (hasBlocked) throw new Error(errorMessage);
      for (const s of statements) {
        if (typeof s.all === "function") await s.all();
      }
      return db.batch(statements.map((s) => s._raw!) as never);
    },
  } as unknown as RinD1Database;

  return { db: wrappedDb, writeOrPragmaSqls, allSqls };
}

function createPartialLegacySchemaDb(): { db: RinD1Database; raw: Database } {
  const { db, raw } = createSqliteD1();
  // Legacy schema where friend_circle_channels exists and sources has channel_id,
  // so getChannelBySlug/getChannelByRoutePath succeed, while sources lacks
  // pinned & moderation_mode and items lacks meta_json.
  raw.exec(`
    CREATE TABLE friend_circle_channels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL UNIQUE,
      route_path TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      layout TEXT NOT NULL DEFAULT 'article',
      columns INTEGER NOT NULL DEFAULT 1,
      card_template TEXT NOT NULL DEFAULT '',
      mount_showcase_slot INTEGER NOT NULL DEFAULT 0,
      show_in_nav INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO friend_circle_channels (
      id, slug, route_path, title, layout, columns, card_template,
      mount_showcase_slot, show_in_nav, enabled, sort_order, created_at, updated_at
    ) VALUES (
      1, 'circle', '/circle', '友链朋友圈', 'article', 1, '',
      0, 1, 1, 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'
    );
    CREATE TABLE friend_circle_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL,
      site_url TEXT NOT NULL,
      feed_url TEXT NOT NULL UNIQUE,
      avatar_url TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      last_status TEXT NOT NULL DEFAULT 'pending',
      last_error TEXT NOT NULL DEFAULT '',
      last_fetched_at TEXT,
      item_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE friend_circle_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER NOT NULL,
      guid TEXT NOT NULL,
      title TEXT NOT NULL,
      link TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'approved',
      published_at TEXT NOT NULL,
      fetched_at TEXT NOT NULL,
      UNIQUE (source_id, guid)
    );
    INSERT INTO friend_circle_sources (
      id, channel_id, name, site_url, feed_url, avatar_url, enabled,
      last_status, last_error, last_fetched_at, item_count, created_at, updated_at
    ) VALUES (
      1, 1, 'Legacy Source', 'https://legacy.example', 'https://legacy.example/rss.xml', '', 1,
      'ok', '', '2026-12-01T00:00:00.000Z', 1, '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
    );
    INSERT INTO friend_circle_items (
      id, source_id, guid, title, link, summary, author, status, published_at, fetched_at
    ) VALUES (
      1, 1, 'legacy-guid-1', 'Legacy Item', 'https://legacy.example/posts/1', 'Legacy summary',
      'Legacy Author', 'approved', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'
    );
  `);
  return { db, raw };
}

function registerServerPlugin(db: RinD1Database, queueOverrides?: Record<string, unknown>) {
  let queueHandler:
    | ((data: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>)
    | undefined;
  let cronHandler: ((ctx: Record<string, unknown>) => Promise<void>) | undefined;
  const startJobCalls: unknown[] = [];
  const enqueueBatchCalls: Array<{ tasks: unknown[]; options?: unknown }> = [];

  const mockQueue = {
    register: (
      type: string,
      handler: (data: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>,
    ) => {
      if (type === FRIEND_CIRCLE_FETCH_TASK) queueHandler = handler;
      return () => {};
    },
    enqueue: async () => "queue" as const,
    enqueueBatch: async (
      _env: Record<string, unknown>,
      _execCtx: unknown,
      tasks: unknown[],
      options?: unknown,
    ) => {
      enqueueBatchCalls.push({ tasks, options });
      return "queue" as const;
    },
    startJob: async (spec: Record<string, unknown>) => {
      startJobCalls.push(spec);
      return { id: "job-1", generation: 1 };
    },
    ...queueOverrides,
  };

  friendCircleServerPlugin.apply(
    {
      require: (name: string) => {
        if (name === "db") return { raw: db };
        if (name === "router") return { route: () => () => {} };
        throw new Error(`Unexpected service ${name}`);
      },
      service: (name: string) => {
        if (name === "queue") return mockQueue;
        if (name === "cron") {
          return {
            register: (id: string, handler: (ctx: Record<string, unknown>) => Promise<void>) => {
              if (id === FRIEND_CIRCLE_CRON_ID) cronHandler = handler;
              return () => {};
            },
          };
        }
        return undefined;
      },
      onDispose: () => {},
    } as never,
    {},
  );

  return {
    queueHandler: queueHandler!,
    cronHandler: cronHandler!,
    startJobCalls,
    enqueueBatchCalls,
  };
}

describe("D1 read-only / quota handling and full lazy read wrapping", () => {
  test("isD1ReadOnlyOrQuotaError detects D1 quota/readonly patterns and wrapped causes", () => {
    expect(isD1ReadOnlyOrQuotaError(new Error("D1_ERROR: daily row write limit exceeded"))).toBe(
      true,
    );
    expect(isD1ReadOnlyOrQuotaError(new Error("D1_ERROR: storage quota reached"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("attempt to write a readonly database"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("SQLITE_READONLY: read-only"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("database is read-only"))).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("Exceeded daily row reads"))).toBe(true);
    expect(
      isD1ReadOnlyOrQuotaError(
        new Error("Query failed", { cause: new Error("D1_ERROR: rate limit exceeded") }),
      ),
    ).toBe(true);
    expect(isD1ReadOnlyOrQuotaError(new Error("HTTP 503"))).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(new Error("no such column: pinned"))).toBe(false);
    expect(isD1ReadOnlyOrQuotaError(null)).toBe(false);
  });

  test("syncSingleSource and queue handler ack without persistSourceSyncError retry loop on D1 quota", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "Quota Blog",
      siteUrl: "https://quota.example",
      feedUrl: "https://quota.example/rss.xml",
      enabled: true,
    });

    const rssXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>Q</title>
      <item><guid>1</guid><title>Post</title><link>https://quota.example/1</link></item>
    </channel></rss>`;

    const errorPersistWrites: string[] = [];
    const quotaDb = {
      prepare(sql: string) {
        if (/UPDATE\s+friend_circle_sources[\s\S]*last_status\s*=\s*'error'/i.test(sql)) {
          errorPersistWrites.push(sql);
        }
        const inner = db.prepare(sql);
        const isWriteOrPragma =
          /^\s*(CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql);
        const wrap = (stmt: unknown): unknown => {
          const s = stmt as {
            bind: (...args: unknown[]) => unknown;
            first: () => Promise<unknown>;
            all: () => Promise<unknown>;
            run: () => Promise<unknown>;
          };
          return {
            _raw: s,
            bind: (...args: unknown[]) => wrap(s.bind(...args)),
            first: () => s.first(),
            all: () => s.all(),
            run: () => {
              if (isWriteOrPragma) throw new Error("D1_ERROR: daily row write limit exceeded");
              return s.run();
            },
          };
        };
        return wrap(inner);
      },
      async batch() {
        throw new Error("D1_ERROR: daily row write limit exceeded");
      },
    } as unknown as RinD1Database;

    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(rssXml, { status: 200 })) as unknown as typeof fetch;
    try {
      // 1. Direct syncSingleSource skips persistSourceSyncError and returns cleanly
      const syncRes = await syncSingleSource(quotaDb, src.id);
      expect(syncRes.ok).toBe(false);
      expect(syncRes.quotaSkipped).toBe(true);
      expect(syncRes.error).toContain("D1_ERROR");
      expect(errorPersistWrites).toHaveLength(0);

      // 2. Queue handler logs once and resolves without throwing or calling job.advance
      const { queueHandler } = registerServerPlugin(quotaDb);
      const advances: unknown[] = [];
      const warns: unknown[] = [];
      const origWarn = console.warn;
      console.warn = (...args: unknown[]) => warns.push(args);
      try {
        await expect(
          queueHandler(
            { sourceId: src.id },
            {
              db: quotaDb,
              env: {},
              attempts: 1,
              isFinalAttempt: false,
              job: {
                isCancelled: async () => false,
                advance: async (...args: unknown[]) => {
                  advances.push(args);
                },
              },
            },
          ),
        ).resolves.toBeUndefined();
      } finally {
        console.warn = origWarn;
      }
      expect(advances).toHaveLength(0);
      expect(errorPersistWrites).toHaveLength(0);
      expect(warns.length).toBeGreaterThanOrEqual(1);

      // 3. Feed fetch fails (503) and persistSourceSyncError hits SQLITE_READONLY -> still acks
      globalThis.fetch = (async () =>
        new Response("Service Unavailable", { status: 503 })) as unknown as typeof fetch;
      const readonlyDb = wrapWriteBlockedD1(db, {
        errorMessage: "SQLITE_READONLY: attempt to write a readonly database",
      }).db;
      const res503 = await syncSingleSource(readonlyDb, src.id);
      expect(res503.ok).toBe(false);
      expect(res503.quotaSkipped).toBe(true);
      await expect(
        queueHandler(
          { sourceId: src.id },
          {
            db: readonlyDb,
            env: {},
            attempts: 1,
            isFinalAttempt: false,
          },
        ),
      ).resolves.toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }

    raw.close();
  });

  test("cron skips DDL/writes when 0 enabled sources exist and degrades gracefully on D1 quota", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    await createSource(db, {
      name: "Disabled Feed",
      siteUrl: "https://disabled.example",
      feedUrl: "https://disabled.example/rss.xml",
      enabled: false,
    });

    const { db: writeBlockedDb, writeOrPragmaSqls, allSqls } = wrapWriteBlockedD1(db);
    const { cronHandler, startJobCalls, enqueueBatchCalls } = registerServerPlugin(writeBlockedDb);

    // Idle cron tick with 0 enabled sources runs 2 SELECTs (schedule + enabled sources) and 0 DDL/writes/jobs
    await expect(
      cronHandler({ db: writeBlockedDb, env: {}, execCtx: undefined }),
    ).resolves.toBeUndefined();
    expect(writeOrPragmaSqls).toHaveLength(0);
    expect(allSqls).toHaveLength(2);
    expect(startJobCalls).toHaveLength(0);
    expect(enqueueBatchCalls).toHaveLength(0);

    // Cold DB with schedule mode=off or non-due interval runs only 1 site_settings SELECT and 0 DDL/source reads
    const offCold = createSqliteD1();
    offCold.raw.exec(`
      CREATE TABLE IF NOT EXISTS site_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        is_public INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )
    `);
    offCold.raw
      .query(
        `INSERT INTO site_settings (key, value_json, is_public, updated_at)
         VALUES (?, ?, 0, '2026-12-24T00:00:00.000Z')`,
      )
      .run(
        "friend_circle.sync_schedule",
        JSON.stringify({ mode: "off", intervalHours: 1, dailyHour: 3, lastScheduledSyncAt: null }),
      );
    const {
      db: offColdDb,
      writeOrPragmaSqls: offWrites,
      allSqls: offSqls,
    } = wrapWriteBlockedD1(offCold.db);
    const { cronHandler: offCronHandler } = registerServerPlugin(offColdDb);
    await expect(
      offCronHandler({ db: offColdDb, env: {}, execCtx: undefined }),
    ).resolves.toBeUndefined();
    expect(offWrites).toHaveLength(0);
    expect(offSqls).toHaveLength(1);
    expect(offSqls[0]).toMatch(/FROM\s+site_settings/i);

    offCold.raw.query("UPDATE site_settings SET value_json = ? WHERE key = ?").run(
      JSON.stringify({
        mode: "interval",
        intervalHours: 6,
        dailyHour: 3,
        lastScheduledSyncAt: "2026-12-24T00:00:00.000Z",
      }),
      "friend_circle.sync_schedule",
    );
    const notDueBefore = offSqls.length;
    await expect(
      offCronHandler({
        db: offColdDb,
        env: {},
        execCtx: undefined,
        controller: { scheduledTime: Date.parse("2026-12-24T01:00:00.000Z") },
      } as never),
    ).resolves.toBeUndefined();
    expect(offWrites).toHaveLength(0);
    expect(offSqls.length - notDueBefore).toBe(1);
    offCold.raw.close();

    // Enabled source exists, but enqueueBatch fails with D1 quota -> degrades gracefully
    await createSource(db, {
      name: "Active Feed",
      siteUrl: "https://active.example",
      feedUrl: "https://active.example/rss.xml",
      enabled: true,
    });
    const { cronHandler: quotaCronHandler } = registerServerPlugin(db, {
      enqueueBatch: async () => {
        throw new Error("D1_ERROR: daily row write limit exceeded");
      },
    });
    await expect(quotaCronHandler({ db, env: {}, execCtx: undefined })).resolves.toBeUndefined();

    // Cold DB with missing tables on write-blocked D1 -> degrades gracefully
    const cold = createSqliteD1();
    const { db: coldBlockedDb } = wrapWriteBlockedD1(cold.db, {
      errorMessage: "database is read-only",
    });
    const { cronHandler: coldCronHandler } = registerServerPlugin(coldBlockedDb);
    await expect(
      coldCronHandler({ db: coldBlockedDb, env: {}, execCtx: undefined }),
    ).resolves.toBeUndefined();

    cold.raw.close();
    raw.close();
  });

  test("mcp-tools and ssr run zero PRAGMA/DDL on existing schema even when D1 blocks writes", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "RO Source",
      siteUrl: "https://ro.example",
      feedUrl: "https://ro.example/rss.xml",
    });
    await persistSourceSyncSuccess(db, src.id, [
      {
        guid: "ro-1",
        title: "RO Post",
        link: "https://ro.example/1",
        summary: "Readonly",
        author: "RO",
        publishedAt: "2026-12-10T00:00:00.000Z",
        meta: null,
      },
    ]);

    const { db: readOnlyDb, writeOrPragmaSqls } = wrapWriteBlockedD1(db);

    const listTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "list_friend_circle")!;
    const mcpRes = await listTool.execute(
      { channelSlug: "circle", page: 1, pageSize: 10 },
      {
        origin: "https://site.example",
        headers: new Headers(),
        user: null,
        authMode: null,
        sessionId: null,
        rawDb: readOnlyDb,
        internalFetch: async () => new Response(),
      },
    );
    expect((mcpRes.data as { total: number }).total).toBe(1);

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
        db: readOnlyDb,
        site: {},
        preloadedSite: {},
      },
      { routePath: "/circle", page: "1" },
    );
    expect((circleLoaded!.data as { total: number }).total).toBe(1);

    const randomLoaded = await pages.get("friend-circle-random")!.load(
      {
        path: "/circle/random",
        url: new URL("https://site.example/circle/random"),
        db: readOnlyDb,
        site: {},
        preloadedSite: {},
      },
      { routePath: "/circle" },
    );
    expect(randomLoaded?.rawResponse?.status).toBe(302);
    expect(randomLoaded?.rawResponse?.headers?.Location).toBe("https://ro.example/1");
    expect(writeOrPragmaSqls).toHaveLength(0);

    raw.close();
  });

  test("mcp-tools, ssr, and public-routes return zero-DDL fallbacks for partial legacy schemas", async () => {
    const assertZeroDdl = (sqls: string[]) => {
      expect(
        sqls.filter((s) =>
          /^\s*(CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE|REPLACE)\b/i.test(s),
        ),
      ).toHaveLength(0);
    };

    // 1. public-routes GET /channels/:slug/items on partial legacy schema (missing pinned/moderation_mode/meta_json)
    {
      const { db, raw } = createPartialLegacySchemaDb();
      const { db: roDb, allSqls } = wrapWriteBlockedD1(db);
      const app = createFriendCirclePublicRoutes(() => roDb);
      const res = await app.fetch(new Request("https://site.example/channels/circle/items"));
      expect(res.status).toBe(404);
      assertZeroDdl(allSqls);
      raw.close();
    }

    // 2. public-routes GET /items on partial legacy schema
    {
      const { db, raw } = createPartialLegacySchemaDb();
      const { db: roDb, allSqls } = wrapWriteBlockedD1(db);
      const app = createFriendCirclePublicRoutes(() => roDb);
      const res = await app.fetch(new Request("https://site.example/items"));
      expect(res.status).toBe(200);
      const json = (await res.json()) as { items: unknown[]; total: number; sources: unknown[] };
      expect(json.items).toEqual([]);
      expect(json.total).toBe(0);
      expect(json.sources).toEqual([]);
      assertZeroDdl(allSqls);
      raw.close();
    }

    // 3. ssr friend-circle load on partial legacy schema
    {
      const { db, raw } = createPartialLegacySchemaDb();
      const { db: roDb, allSqls } = wrapWriteBlockedD1(db);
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
      const loaded = await pages.get("friend-circle")!.load(
        {
          path: "/circle",
          url: new URL("https://site.example/circle"),
          db: roDb,
          site: {},
          preloadedSite: {},
        },
        { routePath: "/circle", page: "1" },
      );
      expect((loaded!.data as { items: unknown[]; total: number }).items).toEqual([]);
      expect((loaded!.data as { total: number }).total).toBe(0);
      assertZeroDdl(allSqls);
      raw.close();
    }

    // 4. ssr friend-circle-random load on 0001 legacy schema
    {
      const { db, raw } = createSqliteD1();
      raw.exec(FRIEND_CIRCLE_MIGRATIONS[0]!.sql);
      const { db: roDb, allSqls } = wrapWriteBlockedD1(db);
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
      const randomLoaded = await pages.get("friend-circle-random")!.load(
        {
          path: "/circle/random",
          url: new URL("https://site.example/circle/random"),
          db: roDb,
          site: {},
          preloadedSite: {},
        },
        { routePath: "/circle" },
      );
      expect(randomLoaded?.rawResponse?.status).toBe(302);
      expect(randomLoaded?.rawResponse?.headers?.Location).toBe("/circle");
      assertZeroDdl(allSqls);
      raw.close();
    }

    // 5. mcp-tools list_friend_circle on partial legacy schema
    {
      const { db, raw } = createPartialLegacySchemaDb();
      const { db: roDb, allSqls } = wrapWriteBlockedD1(db);
      const listTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "list_friend_circle")!;
      const res = await listTool.execute(
        { channelSlug: "circle", page: 1, pageSize: 10 },
        {
          origin: "https://site.example",
          headers: new Headers(),
          user: null,
          authMode: null,
          sessionId: null,
          rawDb: roDb,
          internalFetch: async () => new Response(),
        },
      );
      expect((res.data as { items: unknown[]; total: number }).items).toEqual([]);
      expect((res.data as { total: number }).total).toBe(0);
      assertZeroDdl(allSqls);
      raw.close();
    }
  });
});
