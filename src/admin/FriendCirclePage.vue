<script setup lang="ts">
import { useTopbarPublicLink } from "@openrin/admin-runtime";
import { AdminPagination } from "@openrin/admin-ui";
import { RinButton, RinColumn, RinEmptyState, RinInput, RinRow } from "@openrin/ui";
import { Download, Plus, RefreshCw } from "lucide-vue-next";
import { defineAsyncComponent } from "vue";
import SourceRow from "./SourceRow.vue";
import { useFriendCircleAdmin } from "./use-friend-circle.ts";

const SourceEditorDialog = defineAsyncComponent(() => import("./SourceEditorDialog.vue"));

const {
  t,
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

useTopbarPublicLink(() => ({
  href: "/circle",
  label: t("friendCircle.visitPage"),
  title: t("friendCircle.visitPage"),
  icon: "external-link",
}));
</script>

<template>
  <RinColumn :gap="4">
    <RinRow :gap="3" align="center" justify="between" wrap>
      <form class="fc-search-form" @submit.prevent="handleSearch">
        <RinInput
          v-model="query"
          :placeholder="t('friendCircle.searchPlaceholder')"
          @update:model-value="handleSearch"
        />
      </form>
      <RinRow :gap="2" align="center" wrap>
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="importing || loading"
          @click="importFriends"
        >
          <Download :size="14" />
          <span>{{ importing ? t("friendCircle.importing") : t("friendCircle.importFromFriends") }}</span>
        </RinButton>
        <RinButton
          variant="secondary"
          size="sm"
          :disabled="syncingAll || loading || total === 0"
          @click="syncAll"
        >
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

    <AdminPagination
      :page="page"
      :page-size="pageSize"
      :total="total"
      :loading="loading"
      @change="goToPage"
    />

    <SourceEditorDialog
      v-if="dialogOpen"
      v-model:open="dialogOpen"
      :editing="editingSource"
      :saving="saving"
      @submit="saveSource"
    />
  </RinColumn>
</template>

<style scoped lang="less">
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

  .fc-th-num {
    text-align: right;
  }

  .fc-th-actions {
    text-align: right;
  }
}

.fc-state-box {
  padding: 3rem 1.5rem;
  text-align: center;
}
</style>
