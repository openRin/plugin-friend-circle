import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { QueueService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { AppError, validateJson } from "@openrin/server/errors";
import { registerFriendCircleServerErrors } from "../i18n/errors.ts";
import {
  ADMIN_PAGE_SIZE,
  type CreateSourceInput,
  CreateSourceSchema,
  type UpdateSourceInput,
  UpdateSourceSchema,
} from "../lib/types.ts";
import { validateExternalFeedUrl, validateSourceAvatarUrl } from "../lib/url-guard.ts";
import {
  ensureFriendCircleTables,
  isUniqueConstraintError,
  readWithFriendCircleSchemaFallback,
} from "../migrations.ts";
import {
  createSource,
  deleteSource,
  getChannelById,
  getSourceById,
  listSources,
  updateSource,
} from "./repository.ts";
import {
  type D1QuotaRouteContext,
  d1QuotaDegradedResponse,
  parseId,
  parseOptionalInt,
  runD1Mutation,
} from "./route-utils.ts";
import { registerChannelAdminRoutes } from "./routes-channels.ts";
import { registerItemAdminRoutes } from "./routes-items.ts";
import { registerSyncScheduleAdminRoutes } from "./routes-schedule.ts";
import {
  enqueueAllEnabledSources,
  enqueueSourceSync,
  importFromFriendsTable,
  syncSingleSource,
} from "./sync.ts";

function parseOptionalAvatarUrl(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  const safe = validateSourceAvatarUrl(trimmed);
  if (!safe) throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
  return safe;
}

export function createFriendCircleRoutes(
  getDb: () => RinD1Database,
  options?: { getQueue?: () => QueueService | undefined },
) {
  registerFriendCircleServerErrors();
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  registerChannelAdminRoutes(app, getDb);
  registerItemAdminRoutes(app, getDb);
  registerSyncScheduleAdminRoutes(app, getDb);

  app.get("/sources", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const page = Number(c.req.query("page") ?? "1") || 1;
    const pageSize = Number(c.req.query("pageSize") ?? String(ADMIN_PAGE_SIZE)) || ADMIN_PAGE_SIZE;
    const query = c.req.query("q") ?? "";
    const channelId = parseOptionalInt(c.req.query("channelId"));
    const result = await readWithFriendCircleSchemaFallback(
      db,
      () => listSources(db, { page, pageSize, query, channelId }),
      {
        items: [],
        total: 0,
        page: Math.max(1, Math.floor(page)),
        pageSize: Math.min(100, Math.max(1, Math.floor(pageSize))),
      },
    );
    return c.json(result);
  });

  app.post("/sources", validateJson(CreateSourceSchema, "friendCircle.invalidPayload"), async (c) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const input = c.req.valid<CreateSourceInput>("json");
      const siteUrl = validateExternalFeedUrl(input.siteUrl);
      const feedUrl = validateExternalFeedUrl(input.feedUrl);
      if (!siteUrl || !feedUrl) {
        throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
      }
      if (input.channelId !== undefined) {
        const ch = await getChannelById(db, input.channelId);
        if (!ch) throw new AppError("NOT_FOUND", 404, "friendCircle.channelNotFound");
      }
      const avatarUrl = parseOptionalAvatarUrl(input.avatarUrl);
      let created: Awaited<ReturnType<typeof createSource>>;
      try {
        created = await createSource(db, {
          channelId: input.channelId,
          name: input.name,
          siteUrl,
          feedUrl,
          avatarUrl,
          enabled: input.enabled,
          moderationMode: input.moderationMode,
          pinned: input.pinned,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "friendCircle.duplicateFeed");
        }
        throw err;
      }
      const queue = options?.getQueue?.();
      if (input.syncNow && created.enabled && queue) {
        const env = (c.env ?? {}) as unknown as Record<string, unknown>;
        await enqueueSourceSync(queue, env, c.executionCtx, [created.id], {
          createdBy: c.get("user")?.id ?? null,
        }).catch((err) => {
          console.warn("[friend-circle] Failed to enqueue initial source sync:", err);
        });
      }
      return c.json({ item: created }, 201);
    }),
  );

  const handleUpdateSource = async (
    c: D1QuotaRouteContext & {
      get: (k: "rawDb") => RinD1Database | undefined;
      req: { param: (k: string) => string | undefined; valid: <T>(t: "json") => T };
    },
  ) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const id = parseId(c.req.param("id"));
      const input = c.req.valid<UpdateSourceInput>("json");
      const patch: Parameters<typeof updateSource>[2] = {};
      if (input.channelId !== undefined) {
        const ch = await getChannelById(db, input.channelId);
        if (!ch) throw new AppError("NOT_FOUND", 404, "friendCircle.channelNotFound");
        patch.channelId = input.channelId;
      }
      if (input.name !== undefined) patch.name = input.name;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.moderationMode !== undefined) patch.moderationMode = input.moderationMode;
      if (input.pinned !== undefined) patch.pinned = input.pinned;
      if (input.siteUrl !== undefined) {
        const safe = validateExternalFeedUrl(input.siteUrl);
        if (!safe) throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
        patch.siteUrl = safe;
      }
      if (input.feedUrl !== undefined) {
        const safe = validateExternalFeedUrl(input.feedUrl);
        if (!safe) throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
        patch.feedUrl = safe;
      }
      if (input.avatarUrl !== undefined) {
        patch.avatarUrl = parseOptionalAvatarUrl(input.avatarUrl);
      }
      let updated: Awaited<ReturnType<typeof updateSource>>;
      try {
        updated = await updateSource(db, id, patch);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "friendCircle.duplicateFeed");
        }
        throw err;
      }
      if (!updated) throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
      return c.json({ item: updated });
    });

  app.put(
    "/sources/:id",
    validateJson(UpdateSourceSchema, "friendCircle.invalidPayload"),
    handleUpdateSource as never,
  );
  app.patch(
    "/sources/:id",
    validateJson(UpdateSourceSchema, "friendCircle.invalidPayload"),
    handleUpdateSource as never,
  );

  app.delete("/sources/:id", async (c) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const id = parseId(c.req.param("id"));
      if (!(await deleteSource(db, id))) {
        throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
      }
      return c.json({ ok: true });
    }),
  );

  app.post("/sources/:id/sync", async (c) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const id = parseId(c.req.param("id"));
      if (!(await getSourceById(db, id))) {
        throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
      }
      const queue = options?.getQueue?.();
      if (queue) {
        const env = (c.env ?? {}) as unknown as Record<string, unknown>;
        await enqueueSourceSync(queue, env, c.executionCtx, [id], {
          createdBy: c.get("user")?.id ?? null,
        });
        return c.json({ mode: "queued", queued: 1 });
      }
      const result = await syncSingleSource(db, id);
      if (result.quotaSkipped) {
        return d1QuotaDegradedResponse(c, result.error);
      }
      return c.json({ mode: "inline", ...result });
    }),
  );

  app.post("/sync-all", async (c) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const queue = options?.getQueue?.();
      if (!queue) return c.json({ mode: "unavailable", queued: 0 });
      const env = (c.env ?? {}) as unknown as Record<string, unknown>;
      const queued = await enqueueAllEnabledSources(db, queue, env, c.executionCtx, undefined, {
        createdBy: c.get("user")?.id ?? null,
      });
      return c.json({ mode: "queued", queued });
    }),
  );

  app.post("/import-from-friends", async (c) =>
    runD1Mutation(c, async () => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const channelId = parseOptionalInt(c.req.query("channelId")) ?? undefined;
      return c.json(await importFromFriendsTable(db, { channelId }));
    }),
  );

  return app;
}
