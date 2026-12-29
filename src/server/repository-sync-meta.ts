import type { RinD1Database } from "@openrin/contracts";

const MAX_HTTP_VALIDATOR_LENGTH = 256;
const MISSING_VALIDATOR_COL_RE = /no such column:\s*(?:[\w]+\.)?(?:etag|last_modified)\b/i;

export const FEED_TRUNCATED_WARNING = "Feed exceeded stream cap; partial items synced";

export interface SourceSyncMeta {
  etag?: string | null;
  lastModified?: string | null;
  truncated?: boolean;
}

export interface SourceSnapshotRow {
  last_status?: string;
  last_error?: string;
  last_fetched_at?: string | null;
  item_count?: number;
  etag?: string | null;
  last_modified?: string | null;
}

export function sanitizeValidatorHeader(raw: string | null | undefined): string {
  return (raw ?? "").trim().slice(0, MAX_HTTP_VALIDATOR_LENGTH);
}

export function isMissingValidatorColumnError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current != null && depth < 5; depth += 1) {
    const msg = current instanceof Error ? current.message : String(current);
    if (MISSING_VALIDATOR_COL_RE.test(msg)) return true;
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

export async function loadSyncMetaBatch(
  db: RinD1Database,
  sourceId: number,
  includeValidators: boolean,
): Promise<{
  counts: { non_blocked?: number; blocked?: number; approved?: number } | undefined;
  sourceSnap: SourceSnapshotRow | undefined;
  hasValidatorCols: boolean;
}> {
  const runBatch = (withValidators: boolean) =>
    db.batch([
      db
        .prepare(
          `SELECT
             SUM(CASE WHEN status != 'blocked' THEN 1 ELSE 0 END) AS non_blocked,
             SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
             SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved
           FROM friend_circle_items WHERE source_id = ?`,
        )
        .bind(sourceId),
      db
        .prepare(
          withValidators
            ? `SELECT last_status, last_error, last_fetched_at, item_count, etag, last_modified
               FROM friend_circle_sources WHERE id = ? LIMIT 1`
            : `SELECT last_status, last_error, last_fetched_at, item_count
               FROM friend_circle_sources WHERE id = ? LIMIT 1`,
        )
        .bind(sourceId),
    ]);

  let batch: Awaited<ReturnType<typeof runBatch>>;
  let hasValidatorCols = includeValidators;
  try {
    batch = await runBatch(includeValidators);
  } catch (err) {
    if (!includeValidators || !isMissingValidatorColumnError(err)) throw err;
    hasValidatorCols = false;
    batch = await runBatch(false);
  }

  return {
    counts: batch[0]?.results?.[0] as
      | { non_blocked?: number; blocked?: number; approved?: number }
      | undefined,
    sourceSnap: batch[1]?.results?.[0] as SourceSnapshotRow | undefined,
    hasValidatorCols,
  };
}

export async function persistSourceSyncNotModified(
  db: RinD1Database,
  sourceId: number,
  nowIso = new Date().toISOString(),
  options?: {
    etag?: string;
    lastModified?: string;
    advanceRoundRobin?: boolean;
  },
): Promise<boolean> {
  let hasValidatorCols = true;
  let snap: SourceSnapshotRow | null;
  try {
    snap = await db
      .prepare(
        `SELECT last_status, last_error, last_fetched_at, etag, last_modified
         FROM friend_circle_sources WHERE id = ? LIMIT 1`,
      )
      .bind(sourceId)
      .first<SourceSnapshotRow>();
  } catch (err) {
    if (!isMissingValidatorColumnError(err)) throw err;
    hasValidatorCols = false;
    snap = await db
      .prepare(
        `SELECT last_status, last_error, last_fetched_at
         FROM friend_circle_sources WHERE id = ? LIMIT 1`,
      )
      .bind(sourceId)
      .first<SourceSnapshotRow>();
  }
  if (!snap) return false;

  const currentEtag = sanitizeValidatorHeader(snap.etag);
  const currentLastModified = sanitizeValidatorHeader(snap.last_modified);
  const nextEtag =
    options?.etag !== undefined ? sanitizeValidatorHeader(options.etag) : currentEtag;
  const nextLastModified =
    options?.lastModified !== undefined
      ? sanitizeValidatorHeader(options.lastModified)
      : currentLastModified;
  const validatorsChanged =
    hasValidatorCols && (currentEtag !== nextEtag || currentLastModified !== nextLastModified);
  const statusNeedsReset = snap.last_status !== "ok" || snap.last_error !== "";
  const needsWrite =
    statusNeedsReset ||
    validatorsChanged ||
    snap.last_fetched_at == null ||
    (Boolean(options?.advanceRoundRobin) && snap.last_fetched_at !== nowIso);

  if (!needsWrite) return false;

  const updateStmt = hasValidatorCols
    ? db
        .prepare(
          `UPDATE friend_circle_sources
           SET last_status = 'ok', last_error = '', last_fetched_at = ?,
               etag = ?, last_modified = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(nowIso, nextEtag, nextLastModified, nowIso, sourceId)
    : db
        .prepare(
          `UPDATE friend_circle_sources
           SET last_status = 'ok', last_error = '', last_fetched_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .bind(nowIso, nowIso, sourceId);
  await updateStmt.run();
  return true;
}
