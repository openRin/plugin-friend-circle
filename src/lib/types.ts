import { type InferOutput, v } from "@openrin/contracts";
import type { ProductPlatformOs } from "./platform-icons.ts";

export type { ProductPlatformOs };

export const FRIEND_CIRCLE_PLUGIN_ID = "friend-circle";
export const FRIEND_CIRCLE_CACHE_SCOPE = "plugin:friend-circle";
export const FRIEND_CIRCLE_FETCH_TASK = "friend-circle:fetch-feed";
export const FRIEND_CIRCLE_CRON_ID = "friend-circle:scheduled-sync";
export const FRIEND_CIRCLE_ROUTES_SETTING_KEY = "friend_circle.routes";
export const FRIEND_CIRCLE_SHOWCASE_SETTING_KEY = "friend_circle.showcase_channels";
export const FRIEND_CIRCLE_SYNC_SCHEDULE_SETTING_KEY = "friend_circle.sync_schedule";

export const FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS = [1, 2, 4, 6, 12, 24] as const;
export type FriendCircleSyncMode = "off" | "interval" | "daily";
export type FriendCircleSyncIntervalHours = (typeof FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS)[number];

export interface FriendCircleSyncScheduleConfig {
  mode: FriendCircleSyncMode;
  intervalHours: FriendCircleSyncIntervalHours;
  dailyHour: number;
}

export interface FriendCircleSyncScheduleDTO extends FriendCircleSyncScheduleConfig {
  timezone: string;
  lastScheduledSyncAt: string | null;
}

export const DEFAULT_CHANNEL_ID = 1;
export const DEFAULT_CHANNEL_SLUG = "circle";
export const DEFAULT_CHANNEL_ROUTE_PATH = "/circle";

export const MAX_FEED_BYTES = 512 * 1024;
export const MAX_XML_STREAM_BYTES = 4 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 8000;
export const MAX_SUMMARY_LENGTH = 240;
export const MAX_ITEMS_PER_FETCH = 20;
export const MAX_ITEMS_PER_SOURCE = 30;
export const MAX_BLOCKED_TOMBSTONES_PER_SOURCE = 200;
export const MAX_CRON_SOURCES = 50;
export const PUBLIC_PAGE_SIZE = 20;
export const MAX_PUBLIC_PAGE_SIZE = 50;
export const MAX_MIRROR_PAGES = 20;
export const ADMIN_PAGE_SIZE = 20;
export const RANDOM_POOL_WINDOW = 100;
export const MAX_CARD_TEMPLATE_LENGTH = 4000;
export const MAX_PLATFORM_LINKS = 8;

export type FriendCircleSourceStatus = "pending" | "ok" | "error";
export type FriendCircleChannelLayout = "article" | "product" | "compact";
export type FriendCircleModerationMode = "auto" | "review";
export type FriendCircleItemStatus = "approved" | "pending" | "blocked";

export interface ProductPlatformLink {
  os: ProductPlatformOs;
  label: string;
  url: string;
}

export interface OpenRinProductMeta {
  tagline?: string;
  version?: string;
  icon?: string;
  platforms?: ProductPlatformLink[];
}

export interface FriendCircleChannelDTO {
  id: number;
  slug: string;
  routePath: string;
  title: string;
  layout: FriendCircleChannelLayout;
  columns: 1 | 2 | 3;
  cardTemplate: string;
  mountShowcaseSlot: boolean;
  showInNav: boolean;
  enabled: boolean;
  sortOrder: number;
  sourceCount: number;
  itemCount: number;
  pendingCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface FriendCircleShowcaseChannelEntry {
  slug: string;
  routePath: string;
  title: string;
  layout: FriendCircleChannelLayout;
  columns: 1 | 2 | 3;
}

export interface FriendCircleSourceDTO {
  id: number;
  channelId: number;
  name: string;
  siteUrl: string;
  feedUrl: string;
  avatarUrl: string;
  enabled: boolean;
  moderationMode: FriendCircleModerationMode;
  pinned: boolean;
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
  channelId?: number;
  sourceName: string;
  sourceSiteUrl: string;
  sourceAvatarUrl: string;
  sourcePinned?: boolean;
  guid: string;
  title: string;
  link: string;
  summary: string;
  author: string;
  status: FriendCircleItemStatus;
  meta: OpenRinProductMeta | null;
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
  meta: OpenRinProductMeta | null;
}

export interface ParsedFeedResult {
  format: "rss" | "atom" | "json";
  items: ParsedFeedItem[];
  truncated?: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export const ChannelLayoutSchema = v.picklist(["article", "product", "compact"]);
export const ModerationModeSchema = v.picklist(["auto", "review"]);
export const ItemStatusSchema = v.picklist(["approved", "pending", "blocked"]);
export const ChannelColumnsSchema = v.union([v.literal(1), v.literal(2), v.literal(3)]);

export const CreateChannelSchema = v.object({
  slug: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(48)),
  routePath: v.pipe(v.string(), v.trim(), v.minLength(2), v.maxLength(64)),
  title: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  layout: v.optional(ChannelLayoutSchema),
  columns: v.optional(ChannelColumnsSchema),
  cardTemplate: v.optional(v.pipe(v.string(), v.maxLength(MAX_CARD_TEMPLATE_LENGTH))),
  mountShowcaseSlot: v.optional(v.boolean()),
  showInNav: v.optional(v.boolean()),
  enabled: v.optional(v.boolean()),
  sortOrder: v.optional(v.pipe(v.number(), v.integer(), v.minValue(-1000), v.maxValue(1000))),
});

export const UpdateChannelSchema = v.object({
  slug: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(48))),
  routePath: v.optional(v.pipe(v.string(), v.trim(), v.minLength(2), v.maxLength(64))),
  title: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80))),
  layout: v.optional(ChannelLayoutSchema),
  columns: v.optional(ChannelColumnsSchema),
  cardTemplate: v.optional(v.pipe(v.string(), v.maxLength(MAX_CARD_TEMPLATE_LENGTH))),
  mountShowcaseSlot: v.optional(v.boolean()),
  showInNav: v.optional(v.boolean()),
  enabled: v.optional(v.boolean()),
  sortOrder: v.optional(v.pipe(v.number(), v.integer(), v.minValue(-1000), v.maxValue(1000))),
});

export const CreateSourceSchema = v.object({
  channelId: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120)),
  siteUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  feedUrl: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500)),
  avatarUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  enabled: v.optional(v.boolean()),
  moderationMode: v.optional(ModerationModeSchema),
  pinned: v.optional(v.boolean()),
  syncNow: v.optional(v.boolean()),
});

export const UpdateSourceSchema = v.object({
  channelId: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1))),
  name: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(120))),
  siteUrl: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500))),
  feedUrl: v.optional(v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(500))),
  avatarUrl: v.optional(v.pipe(v.string(), v.trim(), v.maxLength(500))),
  enabled: v.optional(v.boolean()),
  moderationMode: v.optional(ModerationModeSchema),
  pinned: v.optional(v.boolean()),
});

export const UpdateItemStatusSchema = v.object({
  status: ItemStatusSchema,
});

export const BatchUpdateItemStatusSchema = v.object({
  ids: v.pipe(
    v.array(v.pipe(v.number(), v.integer(), v.minValue(1))),
    v.minLength(1),
    v.maxLength(100),
  ),
  status: ItemStatusSchema,
});

export const SyncScheduleModeSchema = v.picklist(["off", "interval", "daily"]);
export const SyncScheduleIntervalSchema = v.union([
  v.literal(1),
  v.literal(2),
  v.literal(4),
  v.literal(6),
  v.literal(12),
  v.literal(24),
]);

export const UpdateSyncScheduleSchema = v.object({
  mode: SyncScheduleModeSchema,
  intervalHours: v.optional(SyncScheduleIntervalSchema),
  dailyHour: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(23))),
});

export type CreateChannelInput = InferOutput<typeof CreateChannelSchema>;
export type UpdateChannelInput = InferOutput<typeof UpdateChannelSchema>;
export type CreateSourceInput = InferOutput<typeof CreateSourceSchema>;
export type UpdateSourceInput = InferOutput<typeof UpdateSourceSchema>;
export type UpdateItemStatusInput = InferOutput<typeof UpdateItemStatusSchema>;
export type BatchUpdateItemStatusInput = InferOutput<typeof BatchUpdateItemStatusSchema>;
export type UpdateSyncScheduleInput = InferOutput<typeof UpdateSyncScheduleSchema>;
