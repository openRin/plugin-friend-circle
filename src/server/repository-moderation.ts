import type { RinD1Database } from "@openrin/contracts";
import type {
  FriendCircleItemDTO,
  FriendCircleItemStatus,
  OpenRinProductMeta,
  PaginatedResult,
} from "../lib/types.ts";

interface AdminItemRow {
  id: number;
  source_id: number;
  channel_id?: number;
  source_name: string;
  source_site_url: string;
  source_avatar_url: string;
  source_pinned?: number;
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  status?: string;
  meta_json?: string;
  published_at: string;
  fetched_at: string;
}

function normalizeItemStatus(raw: string | undefined): FriendCircleItemStatus {
  if (raw === "pending" || raw === "blocked") return raw;
  return "approved";
}

function parseMetaJson(raw: string | undefined): OpenRinProductMeta | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as OpenRinProductMeta) : null;
  } catch {
    return null;
  }
}

export function mapAdminItemRow(row: AdminItemRow): FriendCircleItemDTO {
  return {
    id: Number(row.id),
    sourceId: Number(row.source_id),
    channelId: row.channel_id !== undefined ? Number(row.channel_id) : undefined,
    sourceName: row.source_name,
    sourceSiteUrl: row.source_site_url,
    sourceAvatarUrl: row.source_avatar_url ?? "",
    sourcePinned: Number(row.source_pinned ?? 0) === 1,
    guid: row.guid,
    title: row.title,
    link: row.link,
    summary: row.summary ?? "",
    author: row.author ?? "",
    status: normalizeItemStatus(row.status),
    meta: parseMetaJson(row.meta_json),
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
  };
}

export async function listAdminItems(
  db: RinD1Database,
  options: {
    channelId?: number | null;
    sourceId?: number | null;
    status?: FriendCircleItemStatus | null;
    query?: string;
    page: number;
    pageSize: number;
  },
): Promise<PaginatedResult<FriendCircleItemDTO>> {
  const page = Math.max(1, Math.floor(options.page));
  const pageSize = Math.min(50, Math.max(1, Math.floor(options.pageSize)));
  const offset = (page - 1) * pageSize;
  const clauses: string[] = [];
  const args: (string | number)[] = [];

  if (options.channelId && Number.isInteger(options.channelId) && options.channelId > 0) {
    clauses.push("s.channel_id = ?");
    args.push(options.channelId);
  }
  if (options.sourceId && Number.isInteger(options.sourceId) && options.sourceId > 0) {
    clauses.push("i.source_id = ?");
    args.push(options.sourceId);
  }
  if (options.status) {
    clauses.push("i.status = ?");
    args.push(options.status);
  }
  const q = (options.query ?? "").trim();
  if (q) {
    const pattern = `%${q}%`;
    clauses.push("(i.title LIKE ? OR i.summary LIKE ? OR i.link LIKE ? OR s.name LIKE ?)");
    args.push(pattern, pattern, pattern, pattern);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const [countRes, listRes] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id ${where}`,
      )
      .bind(...args),
    db
      .prepare(
        `SELECT
           i.id, i.source_id, s.channel_id, i.guid, i.title, i.link, i.summary, i.author,
           i.status, i.meta_json, i.published_at, i.fetched_at,
           s.name AS source_name, s.site_url AS source_site_url,
           s.avatar_url AS source_avatar_url, s.pinned AS source_pinned
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         ${where}
         ORDER BY i.published_at DESC, i.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...args, pageSize, offset),
  ]);

  const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const items = ((listRes?.results ?? []) as unknown as AdminItemRow[]).map(mapAdminItemRow);
  return { items, total, page, pageSize };
}

export async function updateItemStatuses(
  db: RinD1Database,
  ids: readonly number[],
  status: FriendCircleItemStatus,
  nowIso = new Date().toISOString(),
): Promise<{ updated: number; affectedSourceIds: number[] }> {
  const uniqueIds = [...new Set(ids.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return { updated: 0, affectedSourceIds: [] };
  const placeholders = uniqueIds.map(() => "?").join(",");

  const srcRes = await db
    .prepare(`SELECT DISTINCT source_id FROM friend_circle_items WHERE id IN (${placeholders})`)
    .bind(...uniqueIds)
    .all<{ source_id: number }>();
  const affectedSourceIds = (srcRes.results ?? [])
    .map((r) => Number(r.source_id))
    .filter((id) => Number.isInteger(id) && id > 0);
  if (affectedSourceIds.length === 0) return { updated: 0, affectedSourceIds: [] };

  const stmts = [
    db
      .prepare(`UPDATE friend_circle_items SET status = ? WHERE id IN (${placeholders})`)
      .bind(status, ...uniqueIds),
    ...affectedSourceIds.map((srcId) =>
      db
        .prepare(
          `UPDATE friend_circle_sources
           SET item_count = (SELECT COUNT(*) FROM friend_circle_items WHERE source_id = ? AND status = 'approved'),
               updated_at = ?
           WHERE id = ?`,
        )
        .bind(srcId, nowIso, srcId),
    ),
  ];
  await db.batch(stmts);
  return { updated: uniqueIds.length, affectedSourceIds };
}
