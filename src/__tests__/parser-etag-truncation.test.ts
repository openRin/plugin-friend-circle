import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { fetchAndParseFeed } from "../lib/feed-fetcher.ts";
import { parseFeed, parseRssItem } from "../lib/feed-parser.ts";
import { isSafeRelativeUrl, sanitizeAvatarUrl } from "../lib/sanitize-url.ts";
import { validateSourceAvatarUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import {
  createSource,
  FEED_TRUNCATED_WARNING,
  getSourceById,
  persistSourceSyncNotModified,
} from "../server/repository.ts";
import { importFromFriendsTable, syncSingleSource } from "../server/sync.ts";

const NOW_ISO = "2026-12-29T09:00:00.000Z";
const LATER_ISO = "2026-12-29T10:00:00.000Z";
const ENCODER = new TextEncoder();

function createSqliteD1() {
  const raw = new Database(":memory:");
  const executedSqls: string[] = [];

  const makeStmt = (sql: string, params: unknown[] = []): RinD1PreparedStatement => {
    const stmt = {
      bind(...nextParams: unknown[]) {
        return makeStmt(sql, nextParams);
      },
      async first<T = Record<string, unknown>>() {
        executedSqls.push(sql);
        return (raw.query(sql).get(...(params as never[])) as T | null | undefined) ?? null;
      },
      async all<T = Record<string, unknown>>() {
        executedSqls.push(sql);
        return {
          results: raw.query(sql).all(...(params as never[])) as T[],
          success: true,
          meta: {},
        };
      },
      async run() {
        executedSqls.push(sql);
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
    executedSqls,
    resetSqls: () => {
      executedSqls.length = 0;
    },
    writeSqls: () => executedSqls.filter((s) => /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(s)),
  };
}

describe("feed parser linear-time safety and entity escaping", () => {
  test("parses crafted large unclosed <![CDATA[ and <description blocks in linear time", () => {
    const hugeUnclosedCdata = `<title>Safe</title><link>https://slow.example/1</link><description><![CDATA[${"A".repeat(
      2_000_000,
    )}`;
    const t0 = performance.now();
    const item = parseRssItem(hugeUnclosedCdata, "https://slow.example/rss.xml", NOW_ISO);
    const elapsedCdata = performance.now() - t0;
    expect(item).not.toBeNull();
    expect(item!.title).toBe("Safe");
    expect(item!.summary).toBe("");
    expect(elapsedCdata).toBeLessThan(200);

    const repeatedUnclosed = `${"<description><![CDATA[".repeat(50_000)}${"B".repeat(500_000)}`;
    const t1 = performance.now();
    const item2 = parseRssItem(
      `<link>https://slow.example/2</link>${repeatedUnclosed}`,
      "https://slow.example/rss.xml",
      NOW_ISO,
    );
    const elapsedRepeated = performance.now() - t1;
    expect(item2).not.toBeNull();
    expect(item2!.summary).toBe("");
    expect(elapsedRepeated).toBeLessThan(200);

    const hugeUnclosedDescriptionXml = `<rss version="2.0"><channel><item><link>https://slow.example/3</link><description><![CDATA[${"x".repeat(
      200_000,
    )}]]></description></item>${"<item><title>x".repeat(20_000)}</channel></rss>`;
    const t2 = performance.now();
    const feed = parseFeed(hugeUnclosedDescriptionXml, "https://slow.example/rss.xml", NOW_ISO);
    const elapsedFeed = performance.now() - t2;
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]!.summary.length).toBeLessThanOrEqual(240);
    expect(elapsedFeed).toBeLessThan(200);
  });

  test("does not double-decode HTML entities so &amp;lt;script&amp;gt; stays escaped", () => {
    const rss = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0"><channel>
        <item>
          <guid>ent-1</guid>
          <title>&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;</title>
          <link>https://ent.example/1</link>
          <description>&amp;lt;script&amp;gt;evil()&amp;lt;/script&amp;gt; &lt;b&gt;ok&lt;/b&gt;</description>
          <pubDate>Tue, 29 Dec 2026 08:00:00 GMT</pubDate>
        </item>
      </channel></rss>`;
    const parsed = parseFeed(rss, "https://ent.example/rss.xml", NOW_ISO);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]!.title).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(parsed.items[0]!.summary).toBe("&lt;script&gt;evil()&lt;/script&gt; ok");
    expect(parsed.items[0]!.title).not.toContain("<script>");
    expect(parsed.items[0]!.summary).not.toContain("<script>");
  });
});

describe("conditional fetch (304 Not Modified), shared timeout, and truncation status", () => {
  test("sends If-None-Match/If-Modified-Since, handles 304 before 3xx, and skips redundant D1 writes", async () => {
    const { db, raw, resetSqls, writeSqls } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "Conditional Feed",
      siteUrl: "https://cond.example",
      feedUrl: "https://cond.example/rss.xml",
    });

    const rssBody = `<rss version="2.0"><channel><item><guid>c-1</guid><title>Post 1</title><link>https://cond.example/1</link><pubDate>Tue, 29 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>`;
    const seenHeaders: Headers[] = [];

    // 1. Initial 200 stores ETag and Last-Modified
    const first = await syncSingleSource(db, src.id, {
      nowIso: NOW_ISO,
      fetchImpl: async (_input, init) => {
        seenHeaders.push(new Headers(init?.headers));
        return new Response(rssBody, {
          status: 200,
          headers: {
            "content-type": "application/rss+xml",
            etag: '"v1-abc"',
            "last-modified": "Tue, 29 Dec 2026 08:00:00 GMT",
          },
        });
      },
    });
    expect(first.ok).toBe(true);
    expect(first.notModified).toBeUndefined();
    expect(first.itemCount).toBe(1);
    expect(seenHeaders[0]!.get("if-none-match")).toBeNull();
    expect(seenHeaders[0]!.get("if-modified-since")).toBeNull();

    // 2. Subsequent 304 sends stored conditional headers and performs ZERO D1 writes
    resetSqls();
    const second = await syncSingleSource(db, src.id, {
      nowIso: LATER_ISO,
      fetchImpl: async (_input, init) => {
        seenHeaders.push(new Headers(init?.headers));
        return new Response(null, { status: 304 });
      },
    });
    expect(second.ok).toBe(true);
    expect(second.notModified).toBe(true);
    expect(second.itemCount).toBe(1);
    expect(seenHeaders[1]!.get("if-none-match")).toBe('"v1-abc"');
    expect(seenHeaders[1]!.get("if-modified-since")).toBe("Tue, 29 Dec 2026 08:00:00 GMT");
    expect(writeSqls()).toHaveLength(0);

    const after304 = await getSourceById(db, src.id);
    expect(after304?.lastFetchedAt).toBe(NOW_ISO);
    expect(after304?.lastStatus).toBe("ok");

    // 3. With advanceRoundRobin=true (cron >= MAX_CRON_SOURCES), 304 advances last_fetched_at
    resetSqls();
    const third = await syncSingleSource(db, src.id, {
      nowIso: LATER_ISO,
      advanceRoundRobin: true,
      fetchImpl: async () => new Response(null, { status: 304 }),
    });
    expect(third.notModified).toBe(true);
    expect(writeSqls()).toHaveLength(1);
    expect((await getSourceById(db, src.id))?.lastFetchedAt).toBe(LATER_ISO);

    // 4. 304 with updated ETag persists the new validator
    resetSqls();
    await persistSourceSyncNotModified(db, src.id, LATER_ISO, { etag: '"v2-def"' });
    expect(writeSqls()).toHaveLength(1);
    const stored = raw
      .query("SELECT etag, last_modified FROM friend_circle_sources WHERE id = ?")
      .get(src.id) as { etag: string; last_modified: string };
    expect(stored.etag).toBe('"v2-def"');
    expect(stored.last_modified).toBe("Tue, 29 Dec 2026 08:00:00 GMT");

    raw.close();
  });

  test("falls back cleanly on legacy friend_circle_sources table missing etag/last_modified", async () => {
    const { db, raw } = createSqliteD1();
    raw.exec(`
      CREATE TABLE friend_circle_sources (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel_id INTEGER NOT NULL DEFAULT 1,
        name TEXT NOT NULL,
        site_url TEXT NOT NULL,
        feed_url TEXT NOT NULL,
        avatar_url TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        moderation_mode TEXT NOT NULL DEFAULT 'auto',
        pinned INTEGER NOT NULL DEFAULT 0,
        last_status TEXT NOT NULL DEFAULT 'pending',
        last_error TEXT NOT NULL DEFAULT '',
        last_fetched_at TEXT,
        item_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (channel_id, feed_url)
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
        meta_json TEXT NOT NULL DEFAULT '',
        published_at TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        UNIQUE (source_id, guid)
      );
      INSERT INTO friend_circle_sources (name, site_url, feed_url, created_at, updated_at)
      VALUES ('Legacy', 'https://legacy.example', 'https://legacy.example/rss.xml', '${NOW_ISO}', '${NOW_ISO}');
    `);

    const syncRes = await syncSingleSource(db, 1, {
      nowIso: NOW_ISO,
      fetchImpl: async () =>
        new Response(
          `<rss version="2.0"><channel><item><guid>l-1</guid><title>Old Schema OK</title><link>https://legacy.example/1</link></item></channel></rss>`,
          { status: 200, headers: { etag: '"legacy-etag"' } },
        ),
    });
    expect(syncRes.ok).toBe(true);
    expect(syncRes.itemCount).toBe(1);

    const nmRes = await syncSingleSource(db, 1, {
      nowIso: LATER_ISO,
      fetchImpl: async () => new Response(null, { status: 304 }),
    });
    expect(nmRes.ok).toBe(true);
    expect(nmRes.notModified).toBe(true);

    raw.close();
  });

  test("records non-fatal truncation indicator on hitStreamCap and clears it on full sync", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const src = await createSource(db, {
      name: "Oversized Feed",
      siteUrl: "https://cap.example",
      feedUrl: "https://cap.example/rss.xml",
    });

    const hugePad = "Z".repeat(600_000);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          ENCODER.encode(
            `<rss version="2.0"><channel><item><guid>cap-1</guid><title>One</title><link>https://cap.example/1</link><description>Short</description></item>`,
          ),
        );
        controller.enqueue(
          ENCODER.encode(
            `<item><guid>cap-2</guid><title>Huge</title><link>https://cap.example/2</link><description>${hugePad}</description></item></channel></rss>`,
          ),
        );
        controller.close();
      },
    });

    const fetched = await fetchAndParseFeed("https://cap.example/rss.xml", {
      nowIso: NOW_ISO,
      maxBytes: 64 * 1024,
      maxStreamBytes: 128 * 1024,
      fetchImpl: async () => new Response(stream, { status: 200 }),
    });
    expect(fetched.notModified).toBeUndefined();
    if (fetched.notModified) throw new Error("unexpected 304");
    expect(fetched.items).toHaveLength(1);
    expect(fetched.truncated).toBe(true);

    // Same via syncSingleSource records FEED_TRUNCATED_WARNING with last_status='ok'
    const hugePad2 = "Q".repeat(5 * 1024 * 1024);
    const syncTruncated = await syncSingleSource(db, src.id, {
      nowIso: NOW_ISO,
      fetchImpl: async () =>
        new Response(
          `<rss version="2.0"><channel><item><guid>cap-1</guid><title>One</title><link>https://cap.example/1</link></item><item><guid>cap-2</guid><title>Huge</title><link>https://cap.example/2</link><description>${hugePad2}</description></item></channel></rss>`,
          { status: 200 },
        ),
    });
    expect(syncTruncated.ok).toBe(true);
    expect(syncTruncated.truncated).toBe(true);
    const afterTrunc = await getSourceById(db, src.id);
    expect(afterTrunc?.lastStatus).toBe("ok");
    expect(afterTrunc?.lastError).toBe(FEED_TRUNCATED_WARNING);

    // Next normal sync clears the truncation warning
    const syncFull = await syncSingleSource(db, src.id, {
      nowIso: LATER_ISO,
      fetchImpl: async () =>
        new Response(
          `<rss version="2.0"><channel><item><guid>cap-1</guid><title>One</title><link>https://cap.example/1</link></item></channel></rss>`,
          { status: 200 },
        ),
    });
    expect(syncFull.ok).toBe(true);
    expect(syncFull.truncated).toBeUndefined();
    expect((await getSourceById(db, src.id))?.lastError).toBe("");

    raw.close();
  });

  test("response.body === null fallback measures UTF-8 bytes rather than UTF-16 length", async () => {
    // 1000 CJK chars = 1000 UTF-16 code units, 3000 UTF-8 bytes
    const cjkPad = "中".repeat(1000);
    const xml = `<rss version="2.0"><channel><item><guid>u-1</guid><title>CJK</title><link>https://utf8.example/1</link><description>ok</description></item><item><guid>u-2</guid><title>Pad</title><link>https://utf8.example/2</link><description>${cjkPad}</description></item></channel></rss>`;
    const fakeResponse = {
      status: 200,
      ok: true,
      headers: new Headers({ "content-type": "application/rss+xml" }),
      body: null,
      text: async () => xml,
    } as unknown as Response;

    const parsed = await fetchAndParseFeed("https://utf8.example/rss.xml", {
      nowIso: NOW_ISO,
      maxBytes: 256,
      maxStreamBytes: 1500, // > xml.length (~1250), < UTF-8 bytes (~3250)
      fetchImpl: async () => fakeResponse,
    });
    if (parsed.notModified) throw new Error("unexpected 304");
    expect(parsed.items).toHaveLength(1);
    expect(parsed.truncated).toBe(true);
  });

  test("uses a single shared AbortSignal across redirect hops", async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    let hop = 0;
    const res = await fetchAndParseFeed("https://redir.example/start", {
      timeoutMs: 5000,
      nowIso: NOW_ISO,
      fetchImpl: async (_url, init) => {
        signals.push(init?.signal);
        hop += 1;
        if (hop === 1) {
          return new Response(null, {
            status: 302,
            headers: { location: "https://redir.example/final" },
          });
        }
        return new Response(
          `<rss version="2.0"><channel><item><guid>r-1</guid><title>Done</title><link>https://redir.example/1</link></item></channel></rss>`,
          { status: 200 },
        );
      },
    });
    expect(res.notModified).toBeUndefined();
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeDefined();
    expect(signals[0]).toBe(signals[1]);
  });
});

describe("URL guard hardening and importer avatar validation", () => {
  test("rejects bare '/' in relative URL helpers", () => {
    expect(isSafeRelativeUrl("/")).toBe(false);
    expect(sanitizeAvatarUrl("/")).toBeNull();
    expect(validateSourceAvatarUrl("/")).toBeNull();
    expect(isSafeRelativeUrl("/a")).toBe(true);
    expect(validateSourceAvatarUrl("/blob/a.webp")).toBe("/blob/a.webp");
  });

  test("importFromFriendsTable uses validateSourceAvatarUrl to reject private hosts and bare '/'", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    raw.exec(`
      CREATE TABLE friends (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        site_url TEXT NOT NULL,
        rss_url TEXT,
        avatar_url TEXT,
        status TEXT NOT NULL
      );
      INSERT INTO friends (name, site_url, rss_url, avatar_url, status) VALUES
        ('PrivateAvatar', 'https://priv.example', 'https://priv.example/rss.xml', 'http://127.0.0.1/avatar.png', 'approved'),
        ('MetadataAvatar', 'https://meta.example', 'https://meta.example/rss.xml', 'http://169.254.169.254/a.png', 'approved'),
        ('BareSlashAvatar', 'https://slash.example', 'https://slash.example/rss.xml', '/', 'approved'),
        ('ValidRelAvatar', 'https://rel2.example', 'https://rel2.example/rss.xml', '/images/ok.webp', 'approved'),
        ('ValidExtAvatar', 'https://ext.example', 'https://ext.example/rss.xml', 'https://cdn.ext.example/ok.png', 'approved');
    `);

    const result = await importFromFriendsTable(db, { discover: false });
    expect(result.imported).toBe(5);
    const rows = raw.query("SELECT name, avatar_url FROM friend_circle_sources").all() as Array<{
      name: string;
      avatar_url: string;
    }>;
    const map = new Map(rows.map((r) => [r.name, r.avatar_url]));
    expect(map.get("PrivateAvatar")).toBe("");
    expect(map.get("MetadataAvatar")).toBe("");
    expect(map.get("BareSlashAvatar")).toBe("");
    expect(map.get("ValidRelAvatar")).toBe("/images/ok.webp");
    expect(map.get("ValidExtAvatar")).toBe("https://cdn.ext.example/ok.png");

    raw.close();
  });
});
