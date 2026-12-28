import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import { renderNode } from "@openrin/jsx";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { renderSafeCardTemplate } from "../lib/card-template.ts";
import {
  isBlockedHost,
  sanitizeAvatarUrl,
  sanitizeHttpUrl,
  validateExternalFeedUrl,
  validateSourceAvatarUrl,
} from "../lib/url-guard.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import { createFriendCircleRoutes } from "../server/routes.ts";
import { importFromFriendsTable } from "../server/sync.ts";
import { renderCircleItems } from "../ssr/circle-cards.tsx";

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

function createAdminTestApp(db: RinD1Database) {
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

describe("isBlockedHost and validateExternalFeedUrl (delegated to @openrin/server/utils)", () => {
  test("blocks obfuscated decimal, hex, octal, and short IPv4 addresses", () => {
    const blockedHosts = [
      "2130706433", // decimal 127.0.0.1
      "2852039166", // decimal 169.254.169.254
      "0x7f000001", // hex 127.0.0.1
      "0x7f.0.0.1", // mixed hex dotted
      "0177.0.0.1", // octal 127.0.0.1
      "127.0.0.01", // leading zero octet
      "127.1", // short 2-part form
      "127.0.1", // short 3-part form
      "10.0.1", // short private form
      "192.88.99.1", // RFC 7526 deprecated 6to4 relay
      "198.51.100.1", // TEST-NET-2
      "203.0.113.1", // TEST-NET-3
    ];
    for (const host of blockedHosts) {
      expect(isBlockedHost(host)).toBe(true);
    }

    const blockedUrls = [
      "http://2130706433/feed.xml",
      "http://0x7f000001/feed.xml",
      "http://0177.0.0.1/feed.xml",
      "http://127.1/feed.xml",
      "http://192.88.99.1/feed.xml",
    ];
    for (const url of blockedUrls) {
      expect(validateExternalFeedUrl(url)).toBeNull();
    }
  });

  test("blocks single-label internal hosts and reserved suffixes", () => {
    const blockedHosts = [
      "localhost",
      "localhost.",
      "foo.localhost",
      "intranet",
      "metadata",
      "redis",
      "printer.local",
      "service.internal",
      "metadata.google.internal",
      "router.home.arpa",
      "db.localdomain",
    ];
    for (const host of blockedHosts) {
      expect(isBlockedHost(host)).toBe(true);
      expect(validateExternalFeedUrl(`http://${host}/feed.xml`)).toBeNull();
    }
  });

  test("blocks NAT64, 6to4, Teredo, documentation, multicast, and mapped IPv6", () => {
    const blockedIpv6 = [
      "::",
      "::1",
      "::127.0.0.1", // IPv4-compatible
      "::ffff:127.0.0.1", // IPv4-mapped loopback
      "::ffff:8.8.8.8", // IPv4-mapped (entire ::ffff:0:0/96 blocked)
      "::ffff:0:127.0.0.1", // IPv4-translated
      "64:ff9b::127.0.0.1", // NAT64 RFC 6052
      "64:ff9b:1::1", // NAT64 RFC 8215
      "100::1", // discard-only
      "2001::1", // Teredo / IETF special
      "2001:db8::1", // documentation
      "2002:7f00:0001::", // 6to4
      "fc00::1", // unique local
      "fd12:3456:789a::1", // unique local
      "fe80::1", // link-local
      "fec0::1", // site-local
      "ff02::1", // multicast
    ];
    for (const addr of blockedIpv6) {
      expect(isBlockedHost(addr)).toBe(true);
      expect(isBlockedHost(`[${addr}]`)).toBe(true);
      expect(validateExternalFeedUrl(`http://[${addr}]/feed.xml`)).toBeNull();
    }

    expect(isBlockedHost("2606:4700:4700::1111")).toBe(false);
    expect(validateExternalFeedUrl("https://[2606:4700:4700::1111]/feed.xml")).toBe(
      "https://[2606:4700:4700::1111]/feed.xml",
    );
    expect(validateExternalFeedUrl("https://blog.openrin.org/feed.xml")).toBe(
      "https://blog.openrin.org/feed.xml",
    );
    expect(sanitizeHttpUrl("https://blog.openrin.org/avatar.png")).toBe(
      "https://blog.openrin.org/avatar.png",
    );
  });
});

describe("avatarUrl validation on admin source routes", () => {
  test("POST /sources rejects non-empty invalid or blocked avatarUrl with 400", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const app = createAdminTestApp(db);

    const invalidAvatars = [
      "not-a-url",
      "javascript:alert(1)",
      "https://user:pass@alice.example/avatar.png",
      "http://127.0.0.1/avatar.png",
      "http://0x7f000001/avatar.png",
      "http://metadata.internal/avatar.png",
      "http://[64:ff9b::127.0.0.1]/avatar.png",
    ];

    for (const avatarUrl of invalidAvatars) {
      const res = await app.fetch(
        new Request("https://site.example/sources", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Alice",
            siteUrl: "https://alice.example",
            feedUrl: "https://alice.example/feed.xml",
            avatarUrl,
          }),
        }),
      );
      expect(res.status).toBe(400);
    }

    const okEmpty = await app.fetch(
      new Request("https://site.example/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Alice",
          siteUrl: "https://alice.example",
          feedUrl: "https://alice.example/feed.xml",
          avatarUrl: "",
        }),
      }),
    );
    expect(okEmpty.status).toBe(201);
    const createdEmpty = (await okEmpty.json()) as { item: { id: number; avatarUrl: string } };
    expect(createdEmpty.item.avatarUrl).toBe("");

    const okValid = await app.fetch(
      new Request("https://site.example/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Bob",
          siteUrl: "https://bob.example",
          feedUrl: "https://bob.example/feed.xml",
          avatarUrl: "https://bob.example/avatar.png",
        }),
      }),
    );
    expect(okValid.status).toBe(201);
    const createdValid = (await okValid.json()) as { item: { id: number; avatarUrl: string } };
    expect(createdValid.item.avatarUrl).toBe("https://bob.example/avatar.png");

    raw.close();
  });

  test("PUT and PATCH /sources/:id reject invalid or blocked avatarUrl with 400 and allow clearing with empty string", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const app = createAdminTestApp(db);

    const createRes = await app.fetch(
      new Request("https://site.example/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Carol",
          siteUrl: "https://carol.example",
          feedUrl: "https://carol.example/feed.xml",
          avatarUrl: "https://carol.example/avatar.png",
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { item } = (await createRes.json()) as { item: { id: number } };

    for (const method of ["PUT", "PATCH"] as const) {
      for (const avatarUrl of [
        "ftp://carol.example/avatar.png",
        "http://169.254.169.254/latest/meta-data/",
        "http://intranet/avatar.png",
      ]) {
        const res = await app.fetch(
          new Request(`https://site.example/sources/${item.id}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ avatarUrl }),
          }),
        );
        expect(res.status).toBe(400);
      }
    }

    const updateRes = await app.fetch(
      new Request(`https://site.example/sources/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: "https://cdn.carol.example/new.png" }),
      }),
    );
    expect(updateRes.status).toBe(200);
    expect(((await updateRes.json()) as { item: { avatarUrl: string } }).item.avatarUrl).toBe(
      "https://cdn.carol.example/new.png",
    );

    const clearRes = await app.fetch(
      new Request(`https://site.example/sources/${item.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ avatarUrl: "   " }),
      }),
    );
    expect(clearRes.status).toBe(200);
    expect(((await clearRes.json()) as { item: { avatarUrl: string } }).item.avatarUrl).toBe("");

    raw.close();
  });

  test("root-relative avatar URLs are accepted across helpers, routes, import, SSR, and card templates", async () => {
    expect(sanitizeAvatarUrl("/blob/friends/alice.webp")).toBe("/blob/friends/alice.webp");
    expect(sanitizeAvatarUrl("/images/avatar.png")).toBe("/images/avatar.png");
    expect(sanitizeAvatarUrl("https://alice.example/a.png")).toBe("https://alice.example/a.png");
    expect(sanitizeAvatarUrl("//evil.example/a.png")).toBeNull();
    expect(sanitizeAvatarUrl("/bad\\avatar.png")).toBeNull();
    expect(sanitizeAvatarUrl("/ava\x00tar.png")).toBeNull();
    expect(sanitizeAvatarUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeHttpUrl("https://alice.example/a\x00.png")).toBeNull();

    expect(validateSourceAvatarUrl("/blob/friends/alice.webp")).toBe("/blob/friends/alice.webp");
    expect(validateSourceAvatarUrl("/images/avatar.png")).toBe("/images/avatar.png");
    expect(validateSourceAvatarUrl("//evil.example/a.png")).toBeNull();
    expect(validateSourceAvatarUrl("/bad\\avatar.png")).toBeNull();
    expect(validateSourceAvatarUrl("/ava\x00tar.png")).toBeNull();
    expect(validateSourceAvatarUrl("http://127.0.0.1/a.png")).toBeNull();

    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    const app = createAdminTestApp(db);

    for (const avatarUrl of ["/blob/friends/alice.webp", "/images/avatar.png"]) {
      const res = await app.fetch(
        new Request("https://site.example/sources", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: `Source ${avatarUrl}`,
            siteUrl: "https://alice.example",
            feedUrl: `https://alice.example${avatarUrl}.xml`,
            avatarUrl,
          }),
        }),
      );
      expect(res.status).toBe(201);
      const { item } = (await res.json()) as { item: { id: number; avatarUrl: string } };
      expect(item.avatarUrl).toBe(avatarUrl);

      for (const method of ["PUT", "PATCH"] as const) {
        const upd = await app.fetch(
          new Request(`https://site.example/sources/${item.id}`, {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ avatarUrl: "/assets/updated.webp" }),
          }),
        );
        expect(upd.status).toBe(200);
        expect(((await upd.json()) as { item: { avatarUrl: string } }).item.avatarUrl).toBe(
          "/assets/updated.webp",
        );
      }
    }

    for (const badAvatar of [
      "//evil.example/a.png",
      "/bad\\avatar.png",
      "/ava\x00tar.png",
      "not-a-url",
      "javascript:alert(1)",
      "http://127.0.0.1/a.png",
    ]) {
      const res = await app.fetch(
        new Request("https://site.example/sources", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Bad",
            siteUrl: "https://bad.example",
            feedUrl: "https://bad.example/feed.xml",
            avatarUrl: badAvatar,
          }),
        }),
      );
      expect(res.status).toBe(400);
    }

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
        ('BlobFriend', 'https://blob.example', 'https://blob.example/rss.xml', '/blob/friends/1.webp', 'approved'),
        ('RelFriend', 'https://rel.example', 'https://rel.example/rss.xml', '/avatar.png', 'approved'),
        ('ProtoRelFriend', 'https://proto.example', 'https://proto.example/rss.xml', '//evil.com/a.png', 'approved'),
        ('JsFriend', 'https://js.example', 'https://js.example/rss.xml', 'javascript:alert(1)', 'approved');
    `);
    const importRes = await importFromFriendsTable(db, { discover: false });
    expect(importRes.imported).toBe(4);
    const imported = raw
      .query("SELECT name, avatar_url FROM friend_circle_sources WHERE name LIKE '%Friend'")
      .all() as Array<{ name: string; avatar_url: string }>;
    const byName = new Map(imported.map((r) => [r.name, r.avatar_url]));
    expect(byName.get("BlobFriend")).toBe("/blob/friends/1.webp");
    expect(byName.get("RelFriend")).toBe("/avatar.png");
    expect(byName.get("ProtoRelFriend")).toBe("");
    expect(byName.get("JsFriend")).toBe("");

    const sampleItem = {
      id: 1,
      sourceId: 1,
      sourceName: "Alice",
      sourceSiteUrl: "https://alice.example",
      sourceAvatarUrl: "/blob/friends/alice.webp",
      guid: "hello-1",
      author: "Alice",
      title: "Hello",
      link: "https://alice.example/hello",
      summary: "World",
      publishedAt: "2026-12-28T00:00:00.000Z",
      status: "approved" as const,
      fetchedAt: "2026-12-28T00:00:00.000Z",
      meta: { icon: "/images/app-icon.png" },
    };
    for (const layout of ["article", "product", "compact"] as const) {
      const html = renderNode(
        renderCircleItems({
          items: [sampleItem],
          layout,
          columns: 1,
          pinnedLabel: "Pinned",
          openDetailLabel: "Open",
        }),
      );
      const expected = layout === "product" ? "/images/app-icon.png" : "/blob/friends/alice.webp";
      expect(html).toContain(expected);
    }

    const customHtml = await renderSafeCardTemplate(
      '<img src="{{icon}}"><img src="{{source.avatar}}">',
      sampleItem,
    );
    expect(customHtml).toContain("/images/app-icon.png");
    expect(customHtml).toContain("/blob/friends/alice.webp");

    const dialogSrc = await Bun.file(
      new URL("../admin/SourceEditorDialog.vue", import.meta.url),
    ).text();
    const avatarInputMatch = dialogSrc.match(/<RinInput\s+v-model="avatarUrl"[^>]*\/>/);
    expect(avatarInputMatch).not.toBeNull();
    expect(avatarInputMatch?.[0]).not.toMatch(/\btype\s*=\s*["']url["']/);
    expect(avatarInputMatch?.[0]).toContain('inputmode="url"');

    raw.close();
  });
});
