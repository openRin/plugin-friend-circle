import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { confirmDialog, copyToClipboard, toast } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import {
  ADMIN_PAGE_SIZE,
  DEFAULT_CHANNEL_ID,
  type FriendCircleChannelDTO,
  type FriendCircleSourceDTO,
} from "../lib/types.ts";
import { type ChannelPayload, friendCircleApi, type SourcePayload } from "./api.ts";

export function useFriendCircleAdmin() {
  const { t } = useAdminI18n();

  const channels = ref<FriendCircleChannelDTO[]>([]);
  const activeChannelId = ref<number>(DEFAULT_CHANNEL_ID);
  const activeTab = ref<"sources" | "moderation">("sources");
  const channelDialogOpen = ref(false);
  const editingChannel = ref<FriendCircleChannelDTO | null>(null);
  const savingChannel = ref(false);

  const items = ref<FriendCircleSourceDTO[]>([]);
  const total = ref(0);
  const page = ref(1);
  const query = ref("");
  const loading = ref(false);
  const hasLoaded = ref(false);
  const syncingAll = ref(false);
  const importing = ref(false);
  const syncingIds = ref<Set<number>>(new Set());

  const dialogOpen = ref(false);
  const editingSource = ref<FriendCircleSourceDTO | null>(null);
  const saving = ref(false);

  const activeChannel = computed(
    () => channels.value.find((ch) => ch.id === activeChannelId.value) ?? channels.value[0] ?? null,
  );

  async function loadChannels(preferredId?: number): Promise<void> {
    try {
      const res = await friendCircleApi.listChannels();
      channels.value = res.items;
      const targetId = preferredId ?? activeChannelId.value;
      if (res.items.some((ch) => ch.id === targetId)) {
        activeChannelId.value = targetId;
      } else if (res.items[0]) {
        activeChannelId.value = res.items[0].id;
      }
    } catch (err) {
      toastApiError(err, t("friendCircle.loading"));
    }
  }

  async function loadSources(targetPage = page.value): Promise<void> {
    loading.value = true;
    try {
      const res = await friendCircleApi.listSources({
        channelId: activeChannelId.value,
        page: targetPage,
        pageSize: ADMIN_PAGE_SIZE,
        q: query.value,
      });
      items.value = res.items;
      total.value = res.total;
      page.value = res.page;
      hasLoaded.value = true;
    } catch (err) {
      toastApiError(err, t("friendCircle.loading"));
    } finally {
      loading.value = false;
    }
  }

  function selectChannel(idStr: string): void {
    const num = Number(idStr);
    if (!Number.isInteger(num) || num <= 0 || num === activeChannelId.value) return;
    activeChannelId.value = num;
    page.value = 1;
    void loadSources(1);
  }

  function openNewChannel(): void {
    editingChannel.value = null;
    channelDialogOpen.value = true;
  }

  function openEditChannel(): void {
    if (!activeChannel.value) return;
    editingChannel.value = activeChannel.value;
    channelDialogOpen.value = true;
  }

  async function saveChannel(payload: ChannelPayload): Promise<void> {
    if (savingChannel.value) return;
    savingChannel.value = true;
    try {
      let nextId = activeChannelId.value;
      if (editingChannel.value) {
        const res = await friendCircleApi.updateChannel(editingChannel.value.id, payload);
        nextId = res.item.id;
      } else {
        const res = await friendCircleApi.createChannel(payload);
        nextId = res.item.id;
      }
      toast.success(t("friendCircle.channelSaved"));
      channelDialogOpen.value = false;
      await loadChannels(nextId);
      await loadSources(1);
    } catch (err) {
      toastApiError(err, t("friendCircle.invalidUrl"));
    } finally {
      savingChannel.value = false;
    }
  }

  async function removeChannel(channel: FriendCircleChannelDTO): Promise<void> {
    const confirmed = await confirmDialog({
      title: t("friendCircle.deleteChannelTitle"),
      description: t("friendCircle.deleteChannelConfirm", { name: channel.title }),
      tone: "danger",
    });
    if (!confirmed) return;
    try {
      await friendCircleApi.deleteChannel(channel.id);
      toast.success(t("friendCircle.channelDeleted"));
      channelDialogOpen.value = false;
      await loadChannels();
      await loadSources(1);
    } catch (err) {
      toastApiError(err, t("friendCircle.delete"));
    }
  }

  async function copyApiUrl(): Promise<void> {
    const ch = activeChannel.value;
    const slug = ch?.slug ?? "circle";
    const url = `${window.location.origin}/api/v1/friend-circle/channels/${encodeURIComponent(slug)}/items`;
    const ok = await copyToClipboard(url);
    if (ok) toast.success(t("friendCircle.apiCopied"));
  }

  const handleSearch = () => void loadSources(1);
  const goToPage = (nextPage: number) => void loadSources(nextPage);
  const openCreate = () => {
    editingSource.value = null;
    dialogOpen.value = true;
  };
  const openEdit = (source: FriendCircleSourceDTO) => {
    editingSource.value = source;
    dialogOpen.value = true;
  };

  async function saveSource(payload: SourcePayload): Promise<void> {
    if (saving.value) return;
    saving.value = true;
    try {
      if (editingSource.value) {
        await friendCircleApi.updateSource(editingSource.value.id, payload);
      } else {
        await friendCircleApi.createSource({
          ...payload,
          channelId: payload.channelId ?? activeChannelId.value,
        });
      }
      toast.success(t("friendCircle.saved"));
      dialogOpen.value = false;
      await Promise.all([loadSources(editingSource.value ? page.value : 1), loadChannels()]);
    } catch (err) {
      toastApiError(err, t("friendCircle.invalidUrl"));
    } finally {
      saving.value = false;
    }
  }

  async function removeSource(source: FriendCircleSourceDTO): Promise<void> {
    const confirmed = await confirmDialog({
      title: t("friendCircle.deleteTitle"),
      description: t("friendCircle.deleteConfirm", { name: source.name }),
      tone: "danger",
    });
    if (!confirmed) return;
    try {
      await friendCircleApi.deleteSource(source.id);
      toast.success(t("friendCircle.deleted"));
      const nextPage = items.value.length === 1 && page.value > 1 ? page.value - 1 : page.value;
      await Promise.all([loadSources(nextPage), loadChannels()]);
    } catch (err) {
      toastApiError(err, t("friendCircle.delete"));
    }
  }

  async function syncOne(source: FriendCircleSourceDTO): Promise<void> {
    if (syncingIds.value.has(source.id)) return;
    syncingIds.value = new Set(syncingIds.value).add(source.id);
    try {
      const res = await friendCircleApi.syncSource(source.id);
      if (res.mode === "queued")
        toast.success(t("friendCircle.syncQueued", { count: res.queued ?? 1 }));
      else if (res.ok) toast.success(t("friendCircle.syncDone", { count: res.itemCount ?? 0 }));
      else toast.error(t("friendCircle.syncFailed", { error: res.error ?? "Unknown" }));
      await Promise.all([loadSources(page.value), loadChannels()]);
    } catch (err) {
      toastApiError(err, t("friendCircle.syncFailed", { error: "Unknown" }));
    } finally {
      const next = new Set(syncingIds.value);
      next.delete(source.id);
      syncingIds.value = next;
    }
  }

  async function syncAll(): Promise<void> {
    if (syncingAll.value) return;
    syncingAll.value = true;
    try {
      const res = await friendCircleApi.syncAll();
      toast.success(t("friendCircle.syncQueued", { count: res.queued }));
    } catch (err) {
      toastApiError(err, t("friendCircle.syncAll"));
    } finally {
      syncingAll.value = false;
    }
  }

  async function importFriends(): Promise<void> {
    if (importing.value) return;
    importing.value = true;
    try {
      const res = await friendCircleApi.importFromFriends(activeChannelId.value);
      if (!res.tableFound) {
        toast.info(t("friendCircle.importNoTable"));
        return;
      }
      toast.success(t("friendCircle.importDone", { imported: res.imported, skipped: res.skipped }));
      await Promise.all([loadSources(1), loadChannels()]);
    } catch (err) {
      toastApiError(err, t("friendCircle.importFromFriends"));
    } finally {
      importing.value = false;
    }
  }

  async function refreshChannels(): Promise<void> {
    await loadChannels();
    await loadSources(page.value);
  }

  onMounted(async () => {
    await loadChannels();
    await loadSources(1);
  });

  return {
    t,
    channels,
    activeChannelId,
    activeChannel,
    activeTab,
    channelDialogOpen,
    editingChannel,
    savingChannel,
    items,
    total,
    page,
    pageSize: ADMIN_PAGE_SIZE,
    query,
    loading,
    hasLoaded,
    syncingAll,
    importing,
    syncingIds,
    dialogOpen,
    editingSource,
    saving,
    selectChannel,
    openNewChannel,
    openEditChannel,
    saveChannel,
    removeChannel,
    copyApiUrl,
    refreshChannels,
    handleSearch,
    goToPage,
    openCreate,
    openEdit,
    saveSource,
    removeSource,
    syncOne,
    syncAll,
    importFriends,
  };
}
