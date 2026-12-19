import type { McpToolDefinition } from "@openrin/plugin-kernel/server";
import { PUBLIC_PAGE_SIZE } from "../lib/types.ts";
import { ensureFriendCircleTables } from "../migrations.ts";
import { listPublicItems } from "./repository.ts";

export const FRIEND_CIRCLE_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "list_friend_circle",
    description: "List latest aggregated posts from enabled Friend Circle neighbor feeds.",
    inputSchema: {
      type: "object",
      properties: {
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
    async execute(args, ctx) {
      const db = ctx.rawDb ?? ctx.db;
      if (!db) {
        return { data: { error: "Database unavailable" }, isError: true };
      }
      await ensureFriendCircleTables(db);
      const rawPage = Number(args.page ?? 1);
      const rawPageSize = Number(args.pageSize ?? PUBLIC_PAGE_SIZE);
      const rawSourceId = args.sourceId !== undefined ? Number(args.sourceId) : null;
      const result = await listPublicItems(db, {
        page: Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1,
        pageSize:
          Number.isFinite(rawPageSize) && rawPageSize > 0
            ? Math.min(50, Math.floor(rawPageSize))
            : PUBLIC_PAGE_SIZE,
        sourceId:
          rawSourceId !== null && Number.isInteger(rawSourceId) && rawSourceId > 0
            ? rawSourceId
            : null,
      });
      return { data: result };
    },
  },
];
