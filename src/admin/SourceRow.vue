<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinRow } from "@openrin/ui";
import { Pencil, RefreshCw, Trash2 } from "lucide-vue-next";
import { computed } from "vue";
import type { FriendCircleSourceDTO } from "../lib/types.ts";

const props = defineProps<{
  source: FriendCircleSourceDTO;
  syncing: boolean;
}>();

const emit = defineEmits<{
  sync: [source: FriendCircleSourceDTO];
  edit: [source: FriendCircleSourceDTO];
  delete: [source: FriendCircleSourceDTO];
}>();

const { t } = useAdminI18n();

const statusTone = computed(() => {
  if (!props.source.enabled) return "muted";
  if (props.source.lastStatus === "ok") return "success";
  if (props.source.lastStatus === "error") return "warning";
  return "muted";
});

const statusLabel = computed(() => {
  if (!props.source.enabled) return t("friendCircle.disabledBadge");
  if (props.source.lastStatus === "ok") return t("friendCircle.statusOk");
  if (props.source.lastStatus === "error") return t("friendCircle.statusError");
  return t("friendCircle.statusPending");
});

const formattedDate = computed(() => {
  if (!props.source.lastFetchedAt) return t("friendCircle.neverSynced");
  const ms = Date.parse(props.source.lastFetchedAt);
  if (Number.isNaN(ms)) return props.source.lastFetchedAt;
  return new Date(ms).toLocaleString();
});
</script>

<template>
  <tr class="fc-row">
    <td class="fc-cell-source">
      <div class="fc-source-main">
        <a
          :href="props.source.siteUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="fc-source-name"
        >
          {{ props.source.name }}
        </a>
        <span class="fc-source-feed">{{ props.source.feedUrl }}</span>
      </div>
    </td>
    <td class="fc-cell-status">
      <RinBadge
        :tone="statusTone"
        :title="props.source.lastStatus === 'error' ? props.source.lastError : undefined"
      >
        <span
          class="fc-status-dot"
          :data-status="props.source.enabled ? props.source.lastStatus : 'disabled'"
        />
        <span>{{ statusLabel }}</span>
      </RinBadge>
    </td>
    <td class="fc-cell-num">{{ props.source.itemCount }}</td>
    <td class="fc-cell-date">{{ formattedDate }}</td>
    <td class="fc-cell-actions">
      <RinRow :gap="1" justify="end" align="center">
        <RinButton
          variant="ghost"
          size="sm"
          :disabled="props.syncing"
          :title="t('friendCircle.syncNow')"
          :aria-label="t('friendCircle.syncNow')"
          @click="emit('sync', props.source)"
        >
          <RefreshCw :size="14" :class="{ 'fc-spin': props.syncing }" />
        </RinButton>
        <RinButton
          variant="ghost"
          size="sm"
          :title="t('friendCircle.edit')"
          :aria-label="t('friendCircle.edit')"
          @click="emit('edit', props.source)"
        >
          <Pencil :size="14" />
        </RinButton>
        <RinButton
          variant="ghost"
          size="sm"
          :title="t('friendCircle.delete')"
          :aria-label="t('friendCircle.delete')"
          @click="emit('delete', props.source)"
        >
          <Trash2 :size="14" />
        </RinButton>
      </RinRow>
    </td>
  </tr>
</template>

<style scoped lang="less">
.fc-row {
  border-bottom: 1px solid var(--rin-border);

  &:last-child {
    border-bottom: 0;
  }

  td {
    padding: 0.75rem 1rem;
    vertical-align: middle;
  }
}

.fc-cell-source {
  min-width: 12rem;
  max-width: 24rem;
}

.fc-source-main {
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
  min-width: 0;
}

.fc-source-name {
  color: var(--rin-text);
  font-weight: 500;
  font-size: 0.875rem;
  text-decoration: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover {
    color: var(--rin-accent);
  }
}

.fc-source-feed {
  color: var(--rin-text-muted);
  font-size: 0.75rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fc-cell-status,
.fc-cell-num,
.fc-cell-date,
.fc-cell-actions {
  white-space: nowrap;
}

.fc-cell-num {
  font-size: 0.8125rem;
  color: var(--rin-text);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.fc-cell-date {
  font-size: 0.75rem;
  color: var(--rin-text-muted);
  font-variant-numeric: tabular-nums;
}

.fc-status-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  margin-right: 0.35rem;
  background: var(--rin-text-muted);

  &[data-status="ok"] {
    background: var(--rin-success, #16a34a);
  }

  &[data-status="error"] {
    background: var(--rin-danger, #dc2626);
  }
}

.fc-spin {
  animation: fc-rotate 0.9s linear infinite;
}

@keyframes fc-rotate {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}
</style>
