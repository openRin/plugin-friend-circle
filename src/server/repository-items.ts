import type { RinD1Database } from "@openrin/contracts";
import {
  type FriendCircleItemDTO,
  MAX_ITEMS_PER_SOURCE,
  type PaginatedResult,
  type ParsedFeedItem,
  RANDOM_POOL_WINDOW,
} from "../lib/types.ts";
import { sanitizeHttpUrl } from "../lib/url-guard.ts";

interface ItemRow {
  id: number;
  source_id: number;
  source_name: string;
  source_site_url: string;
  source_avatar_url: string;
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  published_at: string;
  fetched_at: string;
}

function mapItemRow(row: ItemRow): FriendCircleItemDTO {
  return {
    id: Number(row.id),
    sourceId: Number(row.source_id),
    sourceName: row.source_name,
    sourceSiteUrl: row.source_site_url,
    sourceAvatarUrl: row.source_avatar_url ?? "",
    guid: row.guid,
    title: row.title,
    link: row.link,
    summary: row.summary ?? "",
    author: row.author ?? "",
    publishedAt: row.published_at,
    fetchedAt: row.fetched_at,
  };
}

export async function persistSourceSyncSuccess(
  db: RinD1Database,
  sourceId: number,
  items: readonly ParsedFeedItem[],
  nowIso = new Date().toISOString(),
  maxItemsPerSource = MAX_ITEMS_PER_SOURCE,
): Promise<number> {
  const stmts = items.map((item) =>
    db
      .prepare(
        `INSERT INTO friend_circle_items (
          source_id, guid, title, link, summary, author, published_at, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (source_id, guid) DO UPDATE SET
          title = excluded.title,
          link = excluded.link,
          summary = excluded.summary,
          author = excluded.author,
          published_at = excluded.published_at,
          fetched_at = excluded.fetched_at`,
      )
      .bind(
        sourceId,
        item.guid,
        item.title,
        item.link,
        item.summary,
        item.author,
        item.publishedAt,
        nowIso,
      ),
  );

  stmts.push(
    db
      .prepare(
        `DELETE FROM friend_circle_items
         WHERE source_id = ?
           AND id NOT IN (
             SELECT id FROM friend_circle_items
             WHERE source_id = ?
             ORDER BY published_at DESC, id DESC
             LIMIT ?
           )`,
      )
      .bind(sourceId, sourceId, maxItemsPerSource),
  );

  stmts.push(
    db
      .prepare(
        `UPDATE friend_circle_sources
         SET last_status = 'ok',
             last_error = '',
             last_fetched_at = ?,
             item_count = (SELECT COUNT(*) FROM friend_circle_items WHERE source_id = ?),
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(nowIso, sourceId, nowIso, sourceId),
  );

  await db.batch(stmts);
  const updated = await db
    .prepare("SELECT item_count FROM friend_circle_sources WHERE id = ? LIMIT 1")
    .bind(sourceId)
    .first<{ item_count: number }>();
  return Number(updated?.item_count ?? 0);
}

export async function persistSourceSyncError(
  db: RinD1Database,
  sourceId: number,
  errorMessage: string,
  nowIso = new Date().toISOString(),
): Promise<void> {
  const safeError = errorMessage.trim().slice(0, 400) || "Unknown fetch error";
  await db
    .prepare(
      `UPDATE friend_circle_sources
       SET last_status = 'error',
           last_error = ?,
           last_fetched_at = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(safeError, nowIso, nowIso, sourceId)
    .run();
}

export async function listPublicItems(
  db: RinD1Database,
  options: { page: number; pageSize: number; sourceId?: number | null },
): Promise<
  PaginatedResult<FriendCircleItemDTO> & { enabledSourceCount: number; totalAllItems: number }
> {
  const page = Math.max(1, Math.floor(options.page));
  const pageSize = Math.min(50, Math.max(1, Math.floor(options.pageSize)));
  const offset = (page - 1) * pageSize;
  const sourceId =
    options.sourceId && Number.isInteger(options.sourceId) && options.sourceId > 0
      ? options.sourceId
      : null;

  const filterSql = sourceId ? "AND i.source_id = ?" : "";
  const filterArgs: (string | number)[] = sourceId ? [sourceId] : [];

  const [countRes, listRes, statsRes] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.enabled = 1 ${filterSql}`,
      )
      .bind(...filterArgs),
    db
      .prepare(
        `SELECT
           i.id, i.source_id, i.guid, i.title, i.link, i.summary, i.author, i.published_at, i.fetched_at,
           s.name AS source_name, s.site_url AS source_site_url, s.avatar_url AS source_avatar_url
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.enabled = 1 ${filterSql}
         ORDER BY i.published_at DESC, i.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...filterArgs, pageSize, offset),
    db.prepare(
      `SELECT
         (SELECT COUNT(*) FROM friend_circle_sources WHERE enabled = 1) AS enabled_sources,
         (SELECT COUNT(*) FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.enabled = 1) AS total_items`,
    ),
  ]);

  const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const stats = statsRes?.results?.[0] as
    | { enabled_sources?: number; total_items?: number }
    | undefined;
  const items = ((listRes?.results ?? []) as unknown as ItemRow[]).map(mapItemRow);

  return {
    items,
    total,
    page,
    pageSize,
    enabledSourceCount: Number(stats?.enabled_sources ?? 0),
    totalAllItems: Number(stats?.total_items ?? 0),
  };
}

export async function countEnabledPublicItems(db: RinD1Database): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM friend_circle_items i
       INNER JOIN friend_circle_sources s ON s.id = i.source_id
       WHERE s.enabled = 1`,
    )
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function pickRandomItemUrl(
  db: RinD1Database,
  windowSize = RANDOM_POOL_WINDOW,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT link FROM (
         SELECT i.link
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.enabled = 1
         ORDER BY i.published_at DESC, i.id DESC
         LIMIT ?
       )
       ORDER BY RANDOM()
       LIMIT 1`,
    )
    .bind(Math.max(1, windowSize))
    .first<{ link: string }>();
  if (!row?.link) return null;
  return sanitizeHttpUrl(row.link);
}
