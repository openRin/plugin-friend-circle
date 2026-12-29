import type { RinD1Database } from "@openrin/contracts";
import type { QueueService } from "@openrin/plugin-kernel/server";
import { type FetchLike, fetchAndParseFeed } from "../lib/feed-fetcher.ts";
import {
  DEFAULT_CHANNEL_ID,
  FRIEND_CIRCLE_CACHE_SCOPE,
  FRIEND_CIRCLE_FETCH_TASK,
  FRIEND_CIRCLE_PLUGIN_ID,
  MAX_CRON_SOURCES,
  MAX_ITEMS_PER_SOURCE,
} from "../lib/types.ts";
import { validateExternalFeedUrl, validateSourceAvatarUrl } from "../lib/url-guard.ts";
import {
  isD1ReadOnlyOrQuotaError,
  isMissingFriendCircleSchemaError,
  isUniqueConstraintError,
} from "../migrations.ts";
import {
  createSource,
  getSourceSyncTarget,
  listEnabledSourceIds,
  persistSourceSyncError,
  persistSourceSyncNotModified,
  persistSourceSyncSuccess,
} from "./repository.ts";

const FEED_DISCOVERY_PATHS = ["/rss.xml", "/feed.xml", "/atom.xml", "/feed.json"] as const;
const MAX_DISCOVERY_PROBES = 32;
const DISCOVERY_TIMEOUT_MS = 3500;

export async function syncSingleSource(
  db: RinD1Database,
  sourceId: number,
  options?: { fetchImpl?: FetchLike; nowIso?: string; advanceRoundRobin?: boolean },
): Promise<{
  ok: boolean;
  itemCount: number;
  error?: string;
  sourceName?: string;
  feedUrl?: string;
  quotaSkipped?: boolean;
  notModified?: boolean;
  truncated?: boolean;
}> {
  const target = await getSourceSyncTarget(db, sourceId);
  if (!target) return { ok: false, itemCount: 0, error: "Source not found" };
  const { source } = target;
  const base = { sourceName: source.name, feedUrl: source.feedUrl };
  const nowIso = options?.nowIso ?? new Date().toISOString();
  try {
    const parsed = await fetchAndParseFeed(source.feedUrl, {
      fetchImpl: options?.fetchImpl,
      nowIso,
      etag: target.etag || undefined,
      lastModified: target.lastModified || undefined,
    });
    if (parsed.notModified) {
      await persistSourceSyncNotModified(db, sourceId, nowIso, {
        etag: parsed.etag,
        lastModified: parsed.lastModified,
        advanceRoundRobin: options?.advanceRoundRobin,
      });
      return { ok: true, itemCount: source.itemCount, ...base, notModified: true };
    }
    const itemCount = await persistSourceSyncSuccess(
      db,
      sourceId,
      parsed.items,
      nowIso,
      MAX_ITEMS_PER_SOURCE,
      source.moderationMode,
      {
        etag: parsed.etag ?? "",
        lastModified: parsed.lastModified ?? "",
        truncated: parsed.truncated,
      },
    );
    return { ok: true, itemCount, ...base, ...(parsed.truncated ? { truncated: true } : {}) };
  } catch (err) {
    if (isMissingFriendCircleSchemaError(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    let quotaSkipped = isD1ReadOnlyOrQuotaError(err);
    let finalError = message;
    if (!quotaSkipped) {
      try {
        await persistSourceSyncError(db, sourceId, message, nowIso);
      } catch (persistErr) {
        if (!isD1ReadOnlyOrQuotaError(persistErr)) throw persistErr;
        quotaSkipped = true;
        finalError = persistErr instanceof Error ? persistErr.message : String(persistErr);
      }
    }
    return {
      ok: false,
      itemCount: source.itemCount,
      error: finalError,
      sourceName: source.name,
      feedUrl: source.feedUrl,
      ...(quotaSkipped ? { quotaSkipped: true } : {}),
    };
  }
}

export async function enqueueSourceSync(
  queue: QueueService,
  env: Record<string, unknown>,
  execCtx: unknown,
  sourceIds: readonly number[],
  options?: { createdBy?: number | null; dedupeKey?: string | null; advanceRoundRobin?: boolean },
): Promise<number> {
  const tasks = sourceIds
    .filter((id) => Number.isInteger(id) && id > 0)
    .map((sourceId) => ({
      type: FRIEND_CIRCLE_FETCH_TASK,
      data: options?.advanceRoundRobin ? { sourceId, advanceRoundRobin: true } : { sourceId },
    }));
  if (tasks.length === 0) return 0;

  const job =
    typeof queue.startJob === "function"
      ? await queue
          .startJob({
            type: FRIEND_CIRCLE_FETCH_TASK,
            pluginId: FRIEND_CIRCLE_PLUGIN_ID,
            title: "friendCircle.taskSync",
            permission: "site:manage",
            createdBy: options?.createdBy ?? null,
            dedupeKey: options?.dedupeKey ?? null,
            total: tasks.length,
            status: "queued",
            cacheScope: FRIEND_CIRCLE_CACHE_SCOPE,
            supersedeActive: Boolean(options?.dedupeKey),
          })
          .catch((err) => {
            console.warn("[friend-circle] Failed to start background job:", err);
            return null;
          })
      : null;

  try {
    if (job) {
      await queue.enqueueBatch(env, execCtx, tasks, {
        jobId: job.id,
        generation: job.generation,
        managed: true,
      });
    } else {
      await queue.enqueueBatch(env, execCtx, tasks);
    }
  } catch (err) {
    if (job && typeof queue.cancelJob === "function") {
      await queue.cancelJob(job.id).catch(() => {});
    }
    throw err;
  }
  return tasks.length;
}

export async function enqueueAllEnabledSources(
  db: RinD1Database,
  queue: QueueService,
  env: Record<string, unknown>,
  execCtx: unknown,
  limit = MAX_CRON_SOURCES,
  options?: { createdBy?: number | null },
): Promise<number> {
  const ids = await listEnabledSourceIds(db, limit);
  return enqueueSourceSync(queue, env, execCtx, ids, {
    createdBy: options?.createdBy ?? null,
    dedupeKey: "friend-circle:sync",
    advanceRoundRobin: ids.length >= limit,
  });
}

interface FriendTableRow {
  name: string;
  site_url: string;
  rss_url?: string | null;
  avatar_url?: string | null;
}

function isMissingTableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such table:\s*friends/i.test(msg);
}

async function discoverFeedUrl(
  siteUrl: string,
  fetchImpl: FetchLike,
  budget: { remaining: number },
): Promise<string | null> {
  let origin: string;
  try {
    origin = new URL(siteUrl).origin;
  } catch {
    return null;
  }
  for (const path of FEED_DISCOVERY_PATHS) {
    if (budget.remaining <= 0) return null;
    budget.remaining -= 1;
    const candidate = `${origin}${path}`;
    if (!validateExternalFeedUrl(candidate)) continue;
    try {
      await fetchAndParseFeed(candidate, {
        fetchImpl,
        timeoutMs: DISCOVERY_TIMEOUT_MS,
      });
      return candidate;
    } catch {
      // Try next common path
    }
  }
  return null;
}

export async function importFromFriendsTable(
  db: RinD1Database,
  options?: { fetchImpl?: FetchLike; discover?: boolean; nowIso?: string; channelId?: number },
): Promise<{ imported: number; skipped: number; tableFound: boolean }> {
  const channelId = options?.channelId ?? DEFAULT_CHANNEL_ID;
  let rows: FriendTableRow[];
  try {
    const res = await db
      .prepare(
        "SELECT name, site_url, rss_url, avatar_url FROM friends WHERE status = 'approved' ORDER BY id ASC LIMIT 100",
      )
      .all<FriendTableRow>();
    rows = res.results ?? [];
  } catch (err) {
    if (isMissingTableError(err)) {
      return { imported: 0, skipped: 0, tableFound: false };
    }
    throw err;
  }

  const existingRes = await db
    .prepare("SELECT feed_url FROM friend_circle_sources WHERE channel_id = ?")
    .bind(channelId)
    .all<{ feed_url: string }>();
  const existingFeeds = new Set((existingRes.results ?? []).map((r) => r.feed_url.trim()));

  const fetchImpl = options?.fetchImpl ?? fetch;
  const discover = options?.discover !== false;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const budget = { remaining: MAX_DISCOVERY_PROBES };

  let imported = 0;
  let skipped = 0;

  for (const row of rows) {
    const siteUrl = validateExternalFeedUrl(row.site_url ?? "");
    if (!siteUrl) {
      skipped += 1;
      continue;
    }

    let feedUrl = row.rss_url ? validateExternalFeedUrl(row.rss_url) : null;
    if (!feedUrl && discover) {
      feedUrl = await discoverFeedUrl(siteUrl, fetchImpl, budget);
    }
    if (!feedUrl) {
      const origin = new URL(siteUrl).origin;
      feedUrl = `${origin}/feed.xml`;
    }

    if (existingFeeds.has(feedUrl)) {
      skipped += 1;
      continue;
    }

    const safeAvatar = row.avatar_url ? (validateSourceAvatarUrl(row.avatar_url) ?? "") : "";
    try {
      await createSource(
        db,
        {
          channelId,
          name: (row.name || new URL(siteUrl).hostname).trim().slice(0, 120),
          siteUrl,
          feedUrl,
          avatarUrl: safeAvatar,
          enabled: true,
        },
        nowIso,
      );
      existingFeeds.add(feedUrl);
      imported += 1;
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        skipped += 1;
        continue;
      }
      throw err;
    }
  }

  return { imported, skipped, tableFound: true };
}
