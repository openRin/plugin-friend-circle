import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { QueueService } from "@openrin/plugin-kernel/server";
import type { ServerEnv } from "@openrin/server";
import { requirePermission } from "@openrin/server/auth";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { registerFriendCircleServerErrors } from "../i18n/errors.ts";
import {
  ADMIN_PAGE_SIZE,
  type BatchUpdateItemStatusInput,
  BatchUpdateItemStatusSchema,
  type CreateSourceInput,
  CreateSourceSchema,
  FRIEND_CIRCLE_CACHE_SCOPE,
  type FriendCircleItemStatus,
  type UpdateItemStatusInput,
  UpdateItemStatusSchema,
  type UpdateSourceInput,
  UpdateSourceSchema,
} from "../lib/types.ts";
import { validateExternalFeedUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import {
  createSource,
  deleteSource,
  getChannelById,
  getSourceById,
  listAdminItems,
  listSources,
  updateItemStatuses,
  updateSource,
} from "./repository.ts";
import { registerChannelAdminRoutes } from "./routes-channels.ts";
import {
  enqueueAllEnabledSources,
  enqueueSourceSync,
  importFromFriendsTable,
  syncSingleSource,
} from "./sync.ts";

function parseId(raw: string | undefined): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidId");
  }
  return num;
}

function parseOptionalInt(raw: string | undefined): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function parseItemStatusFilter(raw: string | undefined): FriendCircleItemStatus | null {
  if (raw === "approved" || raw === "pending" || raw === "blocked") return raw;
  return null;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(msg);
}

export function createFriendCircleRoutes(
  getDb: () => RinD1Database,
  options?: { getQueue?: () => QueueService | undefined },
) {
  registerFriendCircleServerErrors();
  const app = new Router<ServerEnv>();
  app.use("*", requirePermission("site:manage"));

  registerChannelAdminRoutes(app, getDb);

  app.get("/sources", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const page = Number(c.req.query("page") ?? "1") || 1;
    const pageSize = Number(c.req.query("pageSize") ?? String(ADMIN_PAGE_SIZE)) || ADMIN_PAGE_SIZE;
    const query = c.req.query("q") ?? "";
    const channelId = parseOptionalInt(c.req.query("channelId"));
    const result = await listSources(db, { page, pageSize, query, channelId });
    return c.json(result);
  });

  app.post(
    "/sources",
    validateJson(CreateSourceSchema, "friendCircle.invalidPayload"),
    async (c) => {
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
      const avatarUrl = input.avatarUrl ? (validateExternalFeedUrl(input.avatarUrl) ?? "") : "";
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
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ item: created }, 201);
    },
  );

  const handleUpdateSource = async (c: {
    get: (k: "rawDb") => RinD1Database | undefined;
    req: { param: (k: string) => string | undefined; valid: <T>(t: "json") => T };
    json: (data: unknown) => Response;
  }) => {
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
      patch.avatarUrl = input.avatarUrl.trim()
        ? (validateExternalFeedUrl(input.avatarUrl) ?? "")
        : "";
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
    setCacheScope(c as never, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ item: updated });
  };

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

  app.delete("/sources/:id", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const id = parseId(c.req.param("id"));
    if (!(await deleteSource(db, id))) {
      throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
    }
    setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ ok: true });
  });

  app.post("/sources/:id/sync", async (c) => {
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
    setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ mode: "inline", ...result });
  });

  app.get("/items", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const result = await listAdminItems(db, {
      channelId: parseOptionalInt(c.req.query("channelId")),
      sourceId: parseOptionalInt(c.req.query("sourceId")),
      status: parseItemStatusFilter(c.req.query("status")),
      query: c.req.query("q") ?? "",
      page: Number(c.req.query("page") ?? "1") || 1,
      pageSize: Number(c.req.query("pageSize") ?? String(ADMIN_PAGE_SIZE)) || ADMIN_PAGE_SIZE,
    });
    return c.json(result);
  });

  app.patch(
    "/items/:id/status",
    validateJson(UpdateItemStatusSchema, "friendCircle.invalidPayload"),
    async (c) => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const id = parseId(c.req.param("id"));
      const { status } = c.req.valid<UpdateItemStatusInput>("json");
      const res = await updateItemStatuses(db, [id], status);
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ ok: res.updated > 0, updated: res.updated, status });
    },
  );

  app.post(
    "/items/batch-status",
    validateJson(BatchUpdateItemStatusSchema, "friendCircle.invalidPayload"),
    async (c) => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const { ids, status } = c.req.valid<BatchUpdateItemStatusInput>("json");
      const res = await updateItemStatuses(db, ids, status);
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ ok: true, updated: res.updated, status });
    },
  );

  app.post("/sync-all", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const queue = options?.getQueue?.();
    if (!queue) return c.json({ mode: "unavailable", queued: 0 });
    const env = (c.env ?? {}) as unknown as Record<string, unknown>;
    const queued = await enqueueAllEnabledSources(db, queue, env, c.executionCtx, undefined, {
      createdBy: c.get("user")?.id ?? null,
    });
    return c.json({ mode: "queued", queued });
  });

  app.post("/import-from-friends", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const channelId = parseOptionalInt(c.req.query("channelId")) ?? undefined;
    const result = await importFromFriendsTable(db, { channelId });
    if (result.imported > 0) setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json(result);
  });

  return app;
}
