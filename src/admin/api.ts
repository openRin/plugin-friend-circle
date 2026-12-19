import { apiRequest, mutateJson } from "@openrin/admin-runtime";
import type { FriendCircleSourceDTO, PaginatedResult } from "../lib/types.ts";

const BASE = "/api/v1/admin/friend-circle";

export interface SourcePayload {
  name: string;
  siteUrl: string;
  feedUrl: string;
  avatarUrl?: string;
  enabled?: boolean;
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

export const friendCircleApi = {
  listSources(params: { page: number; pageSize: number; q?: string }): Promise<PaginatedResult<FriendCircleSourceDTO>> {
    const qs = new URLSearchParams({
      page: String(params.page),
      pageSize: String(params.pageSize),
    });
    if (params.q?.trim()) qs.set("q", params.q.trim());
    return apiRequest<PaginatedResult<FriendCircleSourceDTO>>(`${BASE}/sources?${qs.toString()}`, {
      method: "GET",
    });
  },

  createSource(input: SourcePayload): Promise<{ item: FriendCircleSourceDTO }> {
    return mutateJson<{ item: FriendCircleSourceDTO }>("POST", `${BASE}/sources`, input);
  },

  updateSource(id: number, input: Partial<SourcePayload>): Promise<{ item: FriendCircleSourceDTO }> {
    return mutateJson<{ item: FriendCircleSourceDTO }>("PUT", `${BASE}/sources/${id}`, input);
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

  importFromFriends(): Promise<ImportFriendsResponse> {
    return apiRequest<ImportFriendsResponse>(`${BASE}/import-from-friends`, { method: "POST" });
  },
};
