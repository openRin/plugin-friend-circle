import type { RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { setCacheScope } from "@openrin/server/cache-scope";
import { AppError, validateJson } from "@openrin/server/errors";
import { normalizeChannelRoutePath, normalizeChannelSlug } from "../lib/paths.ts";
import {
  type CreateChannelInput,
  CreateChannelSchema,
  FRIEND_CIRCLE_CACHE_SCOPE,
  type UpdateChannelInput,
  UpdateChannelSchema,
} from "../lib/types.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import { createChannel, deleteChannel, listChannels, updateChannel } from "./repository.ts";

function parseId(raw: string | undefined): number {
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

export function registerChannelAdminRoutes(
  app: Router<ServerEnv>,
  getDb: () => RinD1Database,
): void {
  app.get("/channels", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const items = await listChannels(db);
    return c.json({ items });
  });

  app.post(
    "/channels",
    validateJson(CreateChannelSchema, "friendCircle.invalidPayload"),
    async (c) => {
      const db = c.get("rawDb") ?? getDb();
      await ensureFriendCircleTables(db);
      const input = c.req.valid<CreateChannelInput>("json");
      const slug = normalizeChannelSlug(input.slug);
      const routePath = normalizeChannelRoutePath(input.routePath);
      if (!slug || !routePath) {
        throw new AppError("BAD_REQUEST", 400, "friendCircle.reservedRoute");
      }

      let created: Awaited<ReturnType<typeof createChannel>>;
      try {
        created = await createChannel(db, {
          slug,
          routePath,
          title: input.title,
          layout: input.layout,
          columns: input.columns,
          cardTemplate: input.cardTemplate,
          mountShowcaseSlot: input.mountShowcaseSlot,
          showInNav: input.showInNav,
          enabled: input.enabled,
          sortOrder: input.sortOrder,
        });
      } catch (err) {
        if (isUniqueConstraintError(err)) {
          throw new AppError("CONFLICT", 409, "friendCircle.duplicateChannel");
        }
        throw err;
      }
      setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
      return c.json({ item: created }, 201);
    },
  );

  const handleUpdateChannel = async (c: {
    get: (k: "rawDb") => RinD1Database | undefined;
    req: { param: (k: string) => string | undefined; valid: <T>(t: "json") => T };
    json: (data: unknown, status?: number) => Response;
  }) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const id = parseId(c.req.param("id"));
    const input = c.req.valid<UpdateChannelInput>("json");
    const patch: Parameters<typeof updateChannel>[2] = {};

    if (input.slug !== undefined) {
      const slug = normalizeChannelSlug(input.slug);
      if (!slug) throw new AppError("BAD_REQUEST", 400, "friendCircle.reservedRoute");
      patch.slug = slug;
    }
    if (input.routePath !== undefined) {
      const routePath = normalizeChannelRoutePath(input.routePath);
      if (!routePath) throw new AppError("BAD_REQUEST", 400, "friendCircle.reservedRoute");
      patch.routePath = routePath;
    }
    if (input.title !== undefined) patch.title = input.title;
    if (input.layout !== undefined) patch.layout = input.layout;
    if (input.columns !== undefined) patch.columns = input.columns;
    if (input.cardTemplate !== undefined) patch.cardTemplate = input.cardTemplate;
    if (input.mountShowcaseSlot !== undefined) patch.mountShowcaseSlot = input.mountShowcaseSlot;
    if (input.showInNav !== undefined) patch.showInNav = input.showInNav;
    if (input.enabled !== undefined) patch.enabled = input.enabled;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;

    let updated: Awaited<ReturnType<typeof updateChannel>>;
    try {
      updated = await updateChannel(db, id, patch);
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new AppError("CONFLICT", 409, "friendCircle.duplicateChannel");
      }
      throw err;
    }
    if (!updated) {
      throw new AppError("NOT_FOUND", 404, "friendCircle.channelNotFound");
    }
    setCacheScope(c as never, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ item: updated });
  };

  app.patch(
    "/channels/:id",
    validateJson(UpdateChannelSchema, "friendCircle.invalidPayload"),
    handleUpdateChannel as never,
  );
  app.put(
    "/channels/:id",
    validateJson(UpdateChannelSchema, "friendCircle.invalidPayload"),
    handleUpdateChannel as never,
  );

  app.delete("/channels/:id", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const id = parseId(c.req.param("id"));
    const outcome = await deleteChannel(db, id);
    if (outcome === "not_found") {
      throw new AppError("NOT_FOUND", 404, "friendCircle.channelNotFound");
    }
    if (outcome === "last_channel") {
      throw new AppError("BAD_REQUEST", 400, "friendCircle.cannotDeleteLastChannel");
    }
    setCacheScope(c, FRIEND_CIRCLE_CACHE_SCOPE);
    return c.json({ ok: true });
  });
}
