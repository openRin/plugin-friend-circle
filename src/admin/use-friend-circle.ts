import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { confirmDialog, toast } from "@openrin/ui";
import { onMounted, ref } from "vue";
import { ADMIN_PAGE_SIZE, type FriendCircleSourceDTO } from "../lib/types.ts";
import { friendCircleApi, type SourcePayload } from "./api.ts";

export function useFriendCircleAdmin() {
  const { t } = useAdminI18n();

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

  async function loadSources(targetPage = page.value): Promise<void> {
    loading.value = true;
    try {
      const res = await friendCircleApi.listSources({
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

  function handleSearch(): void {
    void loadSources(1);
  }

  function goToPage(nextPage: number): void {
    void loadSources(nextPage);
  }

  function openCreate(): void {
    editingSource.value = null;
    dialogOpen.value = true;
  }

  function openEdit(source: FriendCircleSourceDTO): void {
    editingSource.value = source;
    dialogOpen.value = true;
  }

  async function saveSource(payload: SourcePayload): Promise<void> {
    if (saving.value) return;
    saving.value = true;
    try {
      if (editingSource.value) {
        await friendCircleApi.updateSource(editingSource.value.id, payload);
      } else {
        await friendCircleApi.createSource(payload);
      }
      toast.success(t("friendCircle.saved"));
      dialogOpen.value = false;
      await loadSources(editingSource.value ? page.value : 1);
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
      await loadSources(nextPage);
    } catch (err) {
      toastApiError(err, t("friendCircle.delete"));
    }
  }

  async function syncOne(source: FriendCircleSourceDTO): Promise<void> {
    if (syncingIds.value.has(source.id)) return;
    syncingIds.value = new Set(syncingIds.value).add(source.id);
    try {
      const res = await friendCircleApi.syncSource(source.id);
      if (res.mode === "queued") {
        toast.success(t("friendCircle.syncQueued", { count: res.queued ?? 1 }));
      } else if (res.ok) {
        toast.success(t("friendCircle.syncDone", { count: res.itemCount ?? 0 }));
      } else {
        toast.error(t("friendCircle.syncFailed", { error: res.error ?? "Unknown" }));
      }
      await loadSources(page.value);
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
      const res = await friendCircleApi.importFromFriends();
      if (!res.tableFound) {
        toast.info(t("friendCircle.importNoTable"));
        return;
      }
      toast.success(
        t("friendCircle.importDone", {
          imported: res.imported,
          skipped: res.skipped,
        }),
      );
      await loadSources(1);
    } catch (err) {
      toastApiError(err, t("friendCircle.importFromFriends"));
    } finally {
      importing.value = false;
    }
  }

  onMounted(() => {
    void loadSources(1);
  });

  return {
    t,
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
