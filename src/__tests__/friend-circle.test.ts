import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { renderNode } from "@openrin/jsx";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import manifest from "../../rin.plugin.json" with { type: "json" };
import { fetchAndParseFeed } from "../lib/feed-fetcher.ts";
import { parseFeed } from "../lib/feed-parser.ts";
import { FRIEND_CIRCLE_FETCH_TASK, MAX_FEED_BYTES, MAX_MIRROR_PAGES } from "../lib/types.ts";
import { validateExternalFeedUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables, FRIEND_CIRCLE_MIGRATIONS } from "../migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "../server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "../server/public-routes.ts";
import {
  createSource,
  deleteSource,
  getSourceById,
  listPublicItems,
  listSources,
  persistSourceSyncError,
  persistSourceSyncSuccess,
  updateSource,
} from "../server/repository.ts";
import { importFromFriendsTable, syncSingleSource } from "../server/sync.ts";
import { friendCircleServerPlugin } from "../server.ts";
import {
  buildCircleMirrorPaths,
  friendCircleSsrPlugin,
  type MirrorableSsrPageDefinition,
} from "../ssr.tsx";

function createSqliteD1(): { db: RinD1Database; raw: Database } {
  const raw = new Database(":memory:");

  const makeStmt = (sql: string, params: unknown[] = []): RinD1PreparedStatement => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStmt(sql, nextParams);
      },
      async first<T = Record<string, unknown>>() {
        const prepared = raw.query(sql);
        const row = prepared.get(...(params as never[])) as T | null | undefined;
        return row ?? null;
      },
      async all<T = Record<string, unknown>>() {
        const prepared = raw.query(sql);
        const results = prepared.all(...(params as never[])) as T[];
        return { results, success: true, meta: {} };
      },
      async run() {
        const prepared = raw.query(sql);
        const isReturning = /\bRETURNING\b/i.test(sql);
        if (isReturning) {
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
      for (const s of statements) {
        results.push(await s.all());
      }
      return results;
    },
    async exec(sql: string) {
      raw.exec(sql);
      return { count: 1, duration: 0 };
    },
  } as unknown as RinD1Database;

  return { db, raw };
}

describe("feed parser", () => {
  test("parses RSS 2.0 with CDATA, entities, HTML stripping, truncation, and link guard", () => {
    const longDesc = `<p>${"Hello &amp; welcome ".repeat(30)}</p><script>alert(1)</script>`;
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel><title>Alice</title>
        <item>
          <guid>post-1</guid>
          <title><![CDATA[Hello <World> &amp; Friends]]></title>
          <link>https://alice.example/posts/1</link>
          <description><![CDATA[${longDesc}]]></description>
          <author>Alice</author>
          <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate>
        </item>
        <item>
          <guid>bad-link</guid>
          <title>Evil</title>
          <link>javascript:alert(1)</link>
          <description>Should be skipped</description>
        </item>
      </channel></rss>`;

    const parsed = parseFeed(rss, "https://alice.example/rss.xml", "2026-12-19T00:00:00.000Z");
    expect(parsed.format).toBe("rss");
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]!.guid).toBe("post-1");
    expect(parsed.items[0]!.title).toBe("Hello & Friends");
    expect(parsed.items[0]!.link).toBe("https://alice.example/posts/1");
    expect(parsed.items[0]!.summary).not.toContain("<script>");
    expect(parsed.items[0]!.summary).not.toContain("alert(1)");
    expect(parsed.items[0]!.summary.length).toBeLessThanOrEqual(240);
    expect(parsed.items[0]!.publishedAt).toBe("2026-12-01T10:00:00.000Z");
  });

  test("parses Atom feed with alternate links and nested author name", () => {
    const atom = `<?xml version="1.0" encoding="utf-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <id>urn:uuid:1234</id>
          <title>Atom Post</title>
          <link rel="self" href="https://bob.example/self" />
          <link rel="alternate" href="/articles/atom-post" />
          <author><name>Bob</name></author>
          <summary type="html">&lt;b&gt;Bold&lt;/b&gt; text</summary>
          <published>2026-12-10T08:30:00Z</published>
        </entry>
      </feed>`;

    const parsed = parseFeed(atom, "https://bob.example/atom.xml", "2026-12-19T00:00:00.000Z");
    expect(parsed.format).toBe("atom");
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]!.link).toBe("https://bob.example/articles/atom-post");
    expect(parsed.items[0]!.author).toBe("Bob");
    expect(parsed.items[0]!.summary).toBe("Bold text");
  });

  test("parses JSON Feed 1.1 and caps items at 20", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      id: `item-${i}`,
      url: i === 0 ? "file:///etc/passwd" : `https://carol.example/p/${i}`,
      title: `Post ${i}`,
      content_html: `<p>Summary ${i}</p>`,
      authors: [{ name: "Carol" }],
      date_published: `2026-12-${String((i % 20) + 1).padStart(2, "0")}T00:00:00Z`,
    }));
    const json = JSON.stringify({
      version: "https://jsonfeed.org/version/1.1",
      title: "Carol Feed",
      items,
    });
    const parsed = parseFeed(json, "https://carol.example/feed.json", "2026-12-19T00:00:00.000Z");
    expect(parsed.format).toBe("json");
    expect(parsed.items).toHaveLength(20);
    expect(parsed.items.every((it) => it.link.startsWith("https://"))).toBe(true);
    expect(parsed.items[0]!.author).toBe("Carol");
  });
});

describe("SSRF guard and safe fetcher", () => {
  test("blocks localhost, private IPs, .local, and non-http schemes", () => {
    const blocked = [
      "http://localhost/feed.xml",
      "http://127.0.0.1:8080/rss.xml",
      "http://10.0.0.5/feed.xml",
      "http://192.168.1.10/feed.xml",
      "http://172.16.0.1/feed.xml",
      "http://172.31.255.1/feed.xml",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/feed.xml",
      "http://[::ffff:127.0.0.1]/feed.xml",
      "http://printer.local/feed.xml",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ];
    for (const url of blocked) {
      expect(validateExternalFeedUrl(url)).toBeNull();
    }
    expect(validateExternalFeedUrl("https://blog.openrin.org/rss.xml")).toBe(
      "https://blog.openrin.org/rss.xml",
    );
  });

  test("rejects redirect to private host and oversized body", async () => {
    await expect(
      fetchAndParseFeed("https://public.example/feed.xml", {
        fetchImpl: async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://127.0.0.1/secret" },
          }),
      }),
    ).rejects.toThrow(/blocked/i);

    await expect(
      fetchAndParseFeed("https://public.example/huge.xml", {
        fetchImpl: async () =>
          new Response("x".repeat(MAX_FEED_BYTES + 100), {
            status: 200,
            headers: { "content-length": String(MAX_FEED_BYTES + 100) },
          }),
      }),
    ).rejects.toThrow(/maximum allowed size/i);
  });
});

describe("D1 repository, SSR pages, import, MCP, and server plugin", () => {
  test("migrations, CRUD, dedup, pruning to 30, and error persistence", async () => {
    const { db, raw } = createSqliteD1();
    expect(FRIEND_CIRCLE_MIGRATIONS[0]!.ownedTables).toEqual([
      "friend_circle_sources",
      "friend_circle_items",
    ]);
    await ensureFriendCircleTables(db);

    const src = await createSource(db, {
      name: "Alice",
      siteUrl: "https://alice.example",
      feedUrl: "https://alice.example/feed.xml",
    });
    expect(src.lastStatus).toBe("pending");

    const updated = await updateSource(db, src.id, { name: "Alice Blog" });
    expect(updated?.name).toBe("Alice Blog");

    const list = await listSources(db, { page: 1, pageSize: 10, query: "Alice" });
    expect(list.total).toBe(1);

    const items = Array.from({ length: 35 }, (_, i) => ({
      guid: `g-${i}`,
      title: `Post ${i}`,
      link: `https://alice.example/post/${i}`,
      summary: `Summary ${i}`,
      author: "Alice",
      publishedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
      meta: null,
    }));
    // Insert twice with duplicate guid to verify dedup + pruning to 30
    await persistSourceSyncSuccess(db, src.id, items, "2026-12-19T00:00:00.000Z");
    const count = await persistSourceSyncSuccess(
      db,
      src.id,
      [items[34]!, { ...items[34]!, title: "Post 34 Updated" }],
      "2026-12-19T01:00:00.000Z",
    );
    expect(count).toBe(30);

    const latest = await listPublicItems(db, { page: 1, pageSize: 5 });
    expect(latest.items[0]!.title).toBe("Post 34 Updated");
    expect(latest.total).toBe(30);

    await persistSourceSyncError(db, src.id, "HTTP 503");
    const errored = await getSourceById(db, src.id);
    expect(errored?.lastStatus).toBe("error");
    expect(errored?.lastError).toBe("HTTP 503");

    expect(await deleteSource(db, src.id)).toBe(true);
    const remaining = raw.query("SELECT COUNT(*) AS c FROM friend_circle_items").get() as {
      c: number;
    };
    expect(remaining.c).toBe(0);
    raw.close();
  });

  test("SSR /circle renders timeline + pagination and /circle/random returns 302", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);

    const pages = new Map<string, SsrPageDefinition<unknown>>();
    const navItems: unknown[] = [];

    friendCircleSsrPlugin.apply(
      {
        require: () => ({
          addPage: (def: SsrPageDefinition<unknown>) => {
            pages.set(def.id, def);
            return () => {};
          },
          addNavItem: (fn: (s: Record<string, unknown>) => unknown) => {
            navItems.push(fn({ locale: "zh-CN" }));
            return () => {};
          },
        }),
        onDispose: () => {},
      } as never,
      {},
    );

    expect(navItems).toHaveLength(1);
    const randomPage = pages.get("friend-circle-random")!;
    const circlePage = pages.get("friend-circle")!;

    // Empty random fallback -> /circle
    const emptyRandom = await randomPage.load(
      {
        path: "/circle/random",
        url: new URL("https://site.example/circle/random"),
        db,
        site: {},
        preloadedSite: {},
      },
      {},
    );
    expect(emptyRandom?.rawResponse?.status).toBe(302);
    expect(emptyRandom?.rawResponse?.headers?.Location).toBe("/circle");

    const src = await createSource(db, {
      name: "Neighbor",
      siteUrl: "https://neighbor.example",
      feedUrl: "https://neighbor.example/rss.xml",
    });
    await persistSourceSyncSuccess(
      db,
      src.id,
      Array.from({ length: 22 }, (_, i) => ({
        guid: `n-${i}`,
        title: `Neighbor Post ${i}`,
        link: `https://neighbor.example/p/${i}`,
        summary: `Excerpt ${i}`,
        author: "Neighbor",
        publishedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString(),
        meta: null,
      })),
    );

    const filledRandom = await randomPage.load(
      {
        path: "/circle/random",
        url: new URL("https://site.example/circle/random"),
        db,
        site: {},
        preloadedSite: {},
      },
      {},
    );
    expect(filledRandom?.rawResponse?.status).toBe(302);
    expect(filledRandom?.rawResponse?.headers?.Location).toMatch(
      /^https:\/\/neighbor\.example\/p\/\d+$/,
    );

    const loaded = await circlePage.load(
      {
        path: "/circle",
        url: new URL("https://site.example/circle?page=2"),
        db,
        site: {},
        preloadedSite: { locale: "zh-CN" },
      },
      {},
    );
    expect((loaded!.data as { items: unknown[] }).items).toHaveLength(2);
    const node = circlePage.render({
      data: loaded!.data,
      theme: {},
      site: { locale: "zh-CN" },
      render: {},
      slots: {},
      renderIsland: () => null,
      url: new URL("https://site.example/circle?page=2"),
    });
    const html = renderNode(node as never);
    expect(html).toContain("友链朋友圈");
    expect(html).toContain("随机逛邻居");
    expect(html).toContain("/circle/random");
    expect(html).toContain("Neighbor Post 0");
    raw.close();
  });

  test("import-from-friends handles missing table gracefully and imports approved friends", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);

    const missing = await importFromFriendsTable(db, { discover: false });
    expect(missing).toEqual({ imported: 0, skipped: 0, tableFound: false });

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
        ('WithRSS', 'https://withrss.example', 'https://withrss.example/atom.xml', 'approved'),
        ('LocalBad', 'http://127.0.0.1:9999', NULL, 'approved'),
        ('Pending', 'https://pending.example', NULL, 'pending');
    `);

    const imported = await importFromFriendsTable(db, { discover: false });
    expect(imported).toEqual({ imported: 1, skipped: 1, tableFound: true });
    raw.close();
  });

  test("MCP tool list_friend_circle returns paginated items and server plugin registers queue/cron", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);

    const src = await createSource(db, {
      name: "MCP Feed",
      siteUrl: "https://mcp.example",
      feedUrl: "https://mcp.example/feed.xml",
    });
    await persistSourceSyncSuccess(db, src.id, [
      {
        guid: "m-1",
        title: "MCP Entry",
        link: "https://mcp.example/1",
        summary: "From MCP",
        author: "M",
        publishedAt: "2026-12-18T00:00:00.000Z",
        meta: null,
      },
    ]);

    const tool = FRIEND_CIRCLE_MCP_TOOLS[0]!;
    const res = await tool.execute(
      { sourceId: src.id, page: 1, pageSize: 10 },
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
    const payload = res.data as { items: Array<{ title: string }>; total: number };
    expect(payload.total).toBe(1);
    expect(payload.items[0]!.title).toBe("MCP Entry");

    const registeredQueueTasks: string[] = [];
    const registeredCronIds: string[] = [];
    const registeredTools: string[] = [];
    const mountedRoutes: string[] = [];

    friendCircleServerPlugin.apply(
      {
        require: (name: string) => {
          if (name === "db") return { raw: db };
          if (name === "router") {
            return {
              route: (prefix: string) => {
                mountedRoutes.push(prefix);
                return () => {};
              },
            };
          }
          throw new Error(`Unexpected service ${name}`);
        },
        service: (name: string) => {
          if (name === "queue") {
            return {
              register: (type: string) => {
                registeredQueueTasks.push(type);
                return () => {};
              },
              enqueue: async () => "queue",
              enqueueBatch: async () => "queue",
            };
          }
          if (name === "cron") {
            return {
              register: (id: string) => {
                registeredCronIds.push(id);
                return () => {};
              },
            };
          }
          if (name === "mcp") {
            return {
              registerTool: (def: { name: string }) => {
                registeredTools.push(def.name);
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

    expect(registeredQueueTasks).toContain(FRIEND_CIRCLE_FETCH_TASK);
    expect(registeredCronIds).toHaveLength(1);
    expect(registeredTools).toContain("list_friend_circle");
    expect(mountedRoutes).toContain("/v1/admin/friend-circle");
    expect(mountedRoutes).toContain("/v1/friend-circle");
    raw.close();
  });

  test("public API /v1/friend-circle/items and /random work with cache headers and filters", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const app = createFriendCirclePublicRoutes(() => db);

    // Empty /random falls back to /circle
    const emptyRandom = await app.fetch(new Request("https://site.example/random"));
    expect(emptyRandom.status).toBe(302);
    expect(emptyRandom.headers.get("Location")).toBe("/circle");
    expect(emptyRandom.headers.get("Cache-Control")).toBe("no-store");

    const srcA = await createSource(db, {
      name: "Alice",
      siteUrl: "https://alice.example",
      feedUrl: "https://alice.example/rss.xml",
    });
    const srcB = await createSource(db, {
      name: "Bob",
      siteUrl: "https://bob.example",
      feedUrl: "https://bob.example/atom.xml",
    });
    await persistSourceSyncSuccess(
      db,
      srcA.id,
      Array.from({ length: 3 }, (_, i) => ({
        guid: `a-${i}`,
        title: `Alice Post ${i}`,
        link: `https://alice.example/p/${i}`,
        summary: `A ${i}`,
        author: "Alice",
        publishedAt: new Date(Date.UTC(2026, 11, 2, 0, i)).toISOString(),
        meta: null,
      })),
    );
    await persistSourceSyncSuccess(db, srcB.id, [
      {
        guid: "b-0",
        title: "Bob Post 0",
        link: "https://bob.example/p/0",
        summary: "B 0",
        author: "Bob",
        publishedAt: new Date(Date.UTC(2026, 11, 3, 0, 0)).toISOString(),
        meta: null,
      },
    ]);

    const allRes = await app.fetch(new Request("https://site.example/items?page=1&pageSize=2"));
    expect(allRes.status).toBe(200);
    expect(allRes.headers.get("Cache-Control")).toBe("public, max-age=60, s-maxage=120");
    const allJson = (await allRes.json()) as {
      items: Array<{ title: string }>;
      sources: Array<{ name: string }>;
      total: number;
      page: number;
      pageSize: number;
    };
    expect(allJson.total).toBe(4);
    expect(allJson.page).toBe(1);
    expect(allJson.pageSize).toBe(2);
    expect(allJson.items).toHaveLength(2);
    expect(allJson.sources.map((s) => s.name)).toEqual(["Alice", "Bob"]);

    // Filter by source and cap pageSize at 50
    const filteredRes = await app.fetch(
      new Request(`https://site.example/items?source=${srcA.id}&pageSize=999`),
    );
    const filteredJson = (await filteredRes.json()) as {
      total: number;
      pageSize: number;
      items: Array<{ sourceId: number }>;
    };
    expect(filteredJson.total).toBe(3);
    expect(filteredJson.pageSize).toBe(50);
    expect(filteredJson.items.every((it) => it.sourceId === srcA.id)).toBe(true);

    const filledRandom = await app.fetch(new Request("https://site.example/random"));
    expect(filledRandom.status).toBe(302);
    expect(filledRandom.headers.get("Cache-Control")).toBe("no-store");
    expect(filledRandom.headers.get("Location")).toMatch(
      /^https:\/\/(alice|bob)\.example\/p\/\d+$/,
    );
    raw.close();
  });

  test("SSR /circle/page/2 matches, mounts island, and mirrorPaths caps pages across locales", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);

    const pages = new Map<string, MirrorableSsrPageDefinition<unknown>>();
    friendCircleSsrPlugin.apply(
      {
        require: () => ({
          addPage: (def: MirrorableSsrPageDefinition<unknown>) => {
            pages.set(def.id, def);
            return () => {};
          },
          addNavItem: () => () => {},
        }),
        onDispose: () => {},
      } as never,
      {},
    );

    const circlePage = pages.get("friend-circle")!;
    expect(circlePage.pluginId).toBe("friend-circle");
    expect(typeof circlePage.mirrorPaths).toBe("function");
    expect(circlePage.match("/circle")).toEqual({ routePath: "/circle", page: "1" });
    expect(circlePage.match("/circle/page/2")).toEqual({ routePath: "/circle", page: "2" });
    expect(circlePage.match("/circle/page/0")).toBeNull();
    expect(circlePage.match("/circle/page/abc")).toBeNull();

    // Create 15 sources x 30 items = 450 items (23 pages -> capped at MAX_MIRROR_PAGES=20)
    for (let s = 0; s < 15; s += 1) {
      const src = await createSource(db, {
        name: `Source ${s}`,
        siteUrl: `https://s${s}.example`,
        feedUrl: `https://s${s}.example/feed.xml`,
      });
      await persistSourceSyncSuccess(
        db,
        src.id,
        Array.from({ length: 30 }, (_, i) => ({
          guid: `s${s}-${i}`,
          title: `S${s} Post ${i}`,
          link: `https://s${s}.example/p/${i}`,
          summary: "Excerpt",
          author: `A${s}`,
          publishedAt: new Date(Date.UTC(2026, 11, 1, s, i)).toISOString(),
          meta: null,
        })),
      );
    }

    const mirrored = await buildCircleMirrorPaths({
      db,
      locales: ["zh-CN", "en"],
      defaultLocale: "zh-CN",
    });
    expect(mirrored).toHaveLength(MAX_MIRROR_PAGES * 2);
    expect(mirrored).toContain("/circle");
    expect(mirrored).toContain(`/circle/page/${MAX_MIRROR_PAGES}`);
    expect(mirrored).not.toContain(`/circle/page/${MAX_MIRROR_PAGES + 1}`);
    expect(mirrored).toContain("/en/circle");
    expect(mirrored).toContain(`/en/circle/page/${MAX_MIRROR_PAGES}`);

    const loaded = await circlePage.load(
      {
        path: "/circle/page/2",
        url: new URL("https://site.example/circle/page/2"),
        db,
        site: {},
        preloadedSite: { locale: "zh-CN" },
      },
      { page: "2" },
    );
    expect((loaded!.data as { page: number; items: unknown[] }).page).toBe(2);
    expect((loaded!.data as { items: unknown[] }).items).toHaveLength(20);

    const renderedIslands: Array<{
      name: string;
      hydrate?: string;
      props: Record<string, unknown>;
    }> = [];
    const node = circlePage.render({
      data: loaded!.data,
      theme: {},
      site: { locale: "zh-CN" },
      render: {},
      slots: {},
      renderIsland: (opts) => {
        renderedIslands.push(opts);
        return null;
      },
      url: new URL("https://site.example/circle/page/2"),
    });
    const html = renderNode(node as never);
    expect(renderedIslands).toEqual([
      {
        name: "friend-circle:circle",
        hydrate: "idle",
        props: {
          page: 2,
          pageSize: 20,
          sourceId: null,
          channelSlug: "circle",
          routePath: "/circle",
          layout: "article",
          columns: 1,
        },
      },
    ]);
    expect(html).toContain('data-fc-root="true"');
    expect(html).toContain('data-fc-filters="true"');
    expect(html).toContain('data-fc-list="true"');
    expect(html).toContain('data-fc-pagination="true"');
    expect(html).toContain('class="rin-circle-pagination-bar"');
    expect(html).toContain("rin-circle-page-prev");
    expect(html).toContain("rin-circle-page-info");
    expect(html).toContain("rin-circle-page-next");
    expect(html).toContain('href="/circle/page/3"');
    const css = await Bun.file(new URL("../styles.less", import.meta.url)).text();
    expect(css).toContain("grid-template-columns: 1fr auto 1fr;");
    raw.close();
  });

  test("rin.plugin.json declares workerRoutes, islands, and publicReadRoutes", () => {
    expect(manifest.workerRoutes).toEqual(["/circle/random"]);
    expect(manifest.islands).toEqual({ circle: "./src/island.ts" });
    expect(manifest.serverCapabilities.routes).toContain("/v1/friend-circle");
    expect(manifest.serverCapabilities.publicReadRoutes).toContain("/v1/friend-circle");
  });

  test("SourceRow relies on RinBadge built-in status dot without duplicate dots", async () => {
    const vue = await Bun.file(new URL("../admin/SourceRow.vue", import.meta.url)).text();
    expect(vue).not.toContain("fc-status-dot");
    expect(vue).toContain('if (props.source.lastStatus === "error") return "danger";');
  });

  test("SourceRow renders pinned as a subtle Pin icon instead of a stacked RinBadge", async () => {
    const vue = await Bun.file(new URL("../admin/SourceRow.vue", import.meta.url)).text();
    const titleRowMatch = vue.match(/<div class="fc-source-title-row">([\s\S]*?)<\/div>/);
    expect(titleRowMatch).not.toBeNull();
    const titleRow = titleRowMatch![1]!;
    expect(titleRow).toContain('<Pin :size="13"');
    expect(titleRow).toContain(":title=\"t('friendCircle.pinnedBadge')\"");
    expect(titleRow).toContain(":aria-label=\"t('friendCircle.pinnedBadge')\"");
    expect(titleRow.match(/<RinBadge\b/g)?.length ?? 0).toBe(1);
    expect(titleRow).toContain("props.source.moderationMode === 'review'");
  });

  test("registers unified task metadata, creates batch job via startJob, and honors cancellation", async () => {
    const { enqueueAllEnabledSources, enqueueSourceSync } = await import("../server/sync.ts");
    const { friendCircleServerPlugin } = await import("../server.ts");
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    await createSource(db, {
      name: "Alice",
      siteUrl: "https://alice.example.com",
      feedUrl: "https://alice.example.com/rss.xml",
      enabled: true,
    });

    let registeredMeta: Record<string, unknown> | undefined;
    let registeredHandler:
      | ((data: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>)
      | undefined;
    const startJobSpecs: Record<string, unknown>[] = [];
    const enqueueBatchCalls: Array<{ tasks: unknown[]; options?: unknown }> = [];

    const mockQueue = {
      register: (
        _type: string,
        handler: (data: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<void>,
        meta?: Record<string, unknown>,
      ) => {
        registeredHandler = handler;
        registeredMeta = meta;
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
        startJobSpecs.push(spec);
        return { id: "fc-job-1", generation: 1 };
      },
    };

    friendCircleServerPlugin.apply(
      {
        require: (name: string) => {
          if (name === "db") return { raw: db };
          if (name === "router") return { route: () => () => {} };
          return undefined;
        },
        service: (name: string) => (name === "queue" ? mockQueue : undefined),
        onDispose: () => {},
      } as never,
      {},
    );

    expect(registeredMeta).toEqual({
      pluginId: "friend-circle",
      title: "friendCircle.taskSync",
      permission: "site:manage",
      cacheScope: "plugin:friend-circle",
      retryable: true,
    });

    const count = await enqueueAllEnabledSources(db, mockQueue as never, {}, undefined, 50, {
      createdBy: 7,
    });
    expect(count).toBe(1);
    expect(startJobSpecs[0]).toMatchObject({
      type: "friend-circle:fetch-feed",
      pluginId: "friend-circle",
      dedupeKey: "friend-circle:sync",
      total: 1,
      cacheScope: "plugin:friend-circle",
      createdBy: 7,
    });
    expect(enqueueBatchCalls[0]?.options).toEqual({
      jobId: "fc-job-1",
      generation: 1,
      managed: true,
    });

    // Cancelled job exits before syncing
    const advances: unknown[] = [];
    await registeredHandler!(
      { sourceId: 1 },
      {
        db,
        env: {},
        attempts: 1,
        isFinalAttempt: true,
        job: {
          isCancelled: async () => true,
          advance: async (outcome: string, detail?: unknown) => {
            advances.push({ outcome, detail });
          },
        },
      },
    );
    expect(advances).toHaveLength(0);

    // Invalid sourceId skips cleanly
    await registeredHandler!(
      { sourceId: 0 },
      {
        db,
        env: {},
        attempts: 1,
        isFinalAttempt: true,
        job: {
          isCancelled: async () => false,
          advance: async (outcome: string, detail?: unknown) => {
            advances.push({ outcome, detail });
          },
        },
      },
    );
    expect(advances).toEqual([{ outcome: "skipped", detail: undefined }]);

    // Single-source sync does not set global dedupeKey
    await enqueueSourceSync(mockQueue as never, {}, undefined, [1], { createdBy: 7 });
    expect(startJobSpecs[1]?.dedupeKey).toBeNull();

    // Failed sync reports friend name and feed URL in result and job.advance item label
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("Bad Gateway", { status: 530 })) as unknown as typeof fetch;
    try {
      const srcRow = await getSourceById(db, 1);
      const syncRes = await syncSingleSource(db, 1);
      expect(syncRes.ok).toBe(false);
      expect(syncRes.sourceName).toBe(srcRow!.name);
      expect(syncRes.feedUrl).toBe(srcRow!.feedUrl);

      const failAdvances: Array<{ outcome: string; detail?: { error?: string; item?: string } }> =
        [];
      await registeredHandler!(
        { sourceId: 1 },
        {
          db,
          env: {},
          attempts: 1,
          isFinalAttempt: true,
          job: {
            isCancelled: async () => false,
            advance: async (outcome: string, detail?: { error?: string; item?: string }) => {
              failAdvances.push({ outcome, detail });
            },
          },
        },
      );
      expect(failAdvances).toHaveLength(1);
      expect(failAdvances[0]?.outcome).toBe("failed");
      expect(failAdvances[0]?.detail?.item).toBe(`${srcRow!.name} (${srcRow!.feedUrl})`);
      expect(failAdvances[0]?.detail?.error).toContain("530");
    } finally {
      globalThis.fetch = originalFetch;
    }

    raw.close();
  });

  test("public/admin GET routes run zero PRAGMA/DDL statements on existing schema and succeed on write-blocked D1", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    await createSource(db, {
      name: "ReadOnly Blog",
      siteUrl: "https://ro.example.com",
      feedUrl: "https://ro.example.com/feed.xml",
    });

    const ddlAndPragmaSqls: string[] = [];
    const readOnlyDb = {
      prepare(sql: string) {
        if (/^\s*(CREATE|ALTER|DROP|PRAGMA|INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)) {
          ddlAndPragmaSqls.push(sql);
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
            first: () => {
              if (isWriteOrPragma) throw new Error("D1_ERROR: daily row write limit exceeded");
              return s.first();
            },
            all: () => {
              if (isWriteOrPragma) throw new Error("D1_ERROR: daily row write limit exceeded");
              return s.all();
            },
            run: () => {
              if (isWriteOrPragma) throw new Error("D1_ERROR: daily row write limit exceeded");
              return s.run();
            },
          };
        };
        return wrap(inner);
      },
      batch: (stmts: Array<{ _raw: unknown }>) => db.batch(stmts.map((s) => s._raw) as never),
    };

    const pub = createFriendCirclePublicRoutes(() => readOnlyDb as never);
    const chRes = await pub.fetch(new Request("https://example.com/channels"), {
      DB: readOnlyDb,
    } as never);
    expect(chRes.status).toBe(200);
    const itemsRes = await pub.fetch(new Request("https://example.com/items"), {
      DB: readOnlyDb,
    } as never);
    expect(itemsRes.status).toBe(200);
    expect(ddlAndPragmaSqls).toHaveLength(0);

    raw.close();
  });
});
