import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import { MAX_PUBLIC_PAGE_SIZE, PUBLIC_PAGE_SIZE } from "../lib/types.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import {
  listEnabledSourcesForFilter,
  listPublicItems,
  pickRandomItemUrl,
} from "./repository.ts";

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : fallback;
}

function parseOptionalSourceId(raw: string | undefined): number | null {
  if (!raw) return null;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

export function createFriendCirclePublicRoutes(getDb: () => RinD1Database) {
  const app = new Router<ServerEnv>();

  app.get("/items", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const page = parsePositiveInt(c.req.query("page"), 1);
    const requestedSize = parsePositiveInt(c.req.query("pageSize"), PUBLIC_PAGE_SIZE);
    const pageSize = Math.min(MAX_PUBLIC_PAGE_SIZE, requestedSize);
    const sourceId = parseOptionalSourceId(c.req.query("source"));

    const [feed, sources] = await Promise.all([
      listPublicItems(db, { page, pageSize, sourceId }),
      listEnabledSourcesForFilter(db),
    ]);

    c.header("Cache-Control", "public, max-age=60, s-maxage=120");
    return c.json({
      items: feed.items,
      sources,
      total: feed.total,
      page: feed.page,
      pageSize: feed.pageSize,
    });
  });

  app.get("/random", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    await ensureFriendCircleTables(db);
    const target = (await pickRandomItemUrl(db)) ?? "/circle";
    return new Response("", {
      status: 302,
      headers: {
        Location: target,
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  });

  return app;
}
