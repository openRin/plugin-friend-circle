<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import {
  RinButton,
  RinCheckbox,
  RinColumn,
  RinDialog,
  RinInput,
  RinRow,
  RinSelect,
} from "@openrin/ui";
import { computed, ref, watch } from "vue";
import type {
  FriendCircleChannelDTO,
  FriendCircleModerationMode,
  FriendCircleSourceDTO,
} from "../lib/types.ts";
import type { SourcePayload } from "./api.ts";

const props = defineProps<{
  open: boolean;
  editing: FriendCircleSourceDTO | null;
  channels: readonly FriendCircleChannelDTO[];
  defaultChannelId: number;
  saving: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [payload: SourcePayload];
}>();

const { t } = useAdminI18n();

const channelId = ref(String(props.defaultChannelId));
const name = ref("");
const siteUrl = ref("");
const feedUrl = ref("");
const avatarUrl = ref("");
const moderationMode = ref<FriendCircleModerationMode>("auto");
const pinned = ref(false);
const enabled = ref(true);
const syncNow = ref(true);

const isEdit = computed(() => props.editing !== null);
const dialogTitle = computed(() =>
  isEdit.value ? t("friendCircle.editSource") : t("friendCircle.addSource"),
);

const channelOptions = computed(() =>
  props.channels.map((ch) => ({ value: String(ch.id), label: `${ch.title} (${ch.routePath})` })),
);

const moderationOptions = computed(() => [
  { value: "auto", label: t("friendCircle.modeAuto") },
  { value: "review", label: t("friendCircle.modeReview") },
]);

const canSubmit = computed(
  () =>
    !props.saving &&
    name.value.trim().length > 0 &&
    siteUrl.value.trim().length > 0 &&
    feedUrl.value.trim().length > 0,
);

watch(
  () => [props.open, props.editing, props.defaultChannelId] as const,
  ([isOpen, editing, defId]) => {
    if (!isOpen) return;
    channelId.value = String(editing?.channelId ?? defId);
    name.value = editing?.name ?? "";
    siteUrl.value = editing?.siteUrl ?? "";
    feedUrl.value = editing?.feedUrl ?? "";
    avatarUrl.value = editing?.avatarUrl ?? "";
    moderationMode.value = editing?.moderationMode ?? "auto";
    pinned.value = editing?.pinned ?? false;
    enabled.value = editing ? editing.enabled : true;
    syncNow.value = !editing;
  },
  { immediate: true },
);

function handleSubmit(): void {
  if (!canSubmit.value) return;
  const parsedChannel = Number(channelId.value);
  emit("submit", {
    channelId: Number.isInteger(parsedChannel) && parsedChannel > 0 ? parsedChannel : undefined,
    name: name.value.trim(),
    siteUrl: siteUrl.value.trim(),
    feedUrl: feedUrl.value.trim(),
    avatarUrl: avatarUrl.value.trim(),
    moderationMode: moderationMode.value,
    pinned: pinned.value,
    enabled: enabled.value,
    syncNow: isEdit.value ? undefined : syncNow.value,
  });
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="handleSubmit">
      <RinColumn :gap="3">
        <RinSelect
          v-if="channelOptions.length > 0"
          v-model="channelId"
          :options="channelOptions"
          :label="t('friendCircle.channelIdLabel')"
        />
        <RinInput
          v-model="name"
          :label="t('friendCircle.nameLabel')"
          :placeholder="t('friendCircle.namePlaceholder')"
        />
        <RinInput
          v-model="siteUrl"
          type="url"
          :label="t('friendCircle.siteUrlLabel')"
          :placeholder="t('friendCircle.siteUrlPlaceholder')"
        />
        <RinInput
          v-model="feedUrl"
          type="url"
          :label="t('friendCircle.feedUrlLabel')"
          :placeholder="t('friendCircle.feedUrlPlaceholder')"
        />
        <RinInput
          v-model="avatarUrl"
          inputmode="url"
          :label="t('friendCircle.avatarUrlLabel')"
          :placeholder="t('friendCircle.avatarUrlPlaceholder')"
        />
        <RinSelect
          :model-value="moderationMode"
          :options="moderationOptions"
          :label="t('friendCircle.moderationModeLabel')"
          @update:model-value="moderationMode = $event as FriendCircleModerationMode"
        />
        <RinCheckbox v-model="pinned" :label="t('friendCircle.pinnedLabel')" />
        <RinCheckbox v-model="enabled" :label="t('friendCircle.enabledLabel')" />
        <RinCheckbox
          v-if="!isEdit"
          v-model="syncNow"
          :label="t('friendCircle.syncOnSaveLabel')"
        />
        <RinRow justify="end" :gap="2">
          <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
            {{ t("friendCircle.cancel") }}
          </RinButton>
          <RinButton type="submit" variant="primary" :loading="props.saving" :disabled="!canSubmit">
            {{ t("friendCircle.save") }}
          </RinButton>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>
