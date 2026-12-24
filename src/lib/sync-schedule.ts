import {
  FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS,
  type FriendCircleSyncIntervalHours,
  type FriendCircleSyncMode,
  type FriendCircleSyncScheduleConfig,
  type FriendCircleSyncScheduleDTO,
} from "./types.ts";

export const DEFAULT_SYNC_SCHEDULE_CONFIG: FriendCircleSyncScheduleConfig = {
  mode: "interval",
  intervalHours: 1,
  dailyHour: 3,
};

export const INTERVAL_JITTER_TOLERANCE_MS = 5 * 60 * 1000;
const HOUR_MS = 3_600_000;
const MAX_FORMATTER_CACHE = 16;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateTimeFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  if (formatterCache.size >= MAX_FORMATTER_CACHE) {
    const oldestKey = formatterCache.keys().next().value;
    if (oldestKey !== undefined) formatterCache.delete(oldestKey);
  }
  formatterCache.set(timeZone, formatter);
  return formatter;
}

export function isValidTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  try {
    getDateTimeFormatter(trimmed);
    return true;
  } catch {
    return false;
  }
}

function isSyncMode(raw: unknown): raw is FriendCircleSyncMode {
  return raw === "off" || raw === "interval" || raw === "daily";
}

function isIntervalHours(raw: unknown): raw is FriendCircleSyncIntervalHours {
  return (
    typeof raw === "number" &&
    (FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS as readonly number[]).includes(raw)
  );
}

function normalizeIsoOrNull(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? trimmed : null;
}

export function normalizeSyncScheduleStored(
  raw: unknown,
): FriendCircleSyncScheduleConfig & { lastScheduledSyncAt: string | null } {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SYNC_SCHEDULE_CONFIG, lastScheduledSyncAt: null };
  }
  const obj = raw as Record<string, unknown>;
  const mode: FriendCircleSyncMode = isSyncMode(obj.mode)
    ? obj.mode
    : DEFAULT_SYNC_SCHEDULE_CONFIG.mode;
  const intervalHours: FriendCircleSyncIntervalHours = isIntervalHours(obj.intervalHours)
    ? obj.intervalHours
    : DEFAULT_SYNC_SCHEDULE_CONFIG.intervalHours;
  const rawHour = obj.dailyHour;
  const dailyHour =
    typeof rawHour === "number" && Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23
      ? rawHour
      : DEFAULT_SYNC_SCHEDULE_CONFIG.dailyHour;
  return {
    mode,
    intervalHours,
    dailyHour,
    lastScheduledSyncAt: normalizeIsoOrNull(obj.lastScheduledSyncAt),
  };
}

export function parseStoredSyncScheduleJson(
  rawJson: string | undefined,
): FriendCircleSyncScheduleConfig & { lastScheduledSyncAt: string | null } {
  if (!rawJson) return { ...DEFAULT_SYNC_SCHEDULE_CONFIG, lastScheduledSyncAt: null };
  try {
    return normalizeSyncScheduleStored(JSON.parse(rawJson));
  } catch {
    return { ...DEFAULT_SYNC_SCHEDULE_CONFIG, lastScheduledSyncAt: null };
  }
}

export function extractTimezoneFromI18nJson(rawJson: string | undefined): string {
  if (!rawJson) return "UTC";
  try {
    const parsed = JSON.parse(rawJson) as { timezone?: unknown } | null;
    if (parsed && typeof parsed.timezone === "string" && isValidTimeZone(parsed.timezone)) {
      return parsed.timezone.trim();
    }
  } catch {
    // Ignore malformed i18n.config and fall back to UTC.
  }
  return "UTC";
}

export interface LocalDateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

export function getLocalDateParts(epochMs: number, timeZone: string): LocalDateParts {
  const parts = getDateTimeFormatter(timeZone).formatToParts(new Date(epochMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let second = 0;
  for (const part of parts) {
    if (part.type === "year") year = Number(part.value);
    else if (part.type === "month") month = Number(part.value);
    else if (part.type === "day") day = Number(part.value);
    else if (part.type === "hour") hour = Number(part.value) % 24;
    else if (part.type === "minute") minute = Number(part.value);
    else if (part.type === "second") second = Number(part.value);
  }
  return { year, month, day, hour, minute, second };
}

function getTzOffsetMs(epochMs: number, timeZone: string): number {
  const p = getLocalDateParts(epochMs, timeZone);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  const truncatedEpochMs = Math.floor(epochMs / 1000) * 1000;
  return asUtcMs - truncatedEpochMs;
}

function compareLocalYmdHm(a: LocalDateParts, year: number, month: number, day: number, h: number) {
  if (a.year !== year) return a.year - year;
  if (a.month !== month) return a.month - month;
  if (a.day !== day) return a.day - day;
  if (a.hour !== h) return a.hour - h;
  return a.minute;
}

export function resolveLocalHourUtcMs(
  year: number,
  month: number,
  day: number,
  targetHour: number,
  timeZone: string,
): number {
  const utcTarget = Date.UTC(year, month - 1, day, targetHour, 0, 0);
  const offset1 = getTzOffsetMs(utcTarget, timeZone);
  const candidate1 = utcTarget - offset1;
  const offset2 = getTzOffsetMs(candidate1, timeZone);
  const candidate2 = utcTarget - offset2;

  if (candidate1 === candidate2) return candidate1;

  const earlier = Math.min(candidate1, candidate2);
  const later = Math.max(candidate1, candidate2);
  const pEarlier = getLocalDateParts(earlier, timeZone);
  const cmpEarlier = compareLocalYmdHm(pEarlier, year, month, day, targetHour);
  if (cmpEarlier === 0) return earlier;

  const pLater = getLocalDateParts(later, timeZone);
  const cmpLater = compareLocalYmdHm(pLater, year, month, day, targetHour);
  if (cmpLater === 0) return later;

  // DST spring-forward gap: targetHour does not exist on this day.
  // Pick the first valid instant after the gap.
  return cmpEarlier > 0 ? earlier : later;
}

export function shouldRunScheduledSync(
  schedule: FriendCircleSyncScheduleDTO,
  nowMs: number,
): boolean {
  if (schedule.mode === "off") return false;

  const lastSyncMs = schedule.lastScheduledSyncAt ? Date.parse(schedule.lastScheduledSyncAt) : NaN;
  const hasValidLastSync = Number.isFinite(lastSyncMs);

  if (schedule.mode === "interval") {
    if (!hasValidLastSync) return true;
    const minGapMs = schedule.intervalHours * HOUR_MS - INTERVAL_JITTER_TOLERANCE_MS;
    return nowMs - lastSyncMs >= minGapMs;
  }

  const tz = isValidTimeZone(schedule.timezone) ? schedule.timezone.trim() : "UTC";
  const nowLocal = getLocalDateParts(nowMs, tz);

  if (!hasValidLastSync) {
    return nowLocal.hour >= schedule.dailyHour;
  }

  let slotYear = nowLocal.year;
  let slotMonth = nowLocal.month;
  let slotDay = nowLocal.day;
  if (nowLocal.hour < schedule.dailyHour) {
    const prev = new Date(Date.UTC(nowLocal.year, nowLocal.month - 1, nowLocal.day - 1));
    slotYear = prev.getUTCFullYear();
    slotMonth = prev.getUTCMonth() + 1;
    slotDay = prev.getUTCDate();
  }

  const mostRecentSlotMs = resolveLocalHourUtcMs(
    slotYear,
    slotMonth,
    slotDay,
    schedule.dailyHour,
    tz,
  );
  return lastSyncMs < mostRecentSlotMs;
}
