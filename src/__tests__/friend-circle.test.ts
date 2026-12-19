import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { renderNode } from "@openrin/jsx";
import type { SsrPageDefinition } from "@openrin/plugin-kernel/ssr";
import { fetchAndParseFeed } from "../lib/feed-fetcher.ts";
import { parseFeed } from "../lib/feed-parser.ts";
import { FRIEND_CIRCLE_FETCH_TASK, MAX_FEED_BYTES } from "../lib/types.ts";
import { validateExternalFeedUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables, FRIEND_CIRCLE_MIGRATIONS } from "../migrations.ts";
import { friendCircleServerPlugin } from "../server.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "../server/mcp-tools.ts";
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
import { importFromFriendsTable } from "../server/sync.ts";
import { friendCircleSsrPlugin } from "../ssr.tsx";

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
    const remaining = raw.query("SELECT COUNT(*) AS c FROM friend_circle_items").get() as { c: number };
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
      { path: "/circle/random", url: new URL("https://site.example/circle/random"), db, site: {}, preloadedSite: {} },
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
      })),
    );

    const filledRandom = await randomPage.load(
      { path: "/circle/random", url: new URL("https://site.example/circle/random"), db, site: {}, preloadedSite: {} },
      {},
    );
    expect(filledRandom?.rawResponse?.status).toBe(302);
    expect(filledRandom?.rawResponse?.headers?.Location).toMatch(/^https:\/\/neighbor\.example\/p\/\d+$/);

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
    expect((loaded?.data as { items: unknown[] }).items).toHaveLength(2);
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
      },
    ]);

    const tool = FRIEND_CIRCLE_MCP_TOOLS[0]!;
    const res = await tool.execute({ sourceId: src.id, page: 1, pageSize: 10 }, {
      origin: "https://site.example",
      headers: new Headers(),
      user: null,
      authMode: null,
      sessionId: null,
      rawDb: db,
      internalFetch: async () => new Response(),
    });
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
    raw.close();
  });
});
