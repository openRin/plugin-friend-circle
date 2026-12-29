import type { RinD1Database } from "@openrin/contracts";
import {
  DEFAULT_CHANNEL_ID,
  type FriendCircleItemDTO,
  type PaginatedResult,
  RANDOM_POOL_WINDOW,
} from "../lib/types.ts";
import { sanitizeHttpUrl } from "../lib/url-guard.ts";
import { mapAdminItemRow } from "./repository-moderation.ts";

export { listAdminItems, updateItemStatuses } from "./repository-moderation.ts";
export {
  FEED_TRUNCATED_WARNING,
  persistSourceSyncError,
  persistSourceSyncNotModified,
  persistSourceSyncSuccess,
} from "./repository-sync.ts";

export async function listPublicChannelItems(
  db: RinD1Database,
  channelId: number,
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
  const filterArgs: (string | number)[] = sourceId ? [channelId, sourceId] : [channelId];

  const [countRes, listRes, statsRes] = await db.batch([
    db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.channel_id = ? AND s.enabled = 1 AND i.status = 'approved' ${filterSql}`,
      )
      .bind(...filterArgs),
    db
      .prepare(
        `SELECT
           i.id, i.source_id, s.channel_id, i.guid, i.title, i.link, i.summary, i.author,
           i.status, i.meta_json, i.published_at, i.fetched_at,
           s.name AS source_name, s.site_url AS source_site_url,
           s.avatar_url AS source_avatar_url, s.pinned AS source_pinned
         FROM friend_circle_items i
         INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.channel_id = ? AND s.enabled = 1 AND i.status = 'approved' ${filterSql}
         ORDER BY s.pinned DESC, i.published_at DESC, i.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...filterArgs, pageSize, offset),
    db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM friend_circle_sources WHERE channel_id = ? AND enabled = 1) AS enabled_sources,
           (SELECT COUNT(*) FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.channel_id = ? AND s.enabled = 1 AND i.status = 'approved') AS total_items`,
      )
      .bind(channelId, channelId),
  ]);

  const total = Number((countRes?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const stats = statsRes?.results?.[0] as
    | { enabled_sources?: number; total_items?: number }
    | undefined;
  const items = (
    (listRes?.results ?? []) as unknown as Parameters<typeof mapAdminItemRow>[0][]
  ).map(mapAdminItemRow);
  return {
    items,
    total,
    page,
    pageSize,
    enabledSourceCount: Number(stats?.enabled_sources ?? 0),
    totalAllItems: Number(stats?.total_items ?? 0),
  };
}

export async function listPublicItems(
  db: RinD1Database,
  options: { page: number; pageSize: number; sourceId?: number | null; channelId?: number },
) {
  return listPublicChannelItems(db, options.channelId ?? DEFAULT_CHANNEL_ID, options);
}

export async function countEnabledPublicItems(
  db: RinD1Database,
  channelId?: number,
): Promise<number> {
  const hasChannel = channelId !== undefined && Number.isInteger(channelId) && channelId > 0;
  const sql = hasChannel
    ? `SELECT COUNT(*) AS total FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.channel_id = ? AND s.enabled = 1 AND i.status = 'approved'`
    : `SELECT COUNT(*) AS total FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id WHERE s.enabled = 1 AND i.status = 'approved'`;
  const stmt = hasChannel ? db.prepare(sql).bind(channelId) : db.prepare(sql);
  const row = await stmt.first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function pickRandomItemUrl(
  db: RinD1Database,
  windowSize = RANDOM_POOL_WINDOW,
  channelId?: number,
): Promise<string | null> {
  const hasChannel = channelId !== undefined && Number.isInteger(channelId) && channelId > 0;
  const sql = hasChannel
    ? `SELECT link FROM (
         SELECT i.link FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.channel_id = ? AND s.enabled = 1 AND i.status = 'approved'
         ORDER BY i.published_at DESC, i.id DESC LIMIT ?
       ) ORDER BY RANDOM() LIMIT 1`
    : `SELECT link FROM (
         SELECT i.link FROM friend_circle_items i INNER JOIN friend_circle_sources s ON s.id = i.source_id
         WHERE s.enabled = 1 AND i.status = 'approved'
         ORDER BY i.published_at DESC, i.id DESC LIMIT ?
       ) ORDER BY RANDOM() LIMIT 1`;
  const stmt = hasChannel
    ? db.prepare(sql).bind(channelId, Math.max(1, windowSize))
    : db.prepare(sql).bind(Math.max(1, windowSize));
  const row = await stmt.first<{ link: string }>();
  return row?.link ? sanitizeHttpUrl(row.link) : null;
}
