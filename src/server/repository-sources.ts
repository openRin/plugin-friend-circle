import type { RinD1Database } from "@openrin/contracts";
import type {
  FriendCircleSourceDTO,
  FriendCircleSourceStatus,
  PaginatedResult,
} from "../lib/types.ts";

interface SourceRow {
  id: number;
  name: string;
  site_url: string;
  feed_url: string;
  avatar_url: string;
  enabled: number;
  last_status: string;
  last_error: string;
  last_fetched_at: string | null;
  item_count: number;
  created_at: string;
  updated_at: string;
}

function normalizeStatus(raw: string): FriendCircleSourceStatus {
  if (raw === "ok" || raw === "error") return raw;
  return "pending";
}

function mapSourceRow(row: SourceRow): FriendCircleSourceDTO {
  return {
    id: Number(row.id),
    name: row.name,
    siteUrl: row.site_url,
    feedUrl: row.feed_url,
    avatarUrl: row.avatar_url ?? "",
    enabled: Number(row.enabled) === 1,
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
  options: { page: number; pageSize: number; query?: string },
): Promise<PaginatedResult<FriendCircleSourceDTO>> {
  const page = Math.max(1, Math.floor(options.page));
  const pageSize = Math.min(100, Math.max(1, Math.floor(options.pageSize)));
  const offset = (page - 1) * pageSize;
  const q = (options.query ?? "").trim();
  const where = q ? "WHERE name LIKE ? OR site_url LIKE ? OR feed_url LIKE ?" : "";
  const pattern = `%${q}%`;
  const bindArgs: (string | number)[] = q ? [pattern, pattern, pattern] : [];

  const countStmt = db
    .prepare(`SELECT COUNT(*) AS total FROM friend_circle_sources ${where}`)
    .bind(...bindArgs);
  const listStmt = db
    .prepare(`SELECT * FROM friend_circle_sources ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .bind(...bindArgs, pageSize, offset);

  const [countRes, listRes] = await db.batch([countStmt, listStmt]);
  const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const items = ((listRes?.results ?? []) as unknown as SourceRow[]).map(mapSourceRow);
  return { items, total, page, pageSize };
}

export async function listEnabledSourcesForFilter(
  db: RinD1Database,
): Promise<Array<{ id: number; name: string; avatarUrl: string; itemCount: number }>> {
  const res = await db
    .prepare(
      "SELECT id, name, avatar_url, item_count FROM friend_circle_sources WHERE enabled = 1 ORDER BY name ASC, id ASC LIMIT 200",
    )
    .all<{ id: number; name: string; avatar_url: string; item_count: number }>();
  return (res.results ?? []).map((r) => ({
    id: Number(r.id),
    name: r.name,
    avatarUrl: r.avatar_url ?? "",
    itemCount: Number(r.item_count ?? 0),
  }));
}

export async function listEnabledSourceIds(db: RinD1Database, limit: number): Promise<number[]> {
  const res = await db
    .prepare(
      "SELECT id FROM friend_circle_sources WHERE enabled = 1 ORDER BY COALESCE(last_fetched_at, '') ASC, id ASC LIMIT ?",
    )
    .bind(Math.max(1, limit))
    .all<{ id: number }>();
  return (res.results ?? []).map((r) => Number(r.id)).filter((id) => Number.isInteger(id) && id > 0);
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

export async function createSource(
  db: RinD1Database,
  input: {
    name: string;
    siteUrl: string;
    feedUrl: string;
    avatarUrl?: string;
    enabled?: boolean;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleSourceDTO> {
  const enabled = input.enabled === false ? 0 : 1;
  const row = await db
    .prepare(
      `INSERT INTO friend_circle_sources (
        name, site_url, feed_url, avatar_url, enabled,
        last_status, last_error, last_fetched_at, item_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'pending', '', NULL, 0, ?, ?)
      RETURNING *`,
    )
    .bind(
      input.name.trim(),
      input.siteUrl.trim(),
      input.feedUrl.trim(),
      (input.avatarUrl ?? "").trim(),
      enabled,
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
    name?: string;
    siteUrl?: string;
    feedUrl?: string;
    avatarUrl?: string;
    enabled?: boolean;
  },
  nowIso = new Date().toISOString(),
): Promise<FriendCircleSourceDTO | null> {
  const existing = await getSourceById(db, id);
  if (!existing) return null;

  const row = await db
    .prepare(
      `UPDATE friend_circle_sources
       SET name = ?, site_url = ?, feed_url = ?, avatar_url = ?, enabled = ?, updated_at = ?
       WHERE id = ?
       RETURNING *`,
    )
    .bind(
      input.name !== undefined ? input.name.trim() : existing.name,
      input.siteUrl !== undefined ? input.siteUrl.trim() : existing.siteUrl,
      input.feedUrl !== undefined ? input.feedUrl.trim() : existing.feedUrl,
      input.avatarUrl !== undefined ? input.avatarUrl.trim() : existing.avatarUrl,
      input.enabled !== undefined ? (input.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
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
