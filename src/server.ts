import { defineServerPlugin, type QueueService } from "@openrin/plugin-kernel/server";
import { registerFriendCircleServerErrors } from "./i18n/errors.ts";
import {
  FRIEND_CIRCLE_CRON_ID,
  FRIEND_CIRCLE_FETCH_TASK,
  FRIEND_CIRCLE_PLUGIN_ID,
} from "./lib/types.ts";
import {
  ensureFriendCircleTables,
  FRIEND_CIRCLE_MIGRATIONS,
  FRIEND_CIRCLE_OWNED_TABLES,
} from "./migrations.ts";
import { FRIEND_CIRCLE_MCP_TOOLS } from "./server/mcp-tools.ts";
import { createFriendCirclePublicRoutes } from "./server/public-routes.ts";
import { createFriendCircleRoutes } from "./server/routes.ts";
import { enqueueAllEnabledSources, syncSingleSource } from "./server/sync.ts";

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
      onDispose(
        queue.register(FRIEND_CIRCLE_FETCH_TASK, async (data, qCtx) => {
          const sourceId = Number(data.sourceId);
          if (!Number.isInteger(sourceId) || sourceId <= 0) return;
          await ensureFriendCircleTables(qCtx.db);
          await syncSingleSource(qCtx.db, sourceId);
        }),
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
          await ensureFriendCircleTables(cronCtx.db);
          await enqueueAllEnabledSources(
            cronCtx.db,
            queueService,
            cronCtx.env,
            cronCtx.execCtx,
          );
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
