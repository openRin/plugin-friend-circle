import { defineServerPlugin, type QueueService } from "@openrin/plugin-kernel/server";
import { registerFriendCircleServerErrors } from "./i18n/errors.ts";
import { shouldRunScheduledSync } from "./lib/sync-schedule.ts";
import {
  FRIEND_CIRCLE_CACHE_SCOPE,
  FRIEND_CIRCLE_CRON_ID,
  FRIEND_CIRCLE_FETCH_TASK,
  FRIEND_CIRCLE_PLUGIN_ID,
  MAX_CRON_SOURCES,
} from "./lib/types.ts";
import {
  FRIEND_CIRCLE_MIGRATIONS,
  FRIEND_CIRCLE_OWNED_TABLES,
  isD1ReadOnlyOrQuotaError,
  readWithFriendCircleSchemaFallback,
  withFriendCircleSchema,
} from "./migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "./server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "./server/public-routes.ts";
import {
  listEnabledSourceIds,
  readSyncSchedule,
  recordLastScheduledSyncAt,
} from "./server/repository.ts";
import { createFriendCircleRoutes } from "./server/routes.ts";
import { enqueueSourceSync, syncSingleSource } from "./server/sync.ts";

registerFriendCircleServerErrors();

export { FRIEND_CIRCLE_MIGRATIONS };

export const friendCircleServerPlugin = defineServerPlugin({
  id: FRIEND_CIRCLE_PLUGIN_ID,
  name: "Friend Circle",
  version: "1.0.0",
  description: "RSS/Atom/JSON Feed aggregator and random neighbor jump page for OpenRin",
  defaultEnabled: true,
  inject: { required: ["db", "router"], optional: ["queue", "cron", "mcp"] },
  migrations: FRIEND_CIRCLE_MIGRATIONS,
  ownedTables: FRIEND_CIRCLE_OWNED_TABLES,
  apply(ctx) {
    registerFriendCircleServerErrors();
    const dbService = ctx.require("db");
    const router = ctx.require("router");

    let queueService: QueueService | undefined =
      typeof ctx.service === "function" ? ctx.service("queue") : undefined;

    const registerQueueHandler = (
      queue: QueueService,
      onDispose: (fn: () => void | Promise<void>) => void,
    ) => {
      type TaskJobHandleLike = {
        isCancelled(): Promise<boolean>;
        advance(
          outcome: "completed" | "skipped" | "failed",
          detail?: { error?: string; item?: string; cacheScope?: string | null },
        ): Promise<void>;
      };
      type RegisterWithMeta = (
        taskType: string,
        handler: (
          data: Record<string, unknown>,
          qCtx: Parameters<Parameters<QueueService["register"]>[1]>[1] & {
            job?: TaskJobHandleLike;
          },
        ) => Promise<void>,
        meta?: Record<string, unknown>,
      ) => () => void | Promise<void>;

      onDispose(
        (queue.register as unknown as RegisterWithMeta)(
          FRIEND_CIRCLE_FETCH_TASK,
          async (data, qCtx) => {
            const job = qCtx.job;
            try {
              if (job && (await job.isCancelled())) {
                return;
              }
              const sourceId = Number(data.sourceId);
              if (!Number.isInteger(sourceId) || sourceId <= 0) {
                if (job) await job.advance("skipped");
                return;
              }
              const result = await withFriendCircleSchema(qCtx.db, () =>
                syncSingleSource(qCtx.db, sourceId, {
                  advanceRoundRobin: data.advanceRoundRobin === true,
                }),
              );
              if (result.quotaSkipped) {
                console.warn(
                  `[friend-circle] Skipping source #${sourceId} sync due to D1 write quota / read-only: ${result.error ?? "quota exceeded"}`,
                );
                return;
              }
              if (job) {
                if (result.ok) {
                  await job.advance("completed", { cacheScope: FRIEND_CIRCLE_CACHE_SCOPE });
                } else {
                  const itemLabel = result.sourceName
                    ? `${result.sourceName}${result.feedUrl ? ` (${result.feedUrl})` : ""}`
                    : `#${sourceId}`;
                  await job.advance("failed", {
                    error: result.error || "Feed sync failed",
                    item: itemLabel,
                  });
                }
              }
            } catch (err) {
              if (isD1ReadOnlyOrQuotaError(err)) {
                console.warn(
                  "[friend-circle] Acknowledging fetch task without retry due to D1 write quota / read-only:",
                  err,
                );
                return;
              }
              throw err;
            }
          },
          {
            pluginId: FRIEND_CIRCLE_PLUGIN_ID,
            title: "friendCircle.taskSync",
            permission: "site:manage",
            cacheScope: FRIEND_CIRCLE_CACHE_SCOPE,
            retryable: true,
          },
        ),
      );
    };

    if (queueService) {
      registerQueueHandler(queueService, (fn) => ctx.onDispose(fn));
    } else if (typeof ctx.inject === "function") {
      ctx.inject(["queue"], (qCtx) => {
        const queue = qCtx.require("queue");
        queueService = queue;
        registerQueueHandler(queue, (fn) => qCtx.onDispose(fn));
        qCtx.onDispose(() => {
          if (queueService === queue) queueService = undefined;
        });
      });
    }

    const cronService = typeof ctx.service === "function" ? ctx.service("cron") : undefined;
    const registerCronHandler = (
      cron: NonNullable<typeof cronService>,
      onDispose: (fn: () => void | Promise<void>) => void,
    ) => {
      onDispose(
        cron.register(FRIEND_CIRCLE_CRON_ID, async (cronCtx) => {
          if (!queueService) return;
          try {
            const schedule = await readSyncSchedule(cronCtx.db);
            const rawScheduledTime = (cronCtx.controller as { scheduledTime?: unknown } | undefined)
              ?.scheduledTime;
            const nowMs =
              typeof rawScheduledTime === "number" && Number.isFinite(rawScheduledTime)
                ? rawScheduledTime
                : Date.now();
            if (!shouldRunScheduledSync(schedule, nowMs)) return;
            const ids = await readWithFriendCircleSchemaFallback(
              cronCtx.db,
              () => listEnabledSourceIds(cronCtx.db, MAX_CRON_SOURCES),
              [],
            );
            if (ids.length === 0) return;
            await enqueueSourceSync(queueService, cronCtx.env, cronCtx.execCtx, ids, {
              dedupeKey: "friend-circle:sync",
              advanceRoundRobin: ids.length >= MAX_CRON_SOURCES,
            });
            await recordLastScheduledSyncAt(cronCtx.db, schedule, new Date(nowMs).toISOString());
          } catch (err) {
            if (isD1ReadOnlyOrQuotaError(err)) {
              console.warn(
                "[friend-circle] Skipping scheduled sync due to D1 write quota / read-only:",
                err,
              );
              return;
            }
            throw err;
          }
        }),
      );
    };

    if (cronService) {
      registerCronHandler(cronService, (fn) => ctx.onDispose(fn));
    } else if (typeof ctx.inject === "function") {
      ctx.inject(["cron"], (cCtx) => {
        registerCronHandler(cCtx.require("cron"), (fn) => cCtx.onDispose(fn));
      });
    }

    const mcpService = typeof ctx.service === "function" ? ctx.service("mcp") : undefined;
    if (mcpService) {
      for (const tool of FRIEND_CIRCLE_MCP_TOOLS) {
        ctx.onDispose(mcpService.registerTool(tool));
      }
    } else if (typeof ctx.inject === "function") {
      ctx.inject(["mcp"], (mCtx) => {
        const mcp = mCtx.require("mcp");
        for (const tool of FRIEND_CIRCLE_MCP_TOOLS) {
          mCtx.onDispose(mcp.registerTool(tool));
        }
      });
    }

    ctx.onDispose(
      router.route(
        "/v1/admin/friend-circle",
        createFriendCircleRoutes(() => dbService.raw, { getQueue: () => queueService }) as never,
      ),
    );
    ctx.onDispose(
      router.route(
        "/v1/friend-circle",
        createFriendCirclePublicRoutes(() => dbService.raw) as never,
      ),
    );
  },
});

export default friendCircleServerPlugin;
