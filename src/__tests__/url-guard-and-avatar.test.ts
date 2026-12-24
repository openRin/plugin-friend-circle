import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import { isBlockedHost, sanitizeHttpUrl, validateExternalFeedUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import { createFriendCircleRoutes } from "../server/routes.ts";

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
});
