import { type InferOutput, v } from "@openrin/contracts";

export const FRIEND_CIRCLE_PLUGIN_ID = "friend-circle";
export const FRIEND_CIRCLE_CACHE_SCOPE = "plugin:friend-circle";
export const FRIEND_CIRCLE_FETCH_TASK = "friend-circle:fetch-feed";
export const FRIEND_CIRCLE_CRON_ID = "friend-circle:scheduled-sync";

export const MAX_FEED_BYTES = 512 * 1024;
export const FETCH_TIMEOUT_MS = 8000;
export const MAX_SUMMARY_LENGTH = 240;
export const MAX_ITEMS_PER_FETCH = 20;
export const MAX_ITEMS_PER_SOURCE = 30;
export const MAX_CRON_SOURCES = 50;
export const PUBLIC_PAGE_SIZE = 20;
export const MAX_PUBLIC_PAGE_SIZE = 50;
export const MAX_MIRROR_PAGES = 20;
export const ADMIN_PAGE_SIZE = 20;
export const RANDOM_POOL_WINDOW = 100;

export type FriendCircleSourceStatus = "pending" | "ok" | "error";

export interface FriendCircleSourceDTO {
  id: number;
  name: string;
  siteUrl: string;
  feedUrl: string;
  avatarUrl: string;
  enabled: boolean;
  lastStatus: FriendCircleSourceStatus;
  lastError: string;
  lastFetchedAt: string | null;
  itemCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FriendCircleItemDTO {
  id: number;
  sourceId: number;
  sourceName: string;
  sourceSiteUrl: string;
  sourceAvatarUrl: string;
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  publishedAt: string;
  fetchedAt: string;
}

export interface ParsedFeedItem {
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  publishedAt: string;
}

export interface ParsedFeedResult {
  format: "rss" | "atom" | "json";
  items: ParsedFeedItem[];
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const CreateSourceSchema = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  siteUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  feedUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  avatarUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  enabled: v.optional(v.boolean()),
  syncNow: v.optional(v.boolean()),
});

export const UpdateSourceSchema = v.object({
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
  siteUrl: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500))),
  feedUrl: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500))),
  avatarUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  enabled: v.optional(v.boolean()),
});

export type CreateSourceInput = InferOutput<typeof CreateSourceSchema>;
export type UpdateSourceInput = InferOutput<typeof UpdateSourceSchema>;
