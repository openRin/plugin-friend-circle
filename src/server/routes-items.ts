import type { RinD1Database } from "@openrin/contracts";
import type { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { validateJson } from "@openrin/server/errors";
import {
  ADMIN_PAGE_SIZE,
  type BatchUpdateItemStatusInput,
  BatchUpdateItemStatusSchema,
  type FriendCircleItemStatus,
  type UpdateItemStatusInput,
  UpdateItemStatusSchema,
} from "../lib/types.ts";
import { ensureFriendCircleTables, readWithFriendCircleSchemaFallback } from "../migrations.ts";
import { listAdminItems, updateItemStatuses } from "./repository.ts";
import { parseId, parseOptionalInt, runD1Mutation } from "./route-utils.ts";

function parseItemStatusFilter(raw: string | undefined): FriendCircleItemStatus | null {
  if (raw === "approved" || raw === "pending" || raw === "blocked") return raw;
  return null;
}

export function registerItemAdminRoutes(app: Router<ServerEnv>, getDb: () => RinD1Database): void {
  app.get("/items", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const page = Number(c.req.query("page") ?? "1") || 1;
    const pageSize = Number(c.req.query("pageSize") ?? String(ADMIN_PAGE_SIZE)) || ADMIN_PAGE_SIZE;
    const result = await readWithFriendCircleSchemaFallback(
      db,
      () =>
        listAdminItems(db, {
          channelId: parseOptionalInt(c.req.query("channelId")),
          sourceId: parseOptionalInt(c.req.query("sourceId")),
          status: parseItemStatusFilter(c.req.query("status")),
          query: c.req.query("q") ?? "",
          page,
          pageSize,
        }),
      {
        items: [],
        total: 0,
        page: Math.max(1, Math.floor(page)),
        pageSize: Math.min(50, Math.max(1, Math.floor(pageSize))),
      },
    );
    return c.json(result);
  });

  app.patch(
    "/items/:id/status",
    validateJson(UpdateItemStatusSchema, "friendCircle.invalidPayload"),
    async (c) =>
      runD1Mutation(c, async () => {
        const db = c.get("rawDb") ?? getDb();
        await ensureFriendCircleTables(db);
        const id = parseId(c.req.param("id"));
        const { status } = c.req.valid<UpdateItemStatusInput>("json");
        const res = await updateItemStatuses(db, [id], status);
        return c.json({ ok: res.updated > 0, updated: res.updated, status });
      }),
  );

  app.post(
    "/items/batch-status",
    validateJson(BatchUpdateItemStatusSchema, "friendCircle.invalidPayload"),
    async (c) =>
      runD1Mutation(c, async () => {
        const db = c.get("rawDb") ?? getDb();
        await ensureFriendCircleTables(db);
        const { ids, status } = c.req.valid<BatchUpdateItemStatusInput>("json");
        const res = await updateItemStatuses(db, ids, status);
        return c.json({ ok: true, updated: res.updated, status });
      }),
  );
}
