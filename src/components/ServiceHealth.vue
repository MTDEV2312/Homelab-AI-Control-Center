<template>
  <div class="service-health">
    <div class="health-header">
      <h4>Health Monitoring</h4>
      <button class="run-check-btn" @click="emit('runCheck', serviceId)">
        Run Health Check
      </button>
    </div>

    <div v-if="healthCheck" class="latest-health">
      <span class="health-status" :class="healthCheck.status">{{ healthCheck.status }}</span>
      <span class="latency-badge">{{ healthCheck.latencyMs }}ms</span>
      <span v-if="consecutiveFailures > 0" class="consecutive-failures">
        {{ consecutiveFailures }} consecutive failures
      </span>
      <span v-if="healthCheck.errorCode" class="error-code">({{ healthCheck.errorCode }})</span>
    </div>
    <div v-else class="no-health">
      <em>No health check recorded yet.</em>
    </div>

    <div v-if="history && history.length > 0" class="health-history">
      <div class="health-history-header">
        <h5>Recent Checks</h5>
        <span class="history-count">{{ historyCountSummary }}</span>
      </div>
      <ul class="health-history-list">
        <li v-for="group in paginatedHistory" :key="group.key" class="health-history-item">
          <time class="check-time" :datetime="group.item.checkedAt">
            {{ formatCheckTime(group.item.checkedAt) }}
          </time>
          <span class="check-status" :class="group.item.status">{{ group.item.status }}</span>
          <span class="check-latency">{{ group.item.latencyMs }}ms</span>
          <span
            v-if="group.count > 1"
            class="check-repeat-badge"
            :title="`Repeated ${group.count} times`"
          >
            ×{{ group.count }}
          </span>
          <span v-if="group.item.errorCode" class="check-error">[{{ group.item.errorCode }}]</span>
        </li>
      </ul>
      <ListPagination
        :current-page="safePage"
        :total-pages="totalPages"
        :total-items="groupedHistory.length"
        :page-size="PAGE_SIZE"
        label="Health history"
        @update:page="(p) => (currentPage = p)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ListPagination from "./ListPagination.vue";
import type { HealthCheckResult } from "../interfaces/service.ts";

interface GroupedHealthCheck {
  key: string;
  item: HealthCheckResult;
  count: number;
}

const PAGE_SIZE = 5;

const props = withDefaults(
  defineProps<{
    serviceId: string;
    healthCheck?: HealthCheckResult;
    consecutiveFailures?: number;
    history?: HealthCheckResult[];
  }>(),
  {
    consecutiveFailures: 0,
    history: () => [],
  }
);

const emit = defineEmits<{
  (e: "runCheck", serviceId: string): void;
}>();

const currentPage = ref(1);

watch(
  () => props.serviceId,
  () => {
    currentPage.value = 1;
  }
);

const groupedHistory = computed<GroupedHealthCheck[]>(() => {
  const ordered = (props.history ?? [])
    .map((item, idx) => ({ item, idx, ts: Date.parse(item.checkedAt) }))
    .sort((a, b) => {
      const timeDiff = (Number.isNaN(b.ts) ? 0 : b.ts) - (Number.isNaN(a.ts) ? 0 : a.ts);
      return timeDiff !== 0 ? timeDiff : b.idx - a.idx;
    });

  const groups: GroupedHealthCheck[] = [];
  for (const { item } of ordered) {
    const prev = groups[groups.length - 1];
    if (
      prev &&
      prev.item.status === item.status &&
      (prev.item.errorCode ?? "") === (item.errorCode ?? "")
    ) {
      prev.count += 1;
    } else {
      groups.push({
        key: item.id,
        item,
        count: 1,
      });
    }
  }
  return groups;
});

const historyCountSummary = computed(() => {
  const total = props.history?.length ?? 0;
  const grouped = groupedHistory.value.length;
  return grouped < total ? `${total} checks · ${grouped} grouped` : `${total} checks`;
});

const totalPages = computed(() =>
  Math.max(1, Math.ceil(groupedHistory.value.length / PAGE_SIZE))
);

const safePage = computed(() => Math.min(Math.max(1, currentPage.value), totalPages.value));

const paginatedHistory = computed(() => {
  const start = (safePage.value - 1) * PAGE_SIZE;
  return groupedHistory.value.slice(start, start + PAGE_SIZE);
});

function formatCheckTime(isoStr: string): string {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
</script>

<style scoped>
.service-health {
  margin-top: 1rem;
  background: #0f172a;
  padding: 1rem;
  border-radius: 6px;
  border: 1px solid #334155;
}
.health-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.75rem;
}
.health-header h4 {
  margin: 0;
}
.run-check-btn {
  background: #2563eb;
  color: #fff;
  border: none;
  padding: 0.4rem 0.8rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.85rem;
}
.run-check-btn:hover {
  background: #1d4ed8;
}
.latest-health {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.95rem;
}
.health-status {
  font-weight: bold;
  text-transform: uppercase;
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
}
.health-status.healthy {
  background: #065f46;
  color: #34d399;
}
.health-status.unhealthy {
  background: #7f1d1d;
  color: #f87171;
}
.latency-badge {
  background: #334155;
  color: #f8fafc;
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
}
.consecutive-failures {
  background: #991b1b;
  color: #fecaca;
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  font-weight: 600;
}
.error-code {
  color: #f87171;
}
.health-history {
  margin-top: 1rem;
}
.health-history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.45rem;
}
.health-history h5 {
  margin: 0;
  color: #94a3b8;
}
.history-count {
  font-size: 0.72rem;
  color: #94a3b8;
}
.health-history-list {
  list-style: none;
  padding: 0;
  margin: 0;
}
.health-history-item {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  font-size: 0.78rem;
  font-family: monospace;
  padding: 0.25rem 0;
  border-bottom: 1px solid #1e293b;
}
.check-repeat-badge {
  padding: 0.08rem 0.35rem;
  border-radius: 9999px;
  background: #1e293b;
  color: #93c5fd;
  font-size: 0.7rem;
  font-weight: 600;
}
.check-time {
  color: #64748b;
}
.check-status.healthy {
  color: #34d399;
}
.check-status.unhealthy {
  color: #f87171;
}
.check-latency {
  color: #cbd5e1;
}
.check-error {
  color: #f87171;
}
</style>
