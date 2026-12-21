import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { renderNode } from "@openrin/jsx";
import type { SsrPageDefinition, SsrSlotProvider } from "@openrin/plugin-kernel/ssr";
import { renderSafeCardTemplate } from "../lib/card-template.ts";
import { parseFeed } from "../lib/feed-parser.ts";
import {
  matchAnyChannelPath,
  normalizeChannelRoutePath,
  RESERVED_TOP_LEVEL_SLUGS,
} from "../lib/paths.ts";
import { ensureFriendCircleTables, FRIEND_CIRCLE_MIGRATIONS } from "../migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "../server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "../server/public-routes.ts";
import {
  createChannel,
  createSource,
  deleteChannel,
  listAdminItems,
  listChannels,
  listPublicChannelItems,
  persistSourceSyncSuccess,
  updateItemStatuses,
} from "../server/repository.ts";
import { friendCircleSsrPlugin } from "../ssr.tsx";

function createSqliteD1(options?: { trackQueries?: boolean }) {
  const raw = new Database(":memory:");
  let queryCount = 0;

  const makeStmt = (sql: string, params: unknown[] = []): RinD1PreparedStatement => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStmt(sql, nextParams);
      },
      async first<T = Record<string, unknown>>() {
        if (options?.trackQueries) queryCount += 1;
        const row = raw.query(sql).get(...(params as never[])) as T | null | undefined;
        return row ?? null;
      },
      async all<T = Record<string, unknown>>() {
        if (options?.trackQueries) queryCount += 1;
        const results = raw.query(sql).all(...(params as never[])) as T[];
        return { results, success: true, meta: {} };
      },
      async run() {
        if (options?.trackQueries) queryCount += 1;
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

  return {
    db,
    raw,
    getQueryCount: () => queryCount,
    resetQueryCount: () => {
      queryCount = 0;
    },
  };
}

function collectSrcFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "__tests__") continue;
      out.push(...collectSrcFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

describe("0002 migration upgrade from 0001", () => {
  test("preserves existing sources and items with exact IDs and seeds default channel", async () => {
    const { db, raw } = createSqliteD1();
    // Apply legacy 0001 schema and insert pre-existing rows
    raw.exec(FRIEND_CIRCLE_MIGRATIONS[0]!.sql);
    raw.exec(`
      INSERT INTO friend_circle_sources (id, name, site_url, feed_url, avatar_url, enabled, last_status, last_error, last_fetched_at, item_count, created_at, updated_at)
      VALUES (7, 'Legacy Blog', 'https://legacy.example', 'https://legacy.example/rss.xml', '', 1, 'ok', '', '2026-10-01T00:00:00Z', 1, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
      INSERT INTO friend_circle_items (id, source_id, guid, title, link, summary, author, published_at, fetched_at)
      VALUES (42, 7, 'legacy-1', 'Legacy Post', 'https://legacy.example/p/1', 'Old summary', 'Legacy', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z');
    `);

    await ensureFriendCircleTables(db);
    // Calling a second time must remain idempotent
    await ensureFriendCircleTables(db);

    const channels = await listChannels(db);
    expect(channels).toHaveLength(1);
    expect(channels[0]!.id).toBe(1);
    expect(channels[0]!.slug).toBe("circle");
    expect(channels[0]!.routePath).toBe("/circle");

    const src = raw.query("SELECT * FROM friend_circle_sources WHERE id = 7").get() as {
      id: number;
      channel_id: number;
      moderation_mode: string;
      pinned: number;
    };
    expect(src.channel_id).toBe(1);
    expect(src.moderation_mode).toBe("auto");
    expect(src.pinned).toBe(0);

    const item = raw.query("SELECT * FROM friend_circle_items WHERE id = 42").get() as {
      status: string;
      meta_json: string;
      title: string;
    };
    expect(item.title).toBe("Legacy Post");
    expect(item.status).toBe("approved");
    expect(item.meta_json).toBe("");
    raw.close();
  });
});

describe("channels, reserved routes, and 0-D1 404 guard", () => {
  test("rejects reserved top-level slugs and validates route paths", () => {
    for (const slug of ["admin", "api", "apps", "downloads", "posts", "rss.xml"]) {
      expect(RESERVED_TOP_LEVEL_SLUGS.has(slug)).toBe(true);
      expect(normalizeChannelRoutePath(`/${slug}`)).toBeNull();
      expect(matchAnyChannelPath(`/${slug}`)).toBeNull();
    }
    expect(normalizeChannelRoutePath("indie-apps/")).toBe("/indie-apps");
    expect(normalizeChannelRoutePath("/nested/path")).toBeNull();
    expect(matchAnyChannelPath("/indie-apps")).toEqual({ routePath: "/indie-apps", page: "1" });
    expect(matchAnyChannelPath("/indie-apps/page/3")).toEqual({
      routePath: "/indie-apps",
      page: "3",
    });
  });

  test("channel CRUD syncs site_settings and blocks deleting the last channel", async () => {
    const { db, raw } = createSqliteD1({ trackQueries: true });
    raw.exec(
      "CREATE TABLE site_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, is_public INTEGER DEFAULT 0, updated_at TEXT);",
    );
    await ensureFriendCircleTables(db);

    expect(await deleteChannel(db, 1)).toBe("last_channel");

    const products = await createChannel(db, {
      slug: "products",
      routePath: "/products",
      title: "Indie Products",
      layout: "product",
      columns: 2,
      mountShowcaseSlot: true,
    });
    expect(products.layout).toBe("product");
    expect(products.columns).toBe(2);

    const routeSetting = raw
      .query("SELECT value_json, is_public FROM site_settings WHERE key = 'friend_circle.routes'")
      .get() as { value_json: string; is_public: number };
    expect(routeSetting.is_public).toBe(1);
    const routeMap = JSON.parse(routeSetting.value_json) as Record<string, string>;
    expect(routeMap).toEqual({ "/circle": "circle", "/products": "products" });

    // SSR 0-D1 fast rejection for unknown routes + showcase slot rendering
    const pages = new Map<string, SsrPageDefinition<unknown>>();
    const slots = new Map<string, SsrSlotProvider>();
    friendCircleSsrPlugin.apply(
      {
        require: () => ({
          addPage: (def: SsrPageDefinition<unknown>) => {
            pages.set(def.id, def);
            return () => {};
          },
          addNavItem: () => () => {},
          addSlot: (name: string, provider: SsrSlotProvider) => {
            slots.set(name, provider);
            return () => {};
          },
        }),
        onDispose: () => {},
      } as never,
      {},
    );

    const circlePage = pages.get("friend-circle")!;
    const tracked = createSqliteD1({ trackQueries: true });
    tracked.resetQueryCount();
    const res404 = await circlePage.load(
      {
        path: "/nonexistent-channel",
        url: new URL("https://site.example/nonexistent-channel"),
        db: tracked.db,
        site: {},
        preloadedSite: { publicSettings: { "friend_circle.routes": routeMap } },
      },
      { routePath: "/nonexistent-channel", page: "1" },
    );
    expect(res404).toBeNull();
    expect(tracked.getQueryCount()).toBe(0);
    tracked.raw.close();

    // Showcase slot returns null when empty, renders slot when configured
    const slotFn = slots.get("showcase:after-content")!;
    expect(
      slotFn({
        mode: "showcase",
        url: new URL("https://site.example/apps"),
        site: { publicSettings: {} },
        model: {},
        renderIsland: () => null,
        config: {},
      }),
    ).toBeNull();

    const showcaseRow = raw
      .query("SELECT value_json FROM site_settings WHERE key = 'friend_circle.showcase_channels'")
      .get() as { value_json: string };
    const slotRes = slotFn({
      mode: "showcase",
      url: new URL("https://site.example/apps"),
      site: {
        locale: "zh-CN",
        publicSettings: {
          "friend_circle.showcase_channels": JSON.parse(showcaseRow.value_json),
        },
      },
      model: {},
      renderIsland: () => null,
      config: {},
    }) as { node: unknown };
    const slotHtml = renderNode(slotRes.node as never);
    expect(slotHtml).toContain('data-fc-slot-channel="products"');
    expect(slotHtml).toContain("Indie Products");

    expect(await deleteChannel(db, products.id)).toBe("deleted");
    raw.close();
  });
});

describe("JSON Feed 1.1 _openrin_product parser", () => {
  test("extracts product meta, validates platform URLs, and degrades cleanly", () => {
    const json = JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      title: "Products Feed",
      items: [
        {
          id: "p1",
          url: "https://apps.example/p1",
          title: "CoolApp",
          summary: "App summary",
          date_published: "2026-12-10T00:00:00Z",
          _openrin_product: {
            tagline: "Fast utility",
            version: "v1.2.0",
            icon: "https://apps.example/icon.png",
            platforms: [
              { os: "ios", label: "App Store", url: "https://apps.apple.com/app/1" },
              { os: "windows", label: "Win", url: "javascript:alert(1)" },
              { os: "android", label: "APK", url: "https://apps.example/app.apk" },
              { os: "unknown-os", label: "Bad", url: "https://apps.example/bad" },
            ],
          },
        },
        {
          id: "p2",
          url: "https://apps.example/p2",
          title: "FallbackImage",
          image: "https://apps.example/cover.png",
          date_published: "2026-12-09T00:00:00Z",
        },
        {
          id: "p3",
          url: "https://apps.example/p3",
          title: "PlainItem",
          date_published: "2026-12-08T00:00:00Z",
        },
      ],
    });

    const parsed = parseFeed(json, "https://apps.example/feed.json");
    expect(parsed.items[0]!.meta).toEqual({
      tagline: "Fast utility",
      version: "v1.2.0",
      icon: "https://apps.example/icon.png",
      platforms: [
        { os: "ios", label: "App Store", url: "https://apps.apple.com/app/1" },
        { os: "android", label: "APK", url: "https://apps.example/app.apk" },
      ],
    });
    expect(parsed.items[1]!.meta).toEqual({ icon: "https://apps.example/cover.png" });
    expect(parsed.items[2]!.meta).toBeNull();
  });
});

describe("moderation tombstones, pinned ordering, and CORS API", () => {
  test("review mode holds items pending, blocked tombstones survive sync & pruning, and pinned sorts first", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);

    const ch = await createChannel(db, {
      slug: "releases",
      routePath: "/releases",
      title: "Releases",
      layout: "product",
      columns: 2,
    });

    const reviewSrc = await createSource(db, {
      channelId: ch.id,
      name: "ReviewFeed",
      siteUrl: "https://review.example",
      feedUrl: "https://review.example/feed.json",
      moderationMode: "review",
      pinned: true,
    });
    const autoSrc = await createSource(db, {
      channelId: ch.id,
      name: "AutoFeed",
      siteUrl: "https://auto.example",
      feedUrl: "https://auto.example/feed.json",
      moderationMode: "auto",
      pinned: false,
    });

    await persistSourceSyncSuccess(
      db,
      reviewSrc.id,
      [
        {
          guid: "rev-1",
          title: "Pending Older Pinned",
          link: "https://review.example/1",
          summary: "Pinned item",
          author: "R",
          publishedAt: "2026-11-01T00:00:00.000Z",
          meta: { version: "v1.0.0" },
        },
        {
          guid: "rev-2",
          title: "To Be Blocked",
          link: "https://review.example/2",
          summary: "Spam",
          author: "R",
          publishedAt: "2026-11-02T00:00:00.000Z",
          meta: null,
        },
      ],
      "2026-12-01T00:00:00.000Z",
      30,
      "review",
    );

    await persistSourceSyncSuccess(
      db,
      autoSrc.id,
      [
        {
          guid: "auto-1",
          title: "Newer Unpinned",
          link: "https://auto.example/1",
          summary: "Regular",
          author: "A",
          publishedAt: "2026-12-10T00:00:00.000Z",
          meta: null,
        },
      ],
      "2026-12-10T00:00:00.000Z",
      30,
      "auto",
    );

    // Review items are hidden initially
    const initialPub = await listPublicChannelItems(db, ch.id, { page: 1, pageSize: 10 });
    expect(initialPub.items.map((i) => i.title)).toEqual(["Newer Unpinned"]);

    const pending = await listAdminItems(db, {
      channelId: ch.id,
      status: "pending",
      page: 1,
      pageSize: 10,
    });
    expect(pending.total).toBe(2);
    const rev1 = pending.items.find((i) => i.guid === "rev-1")!;
    const rev2 = pending.items.find((i) => i.guid === "rev-2")!;

    await updateItemStatuses(db, [rev1.id], "approved");
    await updateItemStatuses(db, [rev2.id], "blocked");

    // First verify pinned source's approved item appears before newer unpinned item
    const pubBeforePrune = await listPublicChannelItems(db, ch.id, { page: 1, pageSize: 10 });
    expect(pubBeforePrune.items.map((i) => i.guid)).toEqual(["rev-1", "auto-1"]);
    expect(pubBeforePrune.items[0]!.sourcePinned).toBe(true);

    // Public JSON API includes CORS headers and respects pinned DESC
    const app = createFriendCirclePublicRoutes(() => db);
    const res = await app.fetch(new Request("https://site.example/channels/releases/items"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const json = (await res.json()) as { items: Array<{ guid: string }> };
    expect(json.items.map((i) => i.guid)).toEqual(["rev-1", "auto-1"]);

    // Re-sync with 35 newer items + rev-2 re-appearing: blocked tombstone MUST survive pruning!
    const resyncItems = [
      {
        guid: "rev-2",
        title: "To Be Blocked Edited",
        link: "https://review.example/2",
        summary: "Still spam",
        author: "R",
        publishedAt: "2026-12-20T00:00:00.000Z",
        meta: null,
      },
      ...Array.from({ length: 35 }, (_, i) => ({
        guid: `bulk-${i}`,
        title: `Bulk ${i}`,
        link: `https://review.example/b/${i}`,
        summary: "Bulk",
        author: "R",
        publishedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
        meta: null,
      })),
    ];
    await persistSourceSyncSuccess(
      db,
      reviewSrc.id,
      resyncItems,
      "2026-12-20T00:00:00.000Z",
      5,
      "review",
    );

    const blockedCheck = raw
      .query("SELECT status FROM friend_circle_items WHERE source_id = ? AND guid = 'rev-2'")
      .get(reviewSrc.id) as { status: string } | null;
    expect(blockedCheck?.status).toBe("blocked");

    // MCP moderate tool
    const modTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "moderate_friend_circle_items")!;
    expect(modTool).toBeDefined();
    const mcpRes = await modTool.execute(
      { ids: [rev2.id], status: "pending" },
      {
        origin: "https://site.example",
        headers: new Headers(),
        user: null,
        authMode: null,
        sessionId: null,
        rawDb: db,
        internalFetch: async () => new Response(),
      },
    );
    expect((mcpRes.data as { updated: number }).updated).toBe(1);
    raw.close();
  });
});

describe("custom card template sanitization", () => {
  test("escapes placeholders and strips XSS vectors via HTMLRewriter", async () => {
    const html = await renderSafeCardTemplate(
      `<div class="c" onclick="evil()"><a href="{{link}}">{{title}}</a><script>alert(1)</script><p>{{summary}}</p>{{platforms}}</div>`,
      {
        id: 1,
        sourceId: 1,
        sourceName: "Evil<Source>",
        sourceSiteUrl: "https://evil.example",
        sourceAvatarUrl: "",
        guid: "1",
        title: `<img src=x onerror=alert(1)>Safe`,
        link: "javascript:alert(1)",
        summary: `<b>Summary</b>`,
        author: "",
        status: "approved",
        meta: {
          platforms: [
            { os: "ios", label: "iOS", url: "https://apps.apple.com/x" },
            { os: "direct", label: "Bad", url: "javascript:alert(2)" },
          ],
        },
        publishedAt: "2026-12-01T00:00:00Z",
        fetchedAt: "2026-12-01T00:00:00Z",
      },
    );

    expect(html).not.toContain("<script");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;Safe");
    expect(html).toContain("https://apps.apple.com/x");
  });
});

describe("repository code hygiene guards", () => {
  test("all non-test src/ files satisfy <=300 lines, no left borders, no innerHTML, no tone=info, no node: imports", () => {
    const srcDir = join(import.meta.dir, "..");
    const files = collectSrcFiles(srcDir);
    expect(files.length).toBeGreaterThan(10);

    for (const file of files) {
      const rel = relative(srcDir, file);
      const content = readFileSync(file, "utf8");
      const lines = content.split("\n").length;

      expect({ rel, tooLong: lines > 300, lines }).toEqual({ rel, tooLong: false, lines });
      expect({
        rel,
        hasLeftBorder: /\b(border-left|border-inline-start)\s*:/i.test(content),
      }).toEqual({
        rel,
        hasLeftBorder: false,
      });
      expect({
        rel,
        hasInnerHtml: /\b(innerHTML|outerHTML|insertAdjacentHTML)\b/.test(content),
      }).toEqual({ rel, hasInnerHtml: false });
      expect({ rel, hasToneInfo: /tone\s*=\s*["']info["']/.test(content) }).toEqual({
        rel,
        hasToneInfo: false,
      });
      expect({ rel, hasNodeImport: /from\s+["']node:/.test(content) }).toEqual({
        rel,
        hasNodeImport: false,
      });
      expect({ rel, hasUiStyleImport: /@import\s+["']@openrin\/ui\/styles/.test(content) }).toEqual(
        {
          rel,
          hasUiStyleImport: false,
        },
      );
      expect({ rel, hasShowcaseImport: /plugin-showcase/.test(content) }).toEqual({
        rel,
        hasShowcaseImport: false,
      });
    }
  });

  test("security regressions: SSRF ranges, credential URLs, and MCP permissions/cacheScope", async () => {
    const { isBlockedHost, sanitizeHttpUrl } = await import("../lib/url-guard.ts");
    const { FRIEND_CIRCLE_MCP_TOOLS } = await import("../server/mcp-tools.ts");
    const { FRIEND_CIRCLE_CACHE_SCOPE } = await import("../lib/types.ts");

    expect(isBlockedHost("192.0.0.1")).toBe(true);
    expect(isBlockedHost("192.88.99.1")).toBe(true);
    expect(isBlockedHost("198.18.0.1")).toBe(true);
    expect(isBlockedHost("224.0.0.1")).toBe(true);
    expect(sanitizeHttpUrl("https://user:pass@example.com/feed.xml")).toBeNull();

    const listTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "list_friend_circle");
    const modTool = FRIEND_CIRCLE_MCP_TOOLS.find((t) => t.name === "moderate_friend_circle_items");
    expect(listTool?.anyPermissions).toEqual([]);
    expect(modTool?.anyPermissions).toEqual(["site:manage"]);
    expect(FRIEND_CIRCLE_CACHE_SCOPE.length).toBeGreaterThan(0);
  });
});
