import type { RinD1Database } from "@openrin/contracts";
import {
  DEFAULT_CHANNEL_ID,
  type FriendCircleModerationMode,
  type FriendCircleSourceDTO,
  type FriendCircleSourceStatus,
  type PaginatedResult,
} from "../lib/types.ts";

interface SourceRow {
  id: number;
  channel_id: number;
  name: string;
  site_url: string;
  feed_url: string;
  avatar_url: string;
  enabled: number;
  moderation_mode: string;
  pinned: number;
  last_status: string;
  last_error: string;
  last_fetched_at: string | null;
  etag?: string | null;
  last_modified?: string | null;
  item_count: number;
  created_at: string;
  updated_at: string;
}

export interface SourceSyncTarget {
  source: FriendCircleSourceDTO;
  etag: string;
  lastModified: string;
}

function normalizeStatus(raw: string): FriendCircleSourceStatus {
  if (raw === "ok" || raw === "error") return raw;
  return "pending";
}

function normalizeModerationMode(raw: string | undefined): FriendCircleModerationMode {
  return raw === "review" ? "review" : "auto";
}

function mapSourceRow(row: SourceRow): FriendCircleSourceDTO {
  return {
    id: Number(row.id),
    channelId: Number(row.channel_id ?? DEFAULT_CHANNEL_ID),
    name: row.name,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    avatarUrl: row.avatar_url ?? "",
    enabled: Number(row.enabled) === 1,
    moderationMode: normalizeModerationMode(row.moderation_mode),
    pinned: Number(row.pinned ?? 0) === 1,
    lastStatus: normalizeStatus(row.last_status),
    lastError: row.last_error ?? "",
    lastFetchedAt: row.last_fetched_at ?? null,
    itemCount: Number(row.item_count ?? 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listSources(
  db: RinD1Database,
  options: { page: number; pageSize: number; query?: string; channelId?: number | null },
): Promise<PaginatedResult<FriendCircleSourceDTO>> {
  const page = Math.max(1, Math.floor(options.page));
  const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize)));
  const offset = (page - 1) * pageSize;
  const q = (options.query ?? "").trim();
  const channelId =
    options.channelId && Number.isInteger(options.channelId) && options.channelId > 0
      ? options.channelId
      : null;

  const clauses: string[] = [];
  const bindArgs: (string | number)[] = [];
  if (channelId) {
    clauses.push("channel_id = ?");
    bindArgs.push(channelId);
  }
  if (q) {
    const pattern = `%${q}%`;
    clauses.push("(name LIKE ? OR site_url LIKE ? OR feed_url LIKE ?)");
    bindArgs.push(pattern, pattern, pattern);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const countStmt = db
    .prepare(`SELECT COUNT(*) AS total FROM friend_circle_sources ${where}`)
    .bind(...bindArgs);
  const listStmt = db
    .prepare(
      `SELECT * FROM friend_circle_sources ${where} ORDER BY pinned DESC, id DESC LIMIT ? OFFSET ?`,
    )
    .bind(...bindArgs, pageSize, offset);

  const [countRes, listRes] = await db.batch([countStmt, listStmt]);
  const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const items = ((listRes?.results ?? []) as unknown as SourceRow[]).map(mapSourceRow);
  return { items, total, page, pageSize };
}

export async function listEnabledSourcesForFilter(
  db: RinD1Database,
  channelId?: number | null,
): Promise<
  Array<{ id: number; name: string; avatarUrl: string; itemCount: number; pinned: boolean }>
> {
  const hasChannel =
    channelId !== undefined && channelId !== null && Number.isInteger(channelId) && channelId > 0;
  const sql = hasChannel
    ? "SELECT id, name, avatar_url, item_count, pinned FROM friend_circle_sources WHERE enabled = 1 AND channel_id = ? ORDER BY pinned DESC, name ASC, id ASC LIMIT 200"
    : "SELECT id, name, avatar_url, item_count, pinned FROM friend_circle_sources WHERE enabled = 1 ORDER BY pinned DESC, name ASC, id ASC LIMIT 200";
  const stmt = hasChannel ? db.prepare(sql).bind(channelId) : db.prepare(sql);
  const res = await stmt.all<{
    id: number;
    name: string;
    avatar_url: string;
    item_count: number;
    pinned: number;
  }>();
  return (res.results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    avatarUrl: r.avatar_url ?? "",
    itemCount: Number(r.item_count ?? 0),
    pinned: Number(r.pinned ?? 0) === 1,
  }));
}

export async function listEnabledSourceIds(db: RinD1Database, limit: number): Promise<number[]> {
  const res = await db
    .prepare(
      "SELECT id FROM friend_circle_sources WHERE enabled = 1 ORDER BY COALESCE(last_fetched_at, '') ASC, id ASC LIMIT ?",
    )
    .bind(Math.max(1, limit))
    .all<{ id: number }>();
  return (res.results ?? [])
    .map((r) => Number(r.id))
    .filter((id) => Number.isInteger(id) && id > 0);
}

export async function getSourceById(
  db: RinD1Database,
  id: number,
): Promise<FriendCircleSourceDTO | null> {
  const row = await db
    .prepare("SELECT * FROM friend_circle_sources WHERE id = ? LIMIT 1")
    .bind(id)
    .first<SourceRow>();
  return row ? mapSourceRow(row) : null;
}

export async function getSourceSyncTarget(
  db: RinD1Database,
  id: number,
): Promise<SourceSyncTarget | null> {
  const row = await db
    .prepare("SELECT * FROM friend_circle_sources WHERE id = ? LIMIT 1")
    .bind(id)
    .first<SourceRow>();
  if (!row) return null;
  return {
    source: mapSourceRow(row),
    etag: row.etag ?? "",
    lastModified: row.last_modified ?? "",
  };
}

export async function createSource(
  db: RinD1Database,
  input: {
    channelId?: number;
    name: string;
    siteUrl: string;
    feedUrl: string;
    avatarUrl?: string;
    enabled?: boolean;
    moderationMode?: FriendCircleModerationMode;
    pinned?: boolean;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleSourceDTO> {
  const channelId =
    input.channelId && Number.isInteger(input.channelId) && input.channelId > 0
      ? input.channelId
      : DEFAULT_CHANNEL_ID;
  const enabled = input.enabled === false ? 0 : 1;
  const moderationMode = input.moderationMode === "review" ? "review" : "auto";
  const pinned = input.pinned ? 1 : 0;

  const row = await db
    .prepare(
      `INSERT INTO friend_circle_sources (
        channel_id, name, site_url, feed_url, avatar_url, enabled, moderation_mode, pinned,
        last_status, last_error, last_fetched_at, item_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', NULL, 0, ?, ?)
      RETURNING *`,
    )
    .bind(
      channelId,
      input.name.trim(),
      input.siteUrl.trim(),
      input.feedUrl.trim(),
      (input.avatarUrl ?? "").trim(),
      enabled,
      moderationMode,
      pinned,
      nowIso,
      nowIso,
    )
    .first<SourceRow>();
  if (!row) {
    throw new Error("Failed to insert friend circle source");
  }
  return mapSourceRow(row);
}

export async function updateSource(
  db: RinD1Database,
  id: number,
  input: {
    channelId?: number;
    name?: string;
    siteUrl?: string;
    feedUrl?: string;
    avatarUrl?: string;
    enabled?: boolean;
    moderationMode?: FriendCircleModerationMode;
    pinned?: boolean;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleSourceDTO | null> {
  const existing = await getSourceById(db, id);
  if (!existing) return null;

  const row = await db
    .prepare(
      `UPDATE friend_circle_sources
       SET channel_id = ?, name = ?, site_url = ?, feed_url = ?, avatar_url = ?,
           enabled = ?, moderation_mode = ?, pinned = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
    )
    .bind(
      input.channelId !== undefined ? input.channelId : existing.channelId,
      input.name !== undefined ? input.name.trim() : existing.name,
      input.siteUrl !== undefined ? input.siteUrl.trim() : existing.siteUrl,
      input.feedUrl !== undefined ? input.feedUrl.trim() : existing.feedUrl,
      input.avatarUrl !== undefined ? input.avatarUrl.trim() : existing.avatarUrl,
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
      input.moderationMode !== undefined ? input.moderationMode : existing.moderationMode,
      input.pinned !== undefined ? (input.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
      nowIso,
      id,
    )
    .first<SourceRow>();
  return row ? mapSourceRow(row) : null;
}

export async function deleteSource(db: RinD1Database, id: number): Promise<boolean> {
  const existing = await getSourceById(db, id);
  if (!existing) return false;
  await db.batch([
    db.prepare("DELETE FROM friend_circle_items WHERE source_id = ?").bind(id),
    db.prepare("DELETE FROM friend_circle_sources WHERE id = ?").bind(id),
  ]);
  return true;
}
