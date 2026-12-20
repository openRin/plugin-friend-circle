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
  RinTextarea,
} from "@openrin/ui";
import { Trash2 } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import type { FriendCircleChannelDTO, FriendCircleChannelLayout } from "../lib/types.ts";
import type { ChannelPayload } from "./api.ts";

const props = defineProps<{
  open: boolean;
  editing: FriendCircleChannelDTO | null;
  saving: boolean;
  canDelete: boolean;
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  submit: [payload: ChannelPayload];
  delete: [channel: FriendCircleChannelDTO];
}>();

const { t } = useAdminI18n();

const slug = ref("");
const routePath = ref("");
const title = ref("");
const layout = ref<FriendCircleChannelLayout>("article");
const columns = ref("1");
const cardTemplate = ref("");
const mountShowcaseSlot = ref(false);
const showInNav = ref(true);
const enabled = ref(true);

const isEdit = computed(() => props.editing !== null);
const dialogTitle = computed(() =>
  isEdit.value ? t("friendCircle.editChannel") : t("friendCircle.newChannel"),
);

const layoutOptions = computed(() => [
  { value: "article", label: t("friendCircle.layoutArticle") },
  { value: "product", label: t("friendCircle.layoutProduct") },
  { value: "compact", label: t("friendCircle.layoutCompact") },
]);

const columnOptions = computed(() => [
  { value: "1", label: t("friendCircle.columnsUnit", { n: 1 }) },
  { value: "2", label: t("friendCircle.columnsUnit", { n: 2 }) },
  { value: "3", label: t("friendCircle.columnsUnit", { n: 3 }) },
]);

const canSubmit = computed(
  () =>
    !props.saving &&
    slug.value.trim().length > 0 &&
    routePath.value.trim().length > 0 &&
    title.value.trim().length > 0,
);

watch(
  () => [props.open, props.editing] as const,
  ([isOpen, editing]) => {
    if (!isOpen) return;
    slug.value = editing?.slug ?? "";
    routePath.value = editing?.routePath ?? "";
    title.value = editing?.title ?? "";
    layout.value = editing?.layout ?? "article";
    columns.value = String(editing?.columns ?? 1);
    cardTemplate.value = editing?.cardTemplate ?? "";
    mountShowcaseSlot.value = editing?.mountShowcaseSlot ?? false;
    showInNav.value = editing ? editing.showInNav : true;
    enabled.value = editing ? editing.enabled : true;
  },
  { immediate: true },
);

function handleSubmit(): void {
  if (!canSubmit.value) return;
  const colNum = Number(columns.value);
  const safeCols: 1 | 2 | 3 = colNum === 2 ? 2 : colNum === 3 ? 3 : 1;
  emit("submit", {
    slug: slug.value.trim(),
    routePath: routePath.value.trim(),
    title: title.value.trim(),
    layout: layout.value,
    columns: safeCols,
    cardTemplate: cardTemplate.value,
    mountShowcaseSlot: mountShowcaseSlot.value,
    showInNav: showInNav.value,
    enabled: enabled.value,
  });
}
</script>

<template>
  <RinDialog
    :open="props.open"
    :title="dialogTitle"
    size="md"
    @update:open="emit('update:open', $event)"
  >
    <form @submit.prevent="handleSubmit">
      <RinColumn :gap="3">
        <RinInput
          v-model="title"
          :label="t('friendCircle.channelTitleLabel')"
          :placeholder="t('friendCircle.channelTitlePlaceholder')"
        />
        <div class="fc-two-col">
          <RinInput
            v-model="slug"
            :label="t('friendCircle.channelSlugLabel')"
            :placeholder="t('friendCircle.channelSlugPlaceholder')"
          />
          <RinInput
            v-model="routePath"
            :label="t('friendCircle.channelRouteLabel')"
            :placeholder="t('friendCircle.channelRoutePlaceholder')"
          />
        </div>
        <div class="fc-two-col">
          <RinSelect
            :model-value="layout"
            :options="layoutOptions"
            :label="t('friendCircle.channelLayoutLabel')"
            @update:model-value="layout = $event as FriendCircleChannelLayout"
          />
          <RinSelect
            v-model="columns"
            :options="columnOptions"
            :label="t('friendCircle.channelColumnsLabel')"
          />
        </div>
        <RinTextarea
          v-model="cardTemplate"
          :rows="4"
          :label="t('friendCircle.cardTemplateLabel')"
          :placeholder="t('friendCircle.cardTemplatePlaceholder')"
        />
        <p class="fc-hint">{{ t("friendCircle.cardTemplateHint") }}</p>

        <RinColumn :gap="2">
          <RinCheckbox v-model="enabled" :label="t('friendCircle.channelEnabledLabel')" />
          <RinCheckbox v-model="showInNav" :label="t('friendCircle.showInNavLabel')" />
          <RinCheckbox
            v-model="mountShowcaseSlot"
            :label="t('friendCircle.mountShowcaseSlotLabel')"
          />
        </RinColumn>

        <RinRow justify="between" align="center" :gap="2">
          <RinButton
            v-if="isEdit && props.canDelete && props.editing"
            type="button"
            variant="danger"
            size="sm"
            :disabled="props.saving"
            @click="emit('delete', props.editing)"
          >
            <Trash2 :size="14" />
            <span>{{ t("friendCircle.delete") }}</span>
          </RinButton>
          <span v-else />
          <RinRow :gap="2">
            <RinButton type="button" variant="secondary" @click="emit('update:open', false)">
              {{ t("friendCircle.cancel") }}
            </RinButton>
            <RinButton type="submit" variant="primary" :loading="props.saving" :disabled="!canSubmit">
              {{ t("friendCircle.save") }}
            </RinButton>
          </RinRow>
        </RinRow>
      </RinColumn>
    </form>
  </RinDialog>
</template>

<style scoped lang="less">
.fc-two-col {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
}

@media (max-width: 560px) {
  .fc-two-col {
    grid-template-columns: 1fr;
  }
}

.fc-hint {
  margin: -0.25rem 0 0;
  font-size: 0.75rem;
  line-height: 1.5;
  color: var(--rin-text-muted);
}
</style>
