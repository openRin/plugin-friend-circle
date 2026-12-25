import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { toast } from "@openrin/ui";
import { ref } from "vue";
import type { FriendCircleSyncScheduleDTO } from "../lib/types.ts";
import { friendCircleApi, type SyncSchedulePayload } from "./api.ts";

const FALLBACK_SCHEDULE: FriendCircleSyncScheduleDTO = {
  mode: "interval",
  intervalHours: 1,
  dailyHour: 3,
  timezone: "UTC",
  lastScheduledSyncAt: null,
};

export function useSyncSchedule() {
  const { t } = useAdminI18n();

  const scheduleDialogOpen = ref(false);
  const scheduleLoading = ref(false);
  const scheduleSaving = ref(false);
  const scheduleLoadError = ref<string | null>(null);
  const schedule = ref<FriendCircleSyncScheduleDTO>({ ...FALLBACK_SCHEDULE });
  let loadSeq = 0;

  async function loadSchedule(): Promise<void> {
    const seq = ++loadSeq;
    scheduleLoadError.value = null;
    scheduleLoading.value = true;
    try {
      const res = await friendCircleApi.getSyncSchedule();
      if (seq !== loadSeq) return;
      schedule.value = res.schedule;
    } catch (err) {
      if (seq !== loadSeq) return;
      const fallbackMsg = t("friendCircle.scheduleLoadFailed");
      scheduleLoadError.value = err instanceof Error && err.message ? err.message : fallbackMsg;
      toastApiError(err, fallbackMsg);
    } finally {
      if (seq === loadSeq) {
        scheduleLoading.value = false;
      }
    }
  }

  async function openScheduleDialog(): Promise<void> {
    scheduleDialogOpen.value = true;
    await loadSchedule();
  }

  async function reloadSchedule(): Promise<void> {
    await loadSchedule();
  }

  async function saveSchedule(payload: SyncSchedulePayload): Promise<void> {
    if (scheduleSaving.value || scheduleLoading.value || scheduleLoadError.value) return;
    scheduleSaving.value = true;
    try {
      const res = await friendCircleApi.updateSyncSchedule(payload);
      schedule.value = res.schedule;
      toast.success(t("friendCircle.scheduleSaved"));
      scheduleDialogOpen.value = false;
    } catch (err) {
      toastApiError(err, t("friendCircle.syncScheduleTitle"));
    } finally {
      scheduleSaving.value = false;
    }
  }

  return {
    scheduleDialogOpen,
    scheduleLoading,
    scheduleSaving,
    scheduleLoadError,
    schedule,
    openScheduleDialog,
    reloadSchedule,
    saveSchedule,
  };
}
