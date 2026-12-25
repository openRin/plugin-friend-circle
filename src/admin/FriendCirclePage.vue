<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminPagination } from "@openrin/admin-ui";
import {
  RinButton,
  RinColumn,
  RinEmptyState,
  RinInput,
  RinRow,
  RinSegmented,
  RinSelect,
} from "@openrin/ui";
import { Clock, Copy, Download, Plus, RefreshCw, Settings2 } from "lucide-vue-next";
import { computed, defineAsyncComponent } from "vue";
import SourceRow from "./SourceRow.vue";
import { useFriendCircleAdmin } from "./use-friend-circle.ts";
import { useSyncSchedule } from "./use-sync-schedule.ts";

const SourceEditorDialog = defineAsyncComponent(() => import("./SourceEditorDialog.vue"));
const ChannelEditorDialog = defineAsyncComponent(() => import("./ChannelEditorDialog.vue"));
const ModerationItemsTab = defineAsyncComponent(() => import("./ModerationItemsTab.vue"));
const SyncScheduleDialog = defineAsyncComponent(() => import("./SyncScheduleDialog.vue"));

const {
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
  pageSize,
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
} = useFriendCircleAdmin();

const {
  scheduleDialogOpen,
  scheduleLoading,
  scheduleSaving,
  scheduleLoadError,
  schedule,
  openScheduleDialog,
  reloadSchedule,
  saveSchedule,
} = useSyncSchedule();

const channelOptions = computed(() =>
  channels.value.map((ch) => ({
    value: String(ch.id),
    label: `${ch.title} (${ch.routePath})`,
  })),
);

const tabOptions = computed(() => [
  {
    value: "sources",
    label: t("friendCircle.tabSources"),
    count: activeChannel.value?.sourceCount,
  },
  {
    value: "moderation",
    label: t("friendCircle.tabModeration"),
    count: activeChannel.value?.pendingCount || undefined,
  },
]);

useTopbarPublicLink(() => ({
  href: activeChannel.value?.routePath ?? "/circle",
  label: t("friendCircle.visitPage"),
  title: t("friendCircle.visitPage"),
  icon: "external-link",
}));
</script>

<template>
  <RinColumn :gap="4">
    <RinRow :gap="3" align="center" justify="between" wrap class="fc-channel-bar">
      <RinRow :gap="2" align="center" wrap class="fc-channel-picker">
        <div class="fc-channel-select">
          <RinSelect
            :model-value="String(activeChannelId)"
            :options="channelOptions"
            size="sm"
            :aria-label="t('friendCircle.channelSelectLabel')"
            @update:model-value="selectChannel"
          />
        </div>
        <RinButton variant="secondary" size="sm" :disabled="!activeChannel" @click="openEditChannel">
          <Settings2 :size="14" />
          <span>{{ t("friendCircle.manageChannel") }}</span>
        </RinButton>
        <RinButton variant="secondary" size="sm" @click="openNewChannel">
          <Plus :size="14" />
          <span>{{ t("friendCircle.newChannel") }}</span>
        </RinButton>
        <RinButton variant="ghost" size="sm" :disabled="!activeChannel" @click="copyApiUrl">
          <Copy :size="14" />
          <span>{{ t("friendCircle.copyApi") }}</span>
        </RinButton>
      </RinRow>

      <RinSegmented v-model="activeTab" :options="tabOptions" size="sm" role="tablist" />
    </RinRow>

    <template v-if="activeTab === 'sources'">
      <RinRow :gap="3" align="center" justify="between" wrap>
        <form class="fc-search-form" @submit.prevent="handleSearch">
          <RinInput
            v-model="query"
            type="search"
            :placeholder="t('friendCircle.searchPlaceholder')"
            :aria-label="t('friendCircle.searchPlaceholder')"
            @update:model-value="handleSearch"
          />
        </form>
        <RinRow :gap="2" align="center" wrap>
          <RinButton variant="secondary" size="sm" :disabled="importing || loading" @click="importFriends">
            <Download :size="14" />
            <span>{{ importing ? t("friendCircle.importing") : t("friendCircle.importFromFriends") }}</span>
          </RinButton>
          <RinButton variant="secondary" size="sm" @click="openScheduleDialog">
            <Clock :size="14" />
            <span>{{ t("friendCircle.syncSchedule") }}</span>
          </RinButton>
          <RinButton variant="secondary" size="sm" :disabled="syncingAll || loading || total === 0" @click="syncAll">
            <RefreshCw :size="14" />
            <span>{{ syncingAll ? t("friendCircle.syncing") : t("friendCircle.syncAll") }}</span>
          </RinButton>
          <RinButton variant="primary" size="sm" @click="openCreate">
            <Plus :size="14" />
            <span>{{ t("friendCircle.addSource") }}</span>
          </RinButton>
        </RinRow>
      </RinRow>

      <div class="fc-table-card">
        <div v-if="loading && !hasLoaded" class="fc-state-box">
          <span class="rin-text" data-size="sm" data-tone="muted">{{ t("friendCircle.loading") }}</span>
        </div>
        <RinEmptyState
          v-else-if="hasLoaded && items.length === 0"
          :title="t('friendCircle.emptyTitle')"
          :description="t('friendCircle.emptyDesc')"
        />
        <div v-else class="fc-table-scroll">
          <table class="fc-table">
            <thead>
              <tr>
                <th>{{ t("friendCircle.colSource") }}</th>
                <th>{{ t("friendCircle.colStatus") }}</th>
                <th class="fc-th-num">{{ t("friendCircle.colItems") }}</th>
                <th>{{ t("friendCircle.colLastFetched") }}</th>
                <th class="fc-th-actions">{{ t("friendCircle.colActions") }}</th>
              </tr>
            </thead>
            <tbody>
              <SourceRow
                v-for="src in items"
                :key="src.id"
                :source="src"
                :syncing="syncingIds.has(src.id)"
                @sync="syncOne"
                @edit="openEdit"
                @delete="removeSource"
              />
            </tbody>
          </table>
        </div>
      </div>

      <AdminPagination :page="page" :page-size="pageSize" :total="total" :loading="loading" @change="goToPage" />
    </template>

    <ModerationItemsTab
      v-else
      :channel-id="activeChannelId"
      @changed="refreshChannels"
    />

    <SourceEditorDialog
      v-if="dialogOpen"
      v-model:open="dialogOpen"
      :editing="editingSource"
      :channels="channels"
      :default-channel-id="activeChannelId"
      :saving="saving"
      @submit="saveSource"
    />

    <ChannelEditorDialog
      v-if="channelDialogOpen"
      v-model:open="channelDialogOpen"
      :editing="editingChannel"
      :saving="savingChannel"
      :can-delete="channels.length > 1"
      @submit="saveChannel"
      @delete="removeChannel"
    />

    <SyncScheduleDialog
      v-if="scheduleDialogOpen"
      v-model:open="scheduleDialogOpen"
      :schedule="schedule"
      :loading="scheduleLoading"
      :saving="scheduleSaving"
      :load-error="scheduleLoadError"
      @retry="reloadSchedule"
      @submit="saveSchedule"
    />
  </RinColumn>
</template>

<style scoped lang="less">
.fc-channel-select {
  min-width: 12rem;
  max-width: 16rem;
}

.fc-search-form {
  flex: 1 1 14rem;
  width: 100%;
  max-width: 18rem;
  min-width: 0;
}

.fc-table-card {
  border: 1px solid var(--rin-border);
  border-radius: var(--rin-radius-md, 0.75rem);
  background: var(--rin-surface);
  overflow: hidden;
}

.fc-table-scroll {
  overflow-x: auto;
}

.fc-table {
  width: 100%;
  border-collapse: collapse;

  thead th {
    padding: 0.65rem 1rem;
    border-bottom: 1px solid var(--rin-border);
    background: var(--rin-surface-subtle);
    color: var(--rin-text-muted);
    font-size: 0.75rem;
    font-weight: 600;
    text-align: left;
    white-space: nowrap;
  }

  .fc-th-num,
  .fc-th-actions {
    text-align: right;
  }
}

.fc-state-box {
  padding: 3rem 1.5rem;
  text-align: center;
}
</style>
