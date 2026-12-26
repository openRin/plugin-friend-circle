<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinBadge, RinButton, RinRow } from "@openrin/ui";
import { Pencil, Pin, RefreshCw, Trash2 } from "lucide-vue-next";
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
  if (props.source.lastStatus === "error") return "danger";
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
        <div class="fc-source-title-row">
          <a
            :href="props.source.siteUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="fc-source-name"
          >
            {{ props.source.name }}
          </a>
          <span
            v-if="props.source.pinned"
            class="fc-pinned-icon"
            role="img"
            :title="t('friendCircle.pinnedBadge')"
            :aria-label="t('friendCircle.pinnedBadge')"
          >
            <Pin :size="13" aria-hidden="true" />
          </span>
          <RinBadge v-if="props.source.moderationMode === 'review'" tone="warning">
            {{ t("friendCircle.reviewBadge") }}
          </RinBadge>
        </div>
        <span class="fc-source-feed">{{ props.source.feedUrl }}</span>
      </div>
    </td>
    <td class="fc-cell-status">
      <RinBadge
        :tone="statusTone"
        :title="props.source.lastStatus === 'error' ? props.source.lastError : undefined"
      >
        {{ statusLabel }}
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

.fc-source-title-row {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  min-width: 0;
  flex-wrap: nowrap;
}

.fc-source-name {
  color: var(--rin-text);
  font-weight: 500;
  font-size: 0.875rem;
  text-decoration: none;
  min-width: 0;
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &:hover {
    color: var(--rin-accent);
  }

  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 2px;
    border-radius: 0.25rem;
  }
}

.fc-pinned-icon {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  color: var(--rin-accent);
  opacity: 0.85;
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

.fc-spin {
  animation: fc-rotate 0.9s linear infinite;
}

@keyframes fc-rotate {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .fc-spin {
    animation: none;
  }
}
</style>
