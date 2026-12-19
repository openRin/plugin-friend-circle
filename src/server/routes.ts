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
  type CreateSourceInput,
  CreateSourceSchema,
  FRIEND_CIRCLE_CACHE_SCOPE,
  type UpdateSourceInput,
  UpdateSourceSchema,
} from "../lib/types.ts";
import { sanitizeHttpUrl, validateExternalFeedUrl } from "../lib/url-guard.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import {
  createSource,
  deleteSource,
  getSourceById,
  listSources,
  updateSource,
} from "./repository.ts";
import {
  enqueueAllEnabledSources,
  enqueueSourceSync,
  importFromFriendsTable,
  syncSingleSource,
} from "./sync.ts";

function parseSourceId(raw: string | undefined): number {
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidId");
  }
  return num;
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

  app.get("/sources", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const page = Number(c.req.query("page") ?? "1") || 1;
    const pageSize = Number(c.req.query("pageSize") ?? String(ADMIN_PAGE_SIZE)) || ADMIN_PAGE_SIZE;
    const query = c.req.query("q") ?? "";
    const result = await listSources(db, { page, pageSize, query });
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
      const avatarUrl = input.avatarUrl ? (sanitizeHttpUrl(input.avatarUrl) ?? "") : "";
      let created;
      try {
        created = await createSource(db, {
          name: input.name,
          siteUrl,
          feedUrl,
          avatarUrl,
          enabled: input.enabled,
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
        await enqueueSourceSync(queue, env, c.executionCtx, [created.id]).catch(() => {});
      }
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ item: created }, 201);
    },
  );

  app.put(
    "/sources/:id",
    validateJson(UpdateSourceSchema, "friendCircle.invalidPayload"),
    async (c) => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const id = parseSourceId(c.req.param("id"));
      const input = c.req.valid<UpdateSourceInput>("json");

      const patch: Parameters<typeof updateSource>[2] = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.siteUrl !== undefined) {
        const safe = validateExternalFeedUrl(input.siteUrl);
        if (!safe) {
          throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
        }
        patch.siteUrl = safe;
      }
      if (input.feedUrl !== undefined) {
        const safe = validateExternalFeedUrl(input.feedUrl);
        if (!safe) {
          throw new AppError("BAD_REQUEST", 400, "friendCircle.invalidUrl");
        }
        patch.feedUrl = safe;
      }
      if (input.avatarUrl !== undefined) {
        patch.avatarUrl = input.avatarUrl.trim() ? (sanitizeHttpUrl(input.avatarUrl) ?? "") : "";
      }

      let updated;
      try {
        updated = await updateSource(db, id, patch);
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "friendCircle.duplicateFeed");
        }
        throw err;
      }
      if (!updated) {
        throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
      }
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ item: updated });
    },
  );

  app.delete("/sources/:id", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const id = parseSourceId(c.req.param("id"));
    const deleted = await deleteSource(db, id);
    if (!deleted) {
      throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
    }
    setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ ok: true });
  });

  app.post("/sources/:id/sync", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const id = parseSourceId(c.req.param("id"));
    const source = await getSourceById(db, id);
    if (!source) {
      throw new AppError("NOT_FOUND", 404, "friendCircle.sourceNotFound");
    }

    const queue = options?.getQueue?.();
    if (queue) {
      const env = (c.env ?? {}) as unknown as Record<string, unknown>;
      await enqueueSourceSync(queue, env, c.executionCtx, [id]);
      return c.json({ mode: "queued", queued: 1 });
    }

    const result = await syncSingleSource(db, id);
    setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ mode: "inline", ...result });
  });

  app.post("/sync-all", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const queue = options?.getQueue?.();
    if (!queue) {
      return c.json({ mode: "unavailable", queued: 0 });
    }
    const env = (c.env ?? {}) as unknown as Record<string, unknown>;
    const queued = await enqueueAllEnabledSources(db, queue, env, c.executionCtx);
    return c.json({ mode: "queued", queued });
  });

  app.post("/import-from-friends", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const result = await importFromFriendsTable(db);
    if (result.imported > 0) {
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    }
    return c.json(result);
  });

  return app;
}
