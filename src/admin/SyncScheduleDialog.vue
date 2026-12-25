<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton, RinColumn, RinDialog, RinRow, RinSegmented, RinSelect } from "@openrin/ui";
import { computed, ref, watch } from "vue";
import {
  FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS,
  type FriendCircleSyncIntervalHours,
  type FriendCircleSyncMode,
  type FriendCircleSyncScheduleDTO,
} from "../lib/types.ts";
import type { SyncSchedulePayload } from "./api.ts";

const props = defineProps<{
  open: boolean;
  schedule: FriendCircleSyncScheduleDTO;
  loading: boolean;
  saving: boolean;
  loadError?: string | null;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [payload: SyncSchedulePayload];
  retry: [];
}>();

const { t } = useAdminI18n();

const mode = ref<FriendCircleSyncMode>(props.schedule.mode);
const intervalHours = ref(String(props.schedule.intervalHours));
const dailyHour = ref(String(props.schedule.dailyHour));

const controlsDisabled = computed(() => props.loading || props.saving || Boolean(props.loadError));

const safeDailyHour = computed(() => {
  const parsedHour = Number(dailyHour.value);
  return Number.isInteger(parsedHour) && parsedHour >= 0 && parsedHour <= 23 ? parsedHour : 3;
});

const isDirty = computed(
  () =>
    mode.value !== props.schedule.mode ||
    (mode.value === "interval" &&
      parseIntervalHours(intervalHours.value) !== props.schedule.intervalHours) ||
    (mode.value === "daily" && safeDailyHour.value !== props.schedule.dailyHour),
);

const modeOptions = computed(() => [
  {
    value: "interval",
    label: t("friendCircle.syncModeInterval"),
    disabled: controlsDisabled.value,
  },
  { value: "daily", label: t("friendCircle.syncModeDaily"), disabled: controlsDisabled.value },
  { value: "off", label: t("friendCircle.syncModeOff"), disabled: controlsDisabled.value },
]);

const intervalOptions = computed(() =>
  FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS.map((hours) => ({
    value: String(hours),
    label: t("friendCircle.syncIntervalOption", { n: hours }),
  })),
);

const hourOptions = computed(() =>
  Array.from({ length: 24 }, (_, h) => ({
    value: String(h),
    label: `${String(h).padStart(2, "0")}:00`,
  })),
);

const formattedLastSync = computed(() => {
  const raw = props.schedule.lastScheduledSyncAt;
  if (!raw) return t("friendCircle.neverSynced");
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return t("friendCircle.neverSynced");
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: props.schedule.timezone || "UTC",
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
});

watch(
  () => [props.open, props.schedule] as const,
  ([isOpen, nextSchedule]) => {
    if (!isOpen) return;
    mode.value = nextSchedule.mode;
    intervalHours.value = String(nextSchedule.intervalHours);
    dailyHour.value = String(nextSchedule.dailyHour);
  },
  { immediate: true },
);

function parseIntervalHours(raw: string): FriendCircleSyncIntervalHours {
  const num = Number(raw);
  if ((FRIEND_CIRCLE_SYNC_INTERVAL_OPTIONS as readonly number[]).includes(num)) {
    return num as FriendCircleSyncIntervalHours;
  }
  return 1;
}

function handleSubmit(): void {
  if (controlsDisabled.value || !isDirty.value) return;
  emit("submit", {
    mode: mode.value,
    intervalHours: parseIntervalHours(intervalHours.value),
    dailyHour: safeDailyHour.value,
  });
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="t('friendCircle.syncScheduleTitle')"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="handleSubmit">
      <RinColumn :gap="4">
        <div v-if="props.loadError" class="fc-schedule-error" role="alert">
          <RinRow justify="between" align="center" :gap="3" wrap>
            <span class="rin-text fc-schedule-error-text" data-size="sm">
              {{ props.loadError }}
            </span>
            <RinButton
              type="button"
              variant="secondary"
              size="sm"
              :disabled="props.loading"
              @click="emit('retry')"
            >
              {{ t("friendCircle.retry") }}
            </RinButton>
          </RinRow>
        </div>

        <RinColumn :gap="2">
          <span class="rin-text" data-size="xs" data-weight="semibold">
            {{ t("friendCircle.syncModeLabel") }}
          </span>
          <RinSegmented
            :model-value="mode"
            :options="modeOptions"
            size="sm"
            role="group"
            :aria-label="t('friendCircle.syncModeLabel')"
            @update:model-value="mode = $event as FriendCircleSyncMode"
          />
        </RinColumn>

        <RinSelect
          v-if="mode === 'interval'"
          v-model="intervalHours"
          :options="intervalOptions"
          :label="t('friendCircle.syncIntervalLabel')"
          :disabled="controlsDisabled"
        />

        <RinColumn v-else-if="mode === 'daily'" :gap="1">
          <RinSelect
            v-model="dailyHour"
            :options="hourOptions"
            :label="t('friendCircle.syncDailyHourLabel')"
            :disabled="controlsDisabled"
          />
          <span class="rin-text" data-size="xs" data-tone="muted">
            {{ t("friendCircle.syncTimezoneHint", { tz: props.schedule.timezone }) }}
          </span>
        </RinColumn>

        <p v-else class="rin-text fc-schedule-off-hint" data-size="sm" data-tone="muted">
          {{ t("friendCircle.syncOffHint") }}
        </p>

        <div class="fc-schedule-meta">
          <RinColumn :gap="1">
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("friendCircle.syncLastScheduled", { time: formattedLastSync }) }}
            </span>
            <span class="rin-text" data-size="xs" data-tone="muted">
              {{ t("friendCircle.syncGlobalCronHint") }}
            </span>
          </RinColumn>
        </div>

        <RinRow justify="end" :gap="2" wrap>
          <RinButton
            type="button"
            variant="secondary"
            size="sm"
            :disabled="props.saving"
            @click="emit('update:open', false)"
          >
            {{ t("friendCircle.cancel") }}
          </RinButton>
          <RinButton
            type="submit"
            variant="primary"
            size="sm"
            :loading="props.saving"
            :disabled="controlsDisabled || !isDirty"
          >
            {{ t("friendCircle.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>

<style scoped lang="less">
.fc-schedule-off-hint {
  margin: 0;
  line-height: 1.5;
}

.fc-schedule-error {
  padding: 0.75rem 0.875rem;
  border: 1px solid color-mix(in srgb, var(--rin-danger) 30%, var(--rin-border));
  border-radius: var(--rin-radius-md, 0.75rem);
  background: color-mix(in srgb, var(--rin-danger) 8%, var(--rin-surface));
}

.fc-schedule-error-text {
  color: color-mix(in srgb, var(--rin-danger) 80%, var(--rin-text));
  min-width: 0;
  flex: 1 1 12rem;
}

.fc-schedule-meta {
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md, 0.75rem);
  background: var(--rin-surface-subtle);
}
</style>
