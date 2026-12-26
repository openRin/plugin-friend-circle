import type { McpToolDefinition } from "@openrin/plugin-kernel/server";
import {
  DEFAULT_CHANNEL_ID,
  FRIEND_CIRCLE_CACHE_SCOPE,
  type FriendCircleItemStatus,
  PUBLIC_PAGE_SIZE,
} from "../lib/types.ts";
import { ensureFriendCircleTables, readWithFriendCircleSchemaFallback } from "../migrations.ts";
import { getChannelBySlug, listPublicChannelItems, updateItemStatuses } from "./repository.ts";

function isValidItemStatus(raw: unknown): raw is FriendCircleItemStatus {
  return raw === "approved" || raw === "pending" || raw === "blocked";
}

export const FRIEND_CIRCLE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_friend_circle",
    description:
      "List latest approved aggregated posts or product releases from an enabled Friend Circle channel.",
    inputSchema: {
      type: "object",
      properties: {
        channelId: {
          type: "number",
          description: "Optional channel ID (defaults to 1 / circle)",
        },
        channelSlug: {
          type: "string",
          description: "Optional channel slug (overrides channelId when provided)",
        },
        page: {
          type: "number",
          description: "1-based page number (default 1)",
        },
        pageSize: {
          type: "number",
          description: "Items per page (1-50, default 20)",
        },
        sourceId: {
          type: "number",
          description: "Optional friend circle source ID to filter by",
        },
      },
    },
    mutating: false,
    anyPermissions: [],
    async execute(args, ctx) {
      const db = ctx.rawDb ?? ctx.db;
      if (!db) {
        return { data: { error: "Database unavailable" }, isError: true };
      }
      const rawPage = Number(args.page ?? 1);
      const rawPageSize = Number(args.pageSize ?? PUBLIC_PAGE_SIZE);
      const rawSourceId = args.sourceId !== undefined ? Number(args.sourceId) : null;
      const page = Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
      const pageSize =
        Number.isFinite(rawPageSize) && rawPageSize > 0
          ? Math.min(50, Math.floor(rawPageSize))
          : PUBLIC_PAGE_SIZE;
      const sourceId =
        rawSourceId !== null && Number.isInteger(rawSourceId) && rawSourceId > 0
          ? rawSourceId
          : null;

      return readWithFriendCircleSchemaFallback(
        db,
        async () => {
          let channelId = DEFAULT_CHANNEL_ID;
          if (typeof args.channelSlug === "string" && args.channelSlug.trim()) {
            const ch = await getChannelBySlug(db, args.channelSlug);
            if (!ch?.enabled) {
              return { data: { error: "Channel not found" }, isError: true };
            }
            channelId = ch.id;
          } else if (args.channelId !== undefined) {
            const parsed = Number(args.channelId);
            if (Number.isInteger(parsed) && parsed > 0) channelId = parsed;
          }

          const result = await listPublicChannelItems(db, channelId, {
            page,
            pageSize,
            sourceId,
          });
          return { data: result };
        },
        {
          data: {
            items: [],
            total: 0,
            page,
            pageSize,
            enabledSourceCount: 0,
            totalAllItems: 0,
          },
        },
      );
    },
  },
  {
    name: "moderate_friend_circle_items",
    description:
      "Approve, hold as pending, or permanently block (tombstone) aggregated Friend Circle items.",
    inputSchema: {
      type: "object",
      properties: {
        ids: {
          type: "array",
          items: { type: "number" },
          description: "Item IDs to update (1-100)",
        },
        status: {
          type: "string",
          enum: ["approved", "pending", "blocked"],
          description: "Target moderation status",
        },
      },
      required: ["ids", "status"],
    },
    mutating: true,
    anyPermissions: ["site:manage"],
    async execute(args, ctx) {
      const db = ctx.rawDb ?? ctx.db;
      if (!db) {
        return { data: { error: "Database unavailable" }, isError: true };
      }
      if (!isValidItemStatus(args.status)) {
        return { data: { error: "Invalid status" }, isError: true };
      }
      const rawIds = Array.isArray(args.ids) ? args.ids : [];
      const ids = rawIds
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0)
        .slice(0, 100);
      if (ids.length === 0) {
        return { data: { error: "No valid item IDs provided" }, isError: true };
      }
      await ensureFriendCircleTables(db);
      const res = await updateItemStatuses(db, ids, args.status);
      return {
        data: { ok: true, updated: res.updated, status: args.status },
        mutated: true,
        cacheScope: FRIEND_CIRCLE_CACHE_SCOPE,
      };
    },
  },
];
