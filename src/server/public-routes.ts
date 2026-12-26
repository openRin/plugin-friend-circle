import type { RinD1Database } from "@openrin/contracts";
import { Router } from "@openrin/contracts/router";
import type { ServerEnv } from "@openrin/server";
import {
  DEFAULT_CHANNEL_ID,
  DEFAULT_CHANNEL_ROUTE_PATH,
  DEFAULT_CHANNEL_SLUG,
  MAX_PUBLIC_PAGE_SIZE,
  PUBLIC_PAGE_SIZE,
} from "../lib/types.ts";
import { readWithFriendCircleSchemaFallback } from "../migrations.ts";
import {
  getChannelBySlug,
  listEnabledPublicChannels,
  listEnabledSourcesForFilter,
  listPublicChannelItems,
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

function applyPublicCors(c: { header: (k: string, v: string) => void }): void {
  c.header("Access-Control-Allow-Origin", "*");
  c.header("Access-Control-Allow-Methods", "GET, OPTIONS");
  c.header("Access-Control-Allow-Headers", "Content-Type");
}

export function createFriendCirclePublicRoutes(getDb: () => RinD1Database) {
  const app = new Router<ServerEnv>();

  app.options("/*", () => {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        "Access-Control-Max-Age": "86400",
      },
    });
  });

  app.get("/channels", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const channels = await readWithFriendCircleSchemaFallback(
      db,
      () => listEnabledPublicChannels(db),
      [],
    );
    applyPublicCors(c);
    c.header("Cache-Control", "public, max-age=60, s-maxage=120");
    return c.json({
      items: channels.map((ch) => ({
        id: ch.id,
        slug: ch.slug,
        routePath: ch.routePath,
        title: ch.title,
        layout: ch.layout,
        columns: ch.columns,
        showInNav: ch.showInNav,
        sourceCount: ch.sourceCount,
        itemCount: ch.itemCount,
      })),
    });
  });

  app.get("/channels/:slug/items", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const slug = (c.req.param("slug") ?? "").trim().toLowerCase();
    const page = parsePositiveInt(c.req.query("page"), 1);
    const requestedSize = parsePositiveInt(c.req.query("pageSize"), PUBLIC_PAGE_SIZE);
    const pageSize = Math.min(MAX_PUBLIC_PAGE_SIZE, requestedSize);
    const sourceId = parseOptionalSourceId(c.req.query("sourceId") ?? c.req.query("source"));

    const loaded = await readWithFriendCircleSchemaFallback(
      db,
      async () => {
        const channel = await getChannelBySlug(db, slug);
        if (!channel?.enabled) return null;
        const [feed, sources] = await Promise.all([
          listPublicChannelItems(db, channel.id, { page, pageSize, sourceId }),
          listEnabledSourcesForFilter(db, channel.id),
        ]);
        return { channel, feed, sources };
      },
      null,
    );

    applyPublicCors(c);
    if (!loaded) {
      return c.json({ error: "Channel not found" }, 404);
    }
    const { channel, feed, sources } = loaded;

    c.header("Cache-Control", "public, max-age=60, s-maxage=120");
    return c.json({
      channel: {
        id: channel.id,
        slug: channel.slug,
        routePath: channel.routePath,
        title: channel.title,
        layout: channel.layout,
        columns: channel.columns,
      },
      items: feed.items,
      sources,
      total: feed.total,
      page: feed.page,
      pageSize: feed.pageSize,
    });
  });

  app.get("/items", async (c) => {
    const db = c.get("rawDb") ?? getDb();
    const channelSlug = (c.req.query("channel") ?? "").trim().toLowerCase();
    const page = parsePositiveInt(c.req.query("page"), 1);
    const requestedSize = parsePositiveInt(c.req.query("pageSize"), PUBLIC_PAGE_SIZE);
    const pageSize = Math.min(MAX_PUBLIC_PAGE_SIZE, requestedSize);
    const sourceId = parseOptionalSourceId(c.req.query("sourceId") ?? c.req.query("source"));

    const loaded = await readWithFriendCircleSchemaFallback(
      db,
      async () => {
        const channel = channelSlug
          ? await getChannelBySlug(db, channelSlug)
          : await getChannelBySlug(db, DEFAULT_CHANNEL_SLUG);
        if (channelSlug && !channel?.enabled) {
          return null;
        }
        const channelId = channel?.id ?? DEFAULT_CHANNEL_ID;
        const [feed, sources] = await Promise.all([
          listPublicChannelItems(db, channelId, { page, pageSize, sourceId }),
          listEnabledSourcesForFilter(db, channelId),
        ]);
        return { feed, sources };
      },
      channelSlug
        ? null
        : {
            feed: {
              items: [],
              total: 0,
              page,
              pageSize,
              enabledSourceCount: 0,
              totalAllItems: 0,
            },
            sources: [],
          },
    );

    applyPublicCors(c);
    if (!loaded) {
      return c.json({ error: "Channel not found" }, 404);
    }
    const { feed, sources } = loaded;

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
    const channelSlug = (c.req.query("channel") ?? "").trim().toLowerCase();
    const target = await readWithFriendCircleSchemaFallback(
      db,
      async () => {
        const channel = channelSlug ? await getChannelBySlug(db, channelSlug) : null;
        const channelId = channel?.id ?? DEFAULT_CHANNEL_ID;
        const fallbackRoute = channel?.routePath ?? DEFAULT_CHANNEL_ROUTE_PATH;
        return (await pickRandomItemUrl(db, undefined, channelId)) ?? fallbackRoute;
      },
      DEFAULT_CHANNEL_ROUTE_PATH,
    );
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
