<script setup lang="ts">
import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import { AdminPagination } from "@openrin/admin-ui";
import {
  RinBadge,
  RinButton,
  RinCheckbox,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
  RinSegmented,
  toast,
} from "@openrin/ui";
import { Ban, Check, RotateCcw } from "lucide-vue-next";
import { computed, ref, watch } from "vue";
import {
  ADMIN_PAGE_SIZE,
  type FriendCircleItemDTO,
  type FriendCircleItemStatus,
} from "../lib/types.ts";
import { friendCircleApi } from "./api.ts";

const props = defineProps<{
  channelId: number;
}>();

const emit = defineEmits<{
  changed: [];
}>();

const { t } = useAdminI18n();

const statusFilter = ref<"all" | FriendCircleItemStatus>("all");
const query = ref("");
const items = ref<FriendCircleItemDTO[]>([]);
const total = ref(0);
const page = ref(1);
const loading = ref(false);
const hasLoaded = ref(false);
const selectedIds = ref<Set<number>>(new Set());
const mutating = ref(false);

const filterOptions = computed(() => [
  { value: "all", label: t("friendCircle.filterAll") },
  { value: "pending", label: t("friendCircle.filterPending") },
  { value: "approved", label: t("friendCircle.filterApproved") },
  { value: "blocked", label: t("friendCircle.filterBlocked") },
]);

const allSelected = computed(
  () => items.value.length > 0 && items.value.every((it) => selectedIds.value.has(it.id)),
);
const selectedCount = computed(() => selectedIds.value.size);

async function loadItems(targetPage = page.value): Promise<void> {
  loading.value = true;
  try {
    const res = await friendCircleApi.listItems({
      channelId: props.channelId,
      status: statusFilter.value === "all" ? null : statusFilter.value,
      q: query.value,
      page: targetPage,
      pageSize: ADMIN_PAGE_SIZE,
    });
    items.value = res.items;
    total.value = res.total;
    page.value = res.page;
    selectedIds.value = new Set();
    hasLoaded.value = true;
  } catch (err) {
    toastApiError(err, t("friendCircle.loading"));
  } finally {
    loading.value = false;
  }
}

watch(
  () => [props.channelId, statusFilter.value] as const,
  () => void loadItems(1),
  { immediate: true },
);

function toggleAll(checked: boolean): void {
  selectedIds.value = checked ? new Set(items.value.map((i) => i.id)) : new Set();
}

function toggleOne(id: number, checked: boolean): void {
  const next = new Set(selectedIds.value);
  if (checked) next.add(id);
  else next.delete(id);
  selectedIds.value = next;
}

async function setStatusSingle(
  item: FriendCircleItemDTO,
  status: FriendCircleItemStatus,
): Promise<void> {
  if (mutating.value) return;
  mutating.value = true;
  try {
    await friendCircleApi.updateItemStatus(item.id, status);
    toast.success(t("friendCircle.moderationUpdated", { count: 1 }));
    await loadItems(page.value);
    emit("changed");
  } catch (err) {
    toastApiError(err, t("friendCircle.tabModeration"));
  } finally {
    mutating.value = false;
  }
}

async function setStatusBatch(status: FriendCircleItemStatus): Promise<void> {
  if (mutating.value || selectedIds.value.size === 0) return;
  mutating.value = true;
  try {
    const ids = [...selectedIds.value];
    const res = await friendCircleApi.batchUpdateItemStatus(ids, status);
    toast.success(t("friendCircle.moderationUpdated", { count: res.updated }));
    await loadItems(page.value);
    emit("changed");
  } catch (err) {
    toastApiError(err, t("friendCircle.tabModeration"));
  } finally {
    mutating.value = false;
  }
}

const badgeTone = (status: FriendCircleItemStatus) =>
  status === "approved" ? "success" : status === "blocked" ? "danger" : "warning";

const badgeLabel = (status: FriendCircleItemStatus) =>
  status === "approved"
    ? t("friendCircle.filterApproved")
    : status === "blocked"
      ? t("friendCircle.filterBlocked")
      : t("friendCircle.filterPending");

const fmtDate = (iso: string) => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso.slice(0, 10) : new Date(ms).toISOString().slice(0, 10);
};
</script>

<template>
  <RinColumn :gap="4">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <RinSegmented v-model="statusFilter" :options="filterOptions" size="sm" role="tablist" />
      <RinRow :gap="2" align="center" wrap>
        <form class="fc-search-form" @submit.prevent="loadItems(1)">
          <RinInput
            v-model="query"
            type="search"
            :placeholder="t('friendCircle.searchItemsPlaceholder')"
            :aria-label="t('friendCircle.searchItemsPlaceholder')"
            @update:model-value="loadItems(1)"
          />
        </form>
        <template v-if="selectedCount > 0">
          <RinButton variant="secondary" size="sm" :disabled="mutating" @click="setStatusBatch('approved')">
            <Check :size="14" />
            <span>{{ t("friendCircle.batchApprove", { count: selectedCount }) }}</span>
          </RinButton>
          <RinButton variant="danger" size="sm" :disabled="mutating" @click="setStatusBatch('blocked')">
            <Ban :size="14" />
            <span>{{ t("friendCircle.batchBlock", { count: selectedCount }) }}</span>
          </RinButton>
        </template>
      </RinRow>
    </RinRow>

    <div class="fc-table-card">
      <div v-if="loading && !hasLoaded" class="fc-state-box">
        <span class="rin-text" data-size="sm" data-tone="muted">{{ t("friendCircle.loading") }}</span>
      </div>
      <RinEmptyState
        v-else-if="hasLoaded && items.length === 0"
        :title="t('friendCircle.itemsEmptyTitle')"
        :description="t('friendCircle.itemsEmptyDesc')"
      />
      <div v-else class="fc-table-scroll">
        <table class="fc-table">
          <thead>
            <tr>
              <th class="fc-th-check">
                <RinCheckbox
                  :model-value="allSelected"
                  :aria-label="t('friendCircle.selectAll')"
                  @update:model-value="toggleAll"
                />
              </th>
              <th>{{ t("friendCircle.colItem") }}</th>
              <th>{{ t("friendCircle.colSource") }}</th>
              <th>{{ t("friendCircle.colStatus") }}</th>
              <th>{{ t("friendCircle.colPublished") }}</th>
              <th class="fc-th-actions">{{ t("friendCircle.colActions") }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="item in items" :key="item.id" class="fc-row">
              <td class="fc-cell-check">
                <RinCheckbox
                  :model-value="selectedIds.has(item.id)"
                  @update:model-value="toggleOne(item.id, $event)"
                />
              </td>
              <td class="fc-cell-item">
                <a :href="item.link" target="_blank" rel="noopener noreferrer" class="fc-item-link">
                  {{ item.title }}
                </a>
              </td>
              <td class="fc-cell-source">{{ item.sourceName }}</td>
              <td class="fc-cell-status">
                <RinBadge :tone="badgeTone(item.status)">{{ badgeLabel(item.status) }}</RinBadge>
              </td>
              <td class="fc-cell-date">{{ fmtDate(item.publishedAt) }}</td>
              <td class="fc-cell-actions">
                <RinRow :gap="1" justify="end" align="center">
                  <RinButton
                    v-if="item.status !== 'approved'"
                    variant="ghost"
                    size="sm"
                    :disabled="mutating"
                    :title="item.status === 'blocked' ? t('friendCircle.restore') : t('friendCircle.approve')"
                    @click="setStatusSingle(item, 'approved')"
                  >
                    <RotateCcw v-if="item.status === 'blocked'" :size="14" />
                    <Check v-else :size="14" />
                  </RinButton>
                  <RinButton
                    v-if="item.status !== 'blocked'"
                    variant="ghost"
                    size="sm"
                    :disabled="mutating"
                    :title="t('friendCircle.block')"
                    @click="setStatusSingle(item, 'blocked')"
                  >
                    <Ban :size="14" />
                  </RinButton>
                </RinRow>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <AdminPagination :page="page" :page-size="ADMIN_PAGE_SIZE" :total="total" :loading="loading" @change="loadItems" />
  </RinColumn>
</template>

<style scoped lang="less">
.fc-search-form { flex: 1 1 14rem; width: 100%; max-width: 18rem; min-width: 0; }
.fc-table-card { border: 1px solid var(--rin-border); border-radius: var(--rin-radius-md, 0.75rem); background: var(--rin-surface); overflow: hidden; }
.fc-table-scroll { overflow-x: auto; }
.fc-table {
  width: 100%; border-collapse: collapse;
  thead th { padding: 0.65rem 1rem; border-bottom: 1px solid var(--rin-border); background: var(--rin-surface-subtle); color: var(--rin-text-muted); font-size: 0.75rem; font-weight: 600; text-align: left; white-space: nowrap; }
  .fc-th-actions { text-align: right; }
  .fc-th-check { width: 2.5rem; }
}
.fc-row {
  border-bottom: 1px solid var(--rin-border);
  &:last-child { border-bottom: 0; }
  td { padding: 0.65rem 1rem; vertical-align: middle; }
}
.fc-cell-item { min-width: 12rem; max-width: 24rem; }
.fc-item-link { color: var(--rin-text); font-size: 0.875rem; font-weight: 500; text-decoration: none; display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; &:hover { color: var(--rin-accent); } }
.fc-cell-source, .fc-cell-status, .fc-cell-date, .fc-cell-actions { white-space: nowrap; font-size: 0.8125rem; }
.fc-cell-source, .fc-cell-date { color: var(--rin-text-muted); font-variant-numeric: tabular-nums; }
.fc-state-box { padding: 3rem 1.5rem; text-align: center; }
</style>
