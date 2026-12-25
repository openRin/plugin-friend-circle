import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import type { RinD1Database, RinD1PreparedStatement } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { AppError } from "@openrin/server/errors";
import {
  extractTimezoneFromI18nJson,
  normalizeSyncScheduleStored,
  resolveLocalHourUtcMs,
  shouldRunScheduledSync,
} from "../lib/sync-schedule.ts";
import {
  FRIEND_CIRCLE_CRON_ID,
  FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY,
  type FriendCircleSyncScheduleDTO,
} from "../lib/types.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import {
  createSource,
  readSyncSchedule,
  recordLastScheduledSyncAt,
  saveSyncSchedule,
} from "../server/repository.ts";
import { createFriendCircleRoutes } from "../server/routes.ts";
import { friendCircleServerPlugin } from "../server.ts";

function createSqliteD1(options?: { withSiteSettings?: boolean }): {
  db: RinD1Database;
  raw: Database;
} {
  const raw = new Database(":memory:");
  if (options?.withSiteSettings !== false) {
    raw.exec(`
      CREATE TABLE IF NOT EXISTS site_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        is_public INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )
    `);
  }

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

function setSiteSetting(raw: Database, key: string, value: unknown, isPublic = 0): void {
  raw
    .query(
      `INSERT INTO site_settings (key, value_json, is_public, updated_at)
       VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z')
       ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, is_public = excluded.is_public`,
    )
    .run(key, JSON.stringify(value), isPublic);
}

function createAdminTestApp(
  db: RinD1Database,
  user: { id: number; role: string } | null = { id: 1, role: "admin" },
) {
  const app = new Router<ServerEnv>();
  app.onError((err, c) => {
    if (err instanceof AppError) {
      return c.json({ error: { code: err.code, message: err.message } }, err.status as never);
    }
    return c.json({ error: { code: "INTERNAL", message: String(err) } }, 500);
  });
  app.use("*", async (c, next) => {
    c.set("rawDb", db as never);
    if (user) {
      c.set("user", user as never);
    }
    return next();
  });
  app.route(
    "/",
    createFriendCircleRoutes(() => db),
  );
  return app;
}

function registerPluginForCron(db: RinD1Database) {
  let cronHandler: ((ctx: Record<string, unknown>) => Promise<void>) | undefined;
  const enqueueBatchCalls: Array<Array<{ type: string; data: Record<string, unknown> }>> = [];

  friendCircleServerPlugin.apply(
    {
      require: (name: string) => {
        if (name === "db") return { raw: db };
        if (name === "router") return { route: () => () => {} };
        throw new Error(`Unexpected service ${name}`);
      },
      service: (name: string) => {
        if (name === "queue") {
          return {
            register: () => () => {},
            enqueue: async () => "queue",
            enqueueBatch: async (
              _env: Record<string, unknown>,
              _execCtx: unknown,
              tasks: Array<{ type: string; data: Record<string, unknown> }>,
            ) => {
              enqueueBatchCalls.push(tasks);
              return "queue";
            },
          };
        }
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

  return { cronHandler: cronHandler!, enqueueBatchCalls };
}

describe("shouldRunScheduledSync pure scheduling", () => {
  test("off mode always skips", () => {
    const sched: FriendCircleSyncScheduleDTO = {
      mode: "off",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "UTC",
      lastScheduledSyncAt: null,
    };
    expect(shouldRunScheduledSync(sched, Date.parse("2026-12-24T03:00:00.000Z"))).toBe(false);
    expect(
      shouldRunScheduledSync(
        { ...sched, lastScheduledSyncAt: "2020-01-01T00:00:00.000Z" },
        Date.parse("2026-12-24T03:00:00.000Z"),
      ),
    ).toBe(false);
  });

  test("interval mode handles first run, jitter tolerance, throttling, and invalid timestamps", () => {
    const base: FriendCircleSyncScheduleDTO = {
      mode: "interval",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "UTC",
      lastScheduledSyncAt: null,
    };
    const t0 = Date.parse("2026-12-24T00:00:00.000Z");
    expect(shouldRunScheduledSync(base, t0)).toBe(true);

    // Invalid lastScheduledSyncAt triggers recovery run
    expect(shouldRunScheduledSync({ ...base, lastScheduledSyncAt: "not-a-date" }, t0)).toBe(true);

    // Throttles frequent */15 * * * * global cron ticks
    const after15m = { ...base, lastScheduledSyncAt: "2026-12-24T00:00:00.000Z" };
    expect(shouldRunScheduledSync(after15m, Date.parse("2026-12-24T00:15:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(after15m, Date.parse("2026-12-24T00:54:59.000Z"))).toBe(false);

    // Fires within 5-minute jitter tolerance (59m 50s elapsed)
    expect(shouldRunScheduledSync(after15m, Date.parse("2026-12-24T00:59:50.000Z"))).toBe(true);
    expect(shouldRunScheduledSync(after15m, Date.parse("2026-12-24T00:55:00.000Z"))).toBe(true);

    // 6h and 24h intervals
    const every6h: FriendCircleSyncScheduleDTO = { ...after15m, intervalHours: 6 };
    expect(shouldRunScheduledSync(every6h, Date.parse("2026-12-24T05:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(every6h, Date.parse("2026-12-24T06:00:00.000Z"))).toBe(true);

    const every24h: FriendCircleSyncScheduleDTO = { ...after15m, intervalHours: 24 };
    expect(shouldRunScheduledSync(every24h, Date.parse("2026-12-24T23:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(every24h, Date.parse("2026-12-25T00:00:00.000Z"))).toBe(true);
  });

  test("daily mode handles UTC and Asia/Shanghai fixed hour without double runs", () => {
    const shanghai: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 3, // 03:00 CST = 19:00 UTC previous day
      timezone: "Asia/Shanghai",
      lastScheduledSyncAt: null,
    };

    // First run waits before target hour (02:00 CST = 18:00 UTC)
    expect(shouldRunScheduledSync(shanghai, Date.parse("2026-12-23T18:00:00.000Z"))).toBe(false);
    // First run fires at target hour (03:00 CST = 19:00 UTC)
    expect(shouldRunScheduledSync(shanghai, Date.parse("2026-12-23T19:00:00.000Z"))).toBe(true);

    const syncedToday: FriendCircleSyncScheduleDTO = {
      ...shanghai,
      lastScheduledSyncAt: "2026-12-23T19:00:00.000Z",
    };
    // Does not repeat on subsequent */15 or hourly ticks
    expect(shouldRunScheduledSync(syncedToday, Date.parse("2026-12-23T19:15:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(syncedToday, Date.parse("2026-12-23T20:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(syncedToday, Date.parse("2026-12-24T18:00:00.000Z"))).toBe(false);
    // Fires next day at 03:00 CST
    expect(shouldRunScheduledSync(syncedToday, Date.parse("2026-12-24T19:00:00.000Z"))).toBe(true);
  });

  test("daily mode compensates cleanly on coarse global crons and avoids starvation", () => {
    const utc3: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "UTC",
      lastScheduledSyncAt: "2026-12-23T06:00:00.000Z",
    };

    // Global cron every 6h: 00:00 -> skip, 06:00 -> compensate, 12:00/18:00 -> skip
    expect(shouldRunScheduledSync(utc3, Date.parse("2026-12-24T00:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(utc3, Date.parse("2026-12-24T06:00:00.000Z"))).toBe(true);
    const afterComp = { ...utc3, lastScheduledSyncAt: "2026-12-24T06:00:00.000Z" };
    expect(shouldRunScheduledSync(afterComp, Date.parse("2026-12-24T12:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(afterComp, Date.parse("2026-12-24T18:00:00.000Z"))).toBe(false);

    // Single daily global cron at 02:00 UTC with dailyHour=3 still runs once per day
    const singleDailyCron = { ...utc3, lastScheduledSyncAt: "2026-12-23T02:00:00.000Z" };
    // At 2026-12-24T02:00Z, mostRecentSlot is 2026-12-23T03:00Z > lastSync (2026-12-23T02:00Z)
    expect(shouldRunScheduledSync(singleDailyCron, Date.parse("2026-12-24T02:00:00.000Z"))).toBe(
      true,
    );
  });

  test("daily mode handles half-hour offset, DST transitions, mode switch, and invalid timezone", () => {
    // Asia/Kolkata (+05:30) with dailyHour=3 (target = 21:30Z previous day)
    const kolkata: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "Asia/Kolkata",
      lastScheduledSyncAt: "2026-12-22T22:00:00.000Z",
    };
    expect(shouldRunScheduledSync(kolkata, Date.parse("2026-12-23T21:00:00.000Z"))).toBe(false); // 02:30 IST
    expect(shouldRunScheduledSync(kolkata, Date.parse("2026-12-23T22:00:00.000Z"))).toBe(true); // 03:30 IST

    // DST spring-forward: America/New_York 2026-03-08 02:00 does not exist -> resolves to 03:00 EDT (07:00Z)
    const springSlot = resolveLocalHourUtcMs(2026, 3, 8, 2, "America/New_York");
    expect(new Date(springSlot).toISOString()).toBe("2026-03-08T07:00:00.000Z");

    // DST fall-back: America/New_York 2026-11-01 01:00 occurs twice -> first occurrence 01:00 EDT (05:00Z)
    const fallSlot = resolveLocalHourUtcMs(2026, 11, 1, 1, "America/New_York");
    expect(new Date(fallSlot).toISOString()).toBe("2026-11-01T05:00:00.000Z");
    const fallSchedule: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 1,
      timezone: "America/New_York",
      lastScheduledSyncAt: "2026-11-01T05:00:00.000Z",
    };
    expect(shouldRunScheduledSync(fallSchedule, Date.parse("2026-11-01T06:00:00.000Z"))).toBe(
      false,
    );

    // Mode switch: interval synced at 09:00 -> switched to daily 10:00 -> still fires at 10:00
    const switched: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 10,
      timezone: "UTC",
      lastScheduledSyncAt: "2026-12-24T09:00:00.000Z",
    };
    expect(shouldRunScheduledSync(switched, Date.parse("2026-12-24T10:00:00.000Z"))).toBe(true);

    // Invalid timezone falls back to UTC
    const badTz: FriendCircleSyncScheduleDTO = {
      mode: "daily",
      intervalHours: 1,
      dailyHour: 5,
      timezone: "Mars/Olympus_Mons",
      lastScheduledSyncAt: null,
    };
    expect(shouldRunScheduledSync(badTz, Date.parse("2026-12-24T04:00:00.000Z"))).toBe(false);
    expect(shouldRunScheduledSync(badTz, Date.parse("2026-12-24T05:00:00.000Z"))).toBe(true);

    expect(extractTimezoneFromI18nJson(JSON.stringify({ timezone: "Invalid/Zone" }))).toBe("UTC");
    expect(extractTimezoneFromI18nJson("{not json")).toBe("UTC");
    expect(
      normalizeSyncScheduleStored({ mode: "weird", intervalHours: 99, dailyHour: 25 }),
    ).toEqual({
      mode: "interval",
      intervalHours: 1,
      dailyHour: 3,
      lastScheduledSyncAt: null,
    });
  });
});

describe("sync-schedule admin API and cron integration", () => {
  test("GET/PATCH/PUT /sync-schedule validate payloads, preserve lastScheduledSyncAt, and require auth", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    setSiteSetting(raw, "i18n.config", { timezone: "Asia/Shanghai" }, 1);

    const app = createAdminTestApp(db);

    const getRes = await app.fetch(new Request("https://site.example/sync-schedule"));
    expect(getRes.status).toBe(200);
    const initial = (await getRes.json()) as { schedule: FriendCircleSyncScheduleDTO };
    expect(initial.schedule).toEqual({
      mode: "interval",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "Asia/Shanghai",
      lastScheduledSyncAt: null,
    });

    // Seed lastScheduledSyncAt directly and verify PATCH preserves it
    setSiteSetting(raw, FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, {
      mode: "interval",
      intervalHours: 1,
      dailyHour: 3,
      lastScheduledSyncAt: "2026-12-24T01:00:00.000Z",
    });

    const patchRes = await app.fetch(
      new Request("https://site.example/sync-schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "daily", dailyHour: 8 }),
      }),
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { schedule: FriendCircleSyncScheduleDTO };
    expect(patched.schedule).toEqual({
      mode: "daily",
      intervalHours: 1,
      dailyHour: 8,
      timezone: "Asia/Shanghai",
      lastScheduledSyncAt: "2026-12-24T01:00:00.000Z",
    });

    const putRes = await app.fetch(
      new Request("https://site.example/sync-schedule", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "interval", intervalHours: 6 }),
      }),
    );
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as { schedule: FriendCircleSyncScheduleDTO };
    expect(updated.schedule.mode).toBe("interval");
    expect(updated.schedule.intervalHours).toBe(6);
    expect(updated.schedule.dailyHour).toBe(8);
    expect(updated.schedule.lastScheduledSyncAt).toBe("2026-12-24T01:00:00.000Z");

    // Stored privately (is_public = 0)
    const row = raw
      .query("SELECT is_public FROM site_settings WHERE key = ?")
      .get(FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY) as { is_public: number } | null;
    expect(row?.is_public).toBe(0);

    // Rejects invalid inputs
    const invalidPayloads = [
      { mode: "cron" },
      { mode: "interval", intervalHours: 3 },
      { mode: "daily", dailyHour: -1 },
      { mode: "daily", dailyHour: 24 },
      { mode: "daily", dailyHour: 1.5 },
    ];
    for (const bad of invalidPayloads) {
      const res = await app.fetch(
        new Request("https://site.example/sync-schedule", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bad),
        }),
      );
      expect(res.status).toBe(400);
    }

    // Rejects unauthenticated requests
    const unauthApp = createAdminTestApp(db, null);
    const unauthRes = await unauthApp.fetch(new Request("https://site.example/sync-schedule"));
    expect([401, 403]).toContain(unauthRes.status);

    raw.close();
  });

  test("cron handler enforces off, interval, and daily schedules end-to-end", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    await createSource(db, {
      name: "Alice",
      siteUrl: "https://alice.example",
      feedUrl: "https://alice.example/feed.xml",
      enabled: true,
    });

    const { cronHandler, enqueueBatchCalls } = registerPluginForCron(db);

    // 1. off mode skips enqueue even with enabled source
    setSiteSetting(raw, FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, {
      mode: "off",
      intervalHours: 1,
      dailyHour: 3,
      lastScheduledSyncAt: null,
    });
    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T00:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(0);

    // 2. interval: 6h enqueues at 00:00, skips 01:00..05:00, enqueues at 06:00
    setSiteSetting(raw, FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, {
      mode: "interval",
      intervalHours: 6,
      dailyHour: 3,
      lastScheduledSyncAt: null,
    });
    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T00:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(1);
    expect((await readSyncSchedule(db)).lastScheduledSyncAt).toBe("2026-12-24T00:00:00.000Z");

    for (let h = 1; h <= 5; h++) {
      await cronHandler({
        db,
        env: {},
        execCtx: undefined,
        controller: {
          scheduledTime: Date.parse(`2026-12-24T${String(h).padStart(2, "0")}:00:00.000Z`),
        },
      });
    }
    expect(enqueueBatchCalls).toHaveLength(1);

    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T06:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(2);

    // 3. daily: 3 in Asia/Shanghai skips 18:00Z (02:00 CST), runs 19:00Z (03:00 CST), skips 20:00Z (04:00 CST)
    setSiteSetting(raw, "i18n.config", { timezone: "Asia/Shanghai" }, 1);
    setSiteSetting(raw, FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, {
      mode: "daily",
      intervalHours: 6,
      dailyHour: 3,
      lastScheduledSyncAt: null,
    });
    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T18:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(2);

    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T19:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(3);

    await cronHandler({
      db,
      env: {},
      execCtx: undefined,
      controller: { scheduledTime: Date.parse("2026-12-24T20:00:00.000Z") },
    });
    expect(enqueueBatchCalls).toHaveLength(3);

    raw.close();
  });

  test("cron degrades gracefully when site_settings is missing or quota blocks lastScheduledSyncAt write", async () => {
    const noSettings = createSqliteD1({ withSiteSettings: false });
    await ensureFriendCircleTables(noSettings.db);
    await createSource(noSettings.db, {
      name: "NoSettings",
      siteUrl: "https://nosettings.example",
      feedUrl: "https://nosettings.example/feed.xml",
      enabled: true,
    });
    const { cronHandler: noSettingsCron, enqueueBatchCalls: noSettingsCalls } =
      registerPluginForCron(noSettings.db);
    await expect(
      noSettingsCron({
        db: noSettings.db,
        env: {},
        execCtx: undefined,
        controller: { scheduledTime: Date.parse("2026-12-24T00:00:00.000Z") },
      }),
    ).resolves.toBeUndefined();
    expect(noSettingsCalls).toHaveLength(1);
    noSettings.raw.close();

    // Quota error when writing lastScheduledSyncAt after enqueue succeeds
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    await createSource(db, {
      name: "QuotaSource",
      siteUrl: "https://quota.example",
      feedUrl: "https://quota.example/feed.xml",
      enabled: true,
    });
    const quotaDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        const isSettingsWrite = /^\s*INSERT\s+INTO\s+site_settings/i.test(sql);
        if (!isSettingsWrite) return inner;
        return {
          bind: () => ({
            run: async () => {
              throw new Error("D1_ERROR: daily row write limit exceeded");
            },
          }),
        };
      },
      batch: db.batch.bind(db),
    } as unknown as RinD1Database;
    const { cronHandler: quotaCron, enqueueBatchCalls: quotaCalls } =
      registerPluginForCron(quotaDb);
    await expect(
      quotaCron({
        db: quotaDb,
        env: {},
        execCtx: undefined,
        controller: { scheduledTime: Date.parse("2026-12-24T00:00:00.000Z") },
      }),
    ).resolves.toBeUndefined();
    expect(quotaCalls).toHaveLength(1);
    raw.close();
  });

  test("saveSyncSchedule skips redundant D1 writes, returns 503 on quota, preserves concurrent updates, and walks cause chain", async () => {
    const { db, raw } = createSqliteD1();
    await ensureFriendCircleTables(db);
    setSiteSetting(raw, FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, {
      mode: "interval",
      intervalHours: 6,
      dailyHour: 3,
      lastScheduledSyncAt: "2026-12-24T00:00:00.000Z",
    });

    let writeCount = 0;
    const countingDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        if (!/^\s*INSERT\s+INTO\s+site_settings/i.test(sql)) return inner;
        return {
          bind(...args: unknown[]) {
            const bound = inner.bind(...args);
            return {
              ...bound,
              run: async () => {
                writeCount += 1;
                return bound.run();
              },
            };
          },
        };
      },
      batch: db.batch.bind(db),
    } as unknown as RinD1Database;

    // 1. No-op save skips write when persisted config matches
    const same = await saveSyncSchedule(countingDb, {
      mode: "interval",
      intervalHours: 6,
      dailyHour: 3,
    });
    expect(same.intervalHours).toBe(6);
    expect(writeCount).toBe(0);

    // Changed save writes once
    const changed = await saveSyncSchedule(countingDb, {
      mode: "daily",
      intervalHours: 6,
      dailyHour: 5,
    });
    expect(changed.mode).toBe("daily");
    expect(writeCount).toBe(1);

    // 2. recordLastScheduledSyncAt re-reads latest config so concurrent edits are preserved
    const staleSnapshot: FriendCircleSyncScheduleDTO = {
      mode: "interval",
      intervalHours: 1,
      dailyHour: 3,
      timezone: "UTC",
      lastScheduledSyncAt: null,
    };
    await recordLastScheduledSyncAt(db, staleSnapshot, "2026-12-24T05:00:00.000Z");
    const afterRecord = await readSyncSchedule(db);
    expect(afterRecord.mode).toBe("daily");
    expect(afterRecord.dailyHour).toBe(5);
    expect(afterRecord.lastScheduledSyncAt).toBe("2026-12-24T05:00:00.000Z");

    // 3. PUT/PATCH return 503 + X-Rin-Degraded: d1-write-quota on D1 write quota error
    const quotaDb = {
      prepare(sql: string) {
        const inner = db.prepare(sql);
        if (!/^\s*INSERT\s+INTO\s+site_settings/i.test(sql)) return inner;
        return {
          bind: () => ({
            run: async () => {
              throw new Error("D1_ERROR: daily row write limit exceeded");
            },
          }),
        };
      },
      batch: db.batch.bind(db),
    } as unknown as RinD1Database;
    const quotaApp = createAdminTestApp(quotaDb);
    for (const method of ["PUT", "PATCH"] as const) {
      const res = await quotaApp.fetch(
        new Request("https://site.example/sync-schedule", {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "off" }),
        }),
      );
      expect(res.status).toBe(503);
      expect(res.headers.get("X-Rin-Degraded")).toBe("d1-write-quota");
    }

    // 4. Nested err.cause for missing site_settings degrades cleanly
    const nestedMissingDb = {
      prepare: () => ({
        bind: () => ({
          all: async () => {
            throw new Error("Wrapper failure", {
              cause: new Error("D1_ERROR: no such table: site_settings"),
            });
          },
        }),
      }),
    } as unknown as RinD1Database;
    const fallback = await readSyncSchedule(nestedMissingDb);
    expect(fallback.mode).toBe("interval");
    expect(fallback.timezone).toBe("UTC");

    raw.close();
  });
});
