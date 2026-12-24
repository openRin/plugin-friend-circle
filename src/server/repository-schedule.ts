import type { RinD1Database } from "@openrin/contracts";
import {
  DEFAULT_SYNC_SCHEDULE_CONFIG,
  extractTimezoneFromI18nJson,
  parseStoredSyncScheduleJson,
} from "../lib/sync-schedule.ts";
import {
  FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY,
  type FriendCircleSyncScheduleDTO,
  type UpdateSyncScheduleInput,
} from "../lib/types.ts";
import { isD1ReadOnlyOrQuotaError } from "../migrations.ts";

const I18N_CONFIG_SETTING_KEY = "i18n.config";

function isMissingSiteSettingsError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*site_settings/i.test(msg);
}

export async function readSyncSchedule(db: RinD1Database): Promise<FriendCircleSyncScheduleDTO> {
  let rows: Array<{ key: string; value_json?: string }>;
  try {
    const res = await db
      .prepare("SELECT key, value_json FROM site_settings WHERE key IN (?, ?)")
      .bind(FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, I18N_CONFIG_SETTING_KEY)
      .all<{ key: string; value_json?: string }>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingSiteSettingsError(err)) {
      return {
        ...DEFAULT_SYNC_SCHEDULE_CONFIG,
        timezone: "UTC",
        lastScheduledSyncAt: null,
      };
    }
    throw err;
  }

  let scheduleJson: string | undefined;
  let i18nJson: string | undefined;
  for (const row of rows) {
    if (row.key === FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY) scheduleJson = row.value_json;
    else if (row.key === I18N_CONFIG_SETTING_KEY) i18nJson = row.value_json;
  }

  const stored = parseStoredSyncScheduleJson(scheduleJson);
  const timezone = extractTimezoneFromI18nJson(i18nJson);
  return {
    ...stored,
    timezone,
  };
}

export async function saveSyncSchedule(
  db: RinD1Database,
  input: UpdateSyncScheduleInput,
  nowIso = new Date().toISOString(),
): Promise<FriendCircleSyncScheduleDTO> {
  const current = await readSyncSchedule(db);
  const next = {
    mode: input.mode,
    intervalHours: input.intervalHours ?? current.intervalHours,
    dailyHour: input.dailyHour ?? current.dailyHour,
    lastScheduledSyncAt: current.lastScheduledSyncAt,
  };

  await db
    .prepare(
      `INSERT INTO site_settings (key, value_json, is_public, updated_at)
       VALUES (?, ?, 0, ?)
       ON CONFLICT (key) DO UPDATE SET
         value_json = excluded.value_json,
         is_public = 0,
         updated_at = excluded.updated_at`,
    )
    .bind(FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, JSON.stringify(next), nowIso)
    .run();

  return {
    ...next,
    timezone: current.timezone,
  };
}

export async function recordLastScheduledSyncAt(
  db: RinD1Database,
  current: FriendCircleSyncScheduleDTO,
  syncedAtIso: string,
): Promise<void> {
  const payload = {
    mode: current.mode,
    intervalHours: current.intervalHours,
    dailyHour: current.dailyHour,
    lastScheduledSyncAt: syncedAtIso,
  };
  try {
    await db
      .prepare(
        `INSERT INTO site_settings (key, value_json, is_public, updated_at)
         VALUES (?, ?, 0, ?)
         ON CONFLICT (key) DO UPDATE SET
           value_json = excluded.value_json,
           is_public = 0,
           updated_at = excluded.updated_at`,
      )
      .bind(FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY, JSON.stringify(payload), syncedAtIso)
      .run();
  } catch (err) {
    if (isMissingSiteSettingsError(err)) return;
    if (isD1ReadOnlyOrQuotaError(err)) {
      console.warn(
        "[friend-circle] Skipping lastScheduledSyncAt update due to D1 write quota / read-only:",
        err,
      );
      return;
    }
    throw err;
  }
}
