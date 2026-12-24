import { apiRequest, mutateJson } from "@openrin/admin-runtime";
import type {
  FriendCircleChannelDTO,
  FriendCircleChannelLayout,
  FriendCircleItemDTO,
  FriendCircleItemStatus,
  FriendCircleModerationMode,
  FriendCircleSourceDTO,
  FriendCircleSyncIntervalHours,
  FriendCircleSyncMode,
  FriendCircleSyncScheduleDTO,
  PaginatedResult,
} from "../lib/types.ts";

const BASE = "/api/v1/admin/friend-circle";

export interface ChannelPayload {
  slug: string;
  routePath: string;
  title: string;
  layout?: FriendCircleChannelLayout;
  columns?: 1 | 2 | 3;
  cardTemplate?: string;
  mountShowcaseSlot?: boolean;
  showInNav?: boolean;
  enabled?: boolean;
  sortOrder?: number;
}

export interface SourcePayload {
  channelId?: number;
  name: string;
  siteUrl: string;
  feedUrl: string;
  avatarUrl?: string;
  enabled?: boolean;
  moderationMode?: FriendCircleModerationMode;
  pinned?: boolean;
  syncNow?: boolean;
}

export interface SyncSourceResponse {
  mode: "queued" | "inline";
  queued?: number;
  ok?: boolean;
  itemCount?: number;
  error?: string;
}

export interface SyncAllResponse {
  mode: "queued" | "unavailable";
  queued: number;
}

export interface ImportFriendsResponse {
  imported: number;
  skipped: number;
  tableFound: boolean;
}

export interface SyncSchedulePayload {
  mode: FriendCircleSyncMode;
  intervalHours?: FriendCircleSyncIntervalHours;
  dailyHour?: number;
}

export const friendCircleApi = {
  listChannels(): Promise<{ items: FriendCircleChannelDTO[] }> {
    return apiRequest<{ items: FriendCircleChannelDTO[] }>(`${BASE}/channels`, { method: "GET" });
  },

  createChannel(input: ChannelPayload): Promise<{ item: FriendCircleChannelDTO }> {
    return mutateJson<{ item: FriendCircleChannelDTO }>("POST", `${BASE}/channels`, input);
  },

  updateChannel(
    id: number,
    input: Partial<ChannelPayload>,
  ): Promise<{ item: FriendCircleChannelDTO }> {
    return mutateJson<{ item: FriendCircleChannelDTO }>("PATCH", `${BASE}/channels/${id}`, input);
  },

  deleteChannel(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`${BASE}/channels/${id}`, { method: "DELETE" });
  },

  listSources(params: {
    channelId?: number | null;
    page: number;
    pageSize: number;
    q?: string;
  }): Promise<PaginatedResult<FriendCircleSourceDTO>> {
    const qs = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
    });
    if (params.channelId) qs.set("channelId", String(params.channelId));
    if (params.q?.trim()) qs.set("q", params.q.trim());
    return apiRequest<PaginatedResult<FriendCircleSourceDTO>>(`${BASE}/sources?${qs.toString()}`, {
      method: "GET",
    });
  },

  createSource(input: SourcePayload): Promise<{ item: FriendCircleSourceDTO }> {
    return mutateJson<{ item: FriendCircleSourceDTO }>("POST", `${BASE}/sources`, input);
  },

  updateSource(
    id: number,
    input: Partial<SourcePayload>,
  ): Promise<{ item: FriendCircleSourceDTO }> {
    return mutateJson<{ item: FriendCircleSourceDTO }>("PATCH", `${BASE}/sources/${id}`, input);
  },

  deleteSource(id: number): Promise<{ ok: boolean }> {
    return apiRequest<{ ok: boolean }>(`${BASE}/sources/${id}`, { method: "DELETE" });
  },

  syncSource(id: number): Promise<SyncSourceResponse> {
    return apiRequest<SyncSourceResponse>(`${BASE}/sources/${id}/sync`, { method: "POST" });
  },

  syncAll(): Promise<SyncAllResponse> {
    return apiRequest<SyncAllResponse>(`${BASE}/sync-all`, { method: "POST" });
  },

  importFromFriends(channelId?: number): Promise<ImportFriendsResponse> {
    const qs = channelId ? `?channelId=${encodeURIComponent(String(channelId))}` : "";
    return apiRequest<ImportFriendsResponse>(`${BASE}/import-from-friends${qs}`, {
      method: "POST",
    });
  },

  listItems(params: {
    channelId?: number | null;
    sourceId?: number | null;
    status?: FriendCircleItemStatus | null;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<FriendCircleItemDTO>> {
    const qs = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
    });
    if (params.channelId) qs.set("channelId", String(params.channelId));
    if (params.sourceId) qs.set("sourceId", String(params.sourceId));
    if (params.status) qs.set("status", params.status);
    if (params.q?.trim()) qs.set("q", params.q.trim());
    return apiRequest<PaginatedResult<FriendCircleItemDTO>>(`${BASE}/items?${qs.toString()}`, {
      method: "GET",
    });
  },

  updateItemStatus(
    id: number,
    status: FriendCircleItemStatus,
  ): Promise<{ ok: boolean; updated: number; status: FriendCircleItemStatus }> {
    return mutateJson("PATCH", `${BASE}/items/${id}/status`, { status });
  },

  batchUpdateItemStatus(
    ids: number[],
    status: FriendCircleItemStatus,
  ): Promise<{ ok: boolean; updated: number; status: FriendCircleItemStatus }> {
    return mutateJson("POST", `${BASE}/items/batch-status`, { ids, status });
  },

  getSyncSchedule(): Promise<{ schedule: FriendCircleSyncScheduleDTO }> {
    return apiRequest<{ schedule: FriendCircleSyncScheduleDTO }>(`${BASE}/sync-schedule`, {
      method: "GET",
    });
  },

  updateSyncSchedule(
    input: SyncSchedulePayload,
  ): Promise<{ schedule: FriendCircleSyncScheduleDTO }> {
    return mutateJson<{ schedule: FriendCircleSyncScheduleDTO }>(
      "PATCH",
      `${BASE}/sync-schedule`,
      input,
    );
  },
};
