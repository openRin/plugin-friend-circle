import type { RinD1Database } from "@openrin/contracts";
import {
  type FriendCircleItemStatus,
  type FriendCircleModerationMode,
  MAX_BLOCKED_TOMBSTONES_PER_SOURCE,
  MAX_ITEMS_PER_SOURCE,
  type ParsedFeedItem,
} from "../lib/types.ts";
import {
  FEED_TRUNCATED_WARNING,
  loadSyncMetaBatch,
  persistSourceSyncNotModified,
  type SourceSyncMeta,
  sanitizeValidatorHeader,
} from "./repository-sync-meta.ts";

export { FEED_TRUNCATED_WARNING, persistSourceSyncNotModified, type SourceSyncMeta };

const GUID_LOOKUP_CHUNK_SIZE = 90;

interface ExistingItemRow {
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  published_at: string;
  meta_json: string;
}

async function loadExistingItems(
  db: RinD1Database,
  sourceId: number,
  guids: readonly string[],
): Promise<Map<string, ExistingItemRow>> {
  const map = new Map<string, ExistingItemRow>();
  for (let i = 0; i < guids.length; i += GUID_LOOKUP_CHUNK_SIZE) {
    const chunk = guids.slice(i, i + GUID_LOOKUP_CHUNK_SIZE);
    const placeholders = chunk.map(() => "?").join(",");
    const res = await db
      .prepare(
        `SELECT guid, title, link, summary, author, published_at, meta_json
         FROM friend_circle_items WHERE source_id = ? AND guid IN (${placeholders})`,
      )
      .bind(sourceId, ...chunk)
      .all<ExistingItemRow>();
    for (const row of res.results ?? []) map.set(row.guid, row);
  }
  return map;
}

export async function persistSourceSyncSuccess(
  db: RinD1Database,
  sourceId: number,
  items: readonly ParsedFeedItem[],
  nowIso = new Date().toISOString(),
  maxItemsPerSource = MAX_ITEMS_PER_SOURCE,
  moderationMode: FriendCircleModerationMode = "auto",
  syncMeta?: SourceSyncMeta,
): Promise<number> {
  const initialStatus: FriendCircleItemStatus =
    moderationMode === "review" ? "pending" : "approved";
  const byGuid = new Map<string, ParsedFeedItem>();
  for (const item of items) byGuid.set(item.guid, item);
  const uniqueItems = [...byGuid.values()];

  const shouldWriteValidators =
    syncMeta !== undefined && (syncMeta.etag !== undefined || syncMeta.lastModified !== undefined);
  const [existingByGuid, meta] = await Promise.all([
    uniqueItems.length > 0
      ? loadExistingItems(
          db,
          sourceId,
          uniqueItems.map((it) => it.guid),
        )
      : Promise.resolve(new Map<string, ExistingItemRow>()),
    loadSyncMetaBatch(db, sourceId, shouldWriteValidators),
  ]);

  const { counts, sourceSnap, hasValidatorCols } = meta;
  const nextLastError = syncMeta?.truncated ? FEED_TRUNCATED_WARNING : "";
  const nextEtag =
    syncMeta?.etag !== undefined
      ? sanitizeValidatorHeader(syncMeta.etag)
      : sanitizeValidatorHeader(sourceSnap?.etag);
  const nextLastModified =
    syncMeta?.lastModified !== undefined
      ? sanitizeValidatorHeader(syncMeta.lastModified)
      : sanitizeValidatorHeader(sourceSnap?.last_modified);
  const validatorsChanged =
    hasValidatorCols &&
    ((sourceSnap?.etag ?? "") !== nextEtag ||
      (sourceSnap?.last_modified ?? "") !== nextLastModified);

  let newCount = 0;
  const changed: Array<{ item: ParsedFeedItem; metaJson: string }> = [];
  for (const item of uniqueItems) {
    const metaJson = item.meta ? JSON.stringify(item.meta) : "";
    const prev = existingByGuid.get(item.guid);
    if (!prev) {
      newCount += 1;
      changed.push({ item, metaJson });
      continue;
    }
    if (
      prev.title !== item.title ||
      prev.link !== item.link ||
      prev.summary !== item.summary ||
      prev.author !== item.author ||
      prev.published_at !== item.publishedAt ||
      (prev.meta_json ?? "") !== metaJson
    ) {
      changed.push({ item, metaJson });
    }
  }

  const currentApproved = Number(counts?.approved ?? 0);
  const needsPruneNonBlocked = Number(counts?.non_blocked ?? 0) + newCount > maxItemsPerSource;
  const needsPruneBlocked = Number(counts?.blocked ?? 0) > MAX_BLOCKED_TOMBSTONES_PER_SOURCE;

  if (changed.length === 0 && !needsPruneNonBlocked && !needsPruneBlocked) {
    const sourceChanged =
      sourceSnap?.last_status !== "ok" ||
      sourceSnap.last_error !== nextLastError ||
      Number(sourceSnap.item_count ?? 0) !== currentApproved ||
      sourceSnap.last_fetched_at !== nowIso ||
      validatorsChanged;
    if (sourceChanged) {
      const updateStmt = hasValidatorCols
        ? db
            .prepare(
              `UPDATE friend_circle_sources
               SET last_status = 'ok', last_error = ?, last_fetched_at = ?, item_count = ?,
                   etag = ?, last_modified = ?, updated_at = ?
               WHERE id = ?`,
            )
            .bind(
              nextLastError,
              nowIso,
              currentApproved,
              nextEtag,
              nextLastModified,
              nowIso,
              sourceId,
            )
        : db
            .prepare(
              `UPDATE friend_circle_sources
               SET last_status = 'ok', last_error = ?, last_fetched_at = ?, item_count = ?, updated_at = ?
               WHERE id = ?`,
            )
            .bind(nextLastError, nowIso, currentApproved, nowIso, sourceId);
      await updateStmt.run();
    }
    return currentApproved;
  }

  const stmts = changed.map(({ item, metaJson }) =>
    db
      .prepare(
        `INSERT INTO friend_circle_items (
          source_id, guid, title, link, summary, author, status, meta_json, published_at, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (source_id, guid) DO UPDATE SET
          title = excluded.title, link = excluded.link, summary = excluded.summary,
          author = excluded.author, meta_json = excluded.meta_json,
          published_at = excluded.published_at, fetched_at = excluded.fetched_at`,
      )
      .bind(
        sourceId,
        item.guid,
        item.title,
        item.link,
        item.summary,
        item.author,
        initialStatus,
        metaJson,
        item.publishedAt,
        nowIso,
      ),
  );

  if (needsPruneNonBlocked) {
    stmts.push(
      db
        .prepare(
          `DELETE FROM friend_circle_items
           WHERE source_id = ? AND status != 'blocked' AND id NOT IN (
             SELECT id FROM friend_circle_items WHERE source_id = ? AND status != 'blocked'
             ORDER BY published_at DESC, id DESC LIMIT ?
           )`,
        )
        .bind(sourceId, sourceId, maxItemsPerSource),
    );
  }
  if (needsPruneBlocked) {
    stmts.push(
      db
        .prepare(
          `DELETE FROM friend_circle_items
           WHERE source_id = ? AND status = 'blocked' AND id NOT IN (
             SELECT id FROM friend_circle_items WHERE source_id = ? AND status = 'blocked'
             ORDER BY fetched_at DESC, id DESC LIMIT ?
           )`,
        )
        .bind(sourceId, sourceId, MAX_BLOCKED_TOMBSTONES_PER_SOURCE),
    );
  }

  stmts.push(
    hasValidatorCols
      ? db
          .prepare(
            `UPDATE friend_circle_sources
             SET last_status = 'ok', last_error = ?, last_fetched_at = ?,
                 item_count = (SELECT COUNT(*) FROM friend_circle_items WHERE source_id = ? AND status = 'approved'),
                 etag = ?, last_modified = ?, updated_at = ?
             WHERE id = ?`,
          )
          .bind(nextLastError, nowIso, sourceId, nextEtag, nextLastModified, nowIso, sourceId)
      : db
          .prepare(
            `UPDATE friend_circle_sources
             SET last_status = 'ok', last_error = ?, last_fetched_at = ?,
                 item_count = (SELECT COUNT(*) FROM friend_circle_items WHERE source_id = ? AND status = 'approved'),
                 updated_at = ?
             WHERE id = ?`,
          )
          .bind(nextLastError, nowIso, sourceId, nowIso, sourceId),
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
       SET last_status = 'error', last_error = ?, last_fetched_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(safeError, nowIso, nowIso, sourceId)
    .run();
}
