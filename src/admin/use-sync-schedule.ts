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
  const schedule = ref<FriendCircleSyncScheduleDTO>({ ...FALLBACK_SCHEDULE });

  async function openScheduleDialog(): Promise<void> {
    scheduleDialogOpen.value = true;
    scheduleLoading.value = true;
    try {
      const res = await friendCircleApi.getSyncSchedule();
      schedule.value = res.schedule;
    } catch (err) {
      toastApiError(err, t("friendCircle.loading"));
    } finally {
      scheduleLoading.value = false;
    }
  }

  async function saveSchedule(payload: SyncSchedulePayload): Promise<void> {
    if (scheduleSaving.value) return;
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
    schedule,
    openScheduleDialog,
    saveSchedule,
  };
}
