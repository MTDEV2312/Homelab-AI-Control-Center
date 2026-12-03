<template>
  <div class="service-operations">
    <h4>Service Operations</h4>

    <p v-if="userRole === 'viewer'" class="role-notice">
      Read-only access (viewer)
    </p>

    <div v-else class="actions-bar">
      <button
        v-if="isActionAllowed('start')"
        data-action="start"
        class="btn btn-action"
        :disabled="isLoading"
        @click="emit('requestAction', 'start', serviceId)"
      >
        Start
      </button>
      <button
        v-if="isActionAllowed('restart')"
        data-action="restart"
        class="btn btn-action"
        :disabled="isLoading"
        @click="emit('requestAction', 'restart', serviceId)"
      >
        Restart
      </button>
      <button
        v-if="isActionAllowed('stop') && canRunL3"
        data-action="stop"
        class="btn btn-action btn-stop"
        :disabled="isLoading"
        @click="emit('requestAction', 'stop', serviceId)"
      >
        Stop
      </button>
    </div>

    <!-- Confirmation Modal / Dialog -->
    <div v-if="pendingOperation" class="confirmation-dialog">
      <div class="confirmation-header">
        <span class="warning-title">Confirm Operation</span>
        <span class="risk-badge" :class="pendingOperation.riskLevel.toLowerCase()">
          {{ pendingOperation.riskLevel }}
        </span>
      </div>
      <p class="confirmation-message">
        Are you sure you want to <strong>{{ pendingOperation.action }}</strong> service
        <em>{{ serviceName || serviceId }}</em>?
      </p>
      <p v-if="!canConfirmPending" class="role-notice">
        {{
          userRole === "viewer"
            ? "Read-only access (viewer)"
            : "Admin role required for L3 (stop)"
        }}
      </p>
      <div class="confirmation-actions">
        <button
          type="button"
          class="btn btn-confirm"
          :disabled="isLoading || !canConfirmPending"
          @click="emit('confirmOperation', pendingOperation.id, pendingOperation.confirmationToken)"
        >
          {{ isLoading ? "Executing..." : "Confirm" }}
        </button>
        <button
          type="button"
          class="btn btn-cancel"
          :disabled="isLoading"
          @click="emit('cancelOperation')"
        >
          Cancel
        </button>
      </div>
    </div>

    <!-- Audit Trail -->
    <div class="audit-trail">
      <div class="audit-header">
        <h5>Audit Trail</h5>
        <span v-if="auditLog.length > 0" class="audit-count">{{ auditCountSummary }}</span>
      </div>
      <div v-if="auditLog.length === 0" class="audit-empty">
        No operations recorded yet.
      </div>
      <template v-else>
        <ul class="audit-list">
          <li v-for="group in paginatedAuditEntries" :key="group.key" class="audit-item">
            <time class="audit-time" :datetime="group.entry.timestamp">
              {{ formatTime(group.entry.timestamp) }}
            </time>
            <span class="audit-actor">{{ group.entry.actor }}</span>
            <span class="audit-action">{{ group.entry.action }}</span>
            <span class="risk-badge" :class="group.entry.riskLevel.toLowerCase()">
              {{ group.entry.riskLevel }}
            </span>
            <span class="audit-outcome" :class="group.entry.outcome">{{ group.entry.outcome }}</span>
            <span
              v-if="group.count > 1"
              class="audit-repeat-badge"
              :title="`Repeated ${group.count} times`"
            >
              ×{{ group.count }}
            </span>
            <span v-if="group.entry.details" class="audit-details" :title="group.entry.details">
              {{ group.entry.details }}
            </span>
          </li>
        </ul>
        <ListPagination
          :current-page="safePage"
          :total-pages="totalPages"
          :total-items="groupedAuditEntries.length"
          :page-size="PAGE_SIZE"
          label="Audit trail"
          @update:page="(p) => (currentPage = p)"
        />
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import ListPagination from "./ListPagination.vue";
import type { OperationAction, PendingOperation, AuditEntry } from "../interfaces/operation.ts";
import type { UserRole } from "../interfaces/auth.ts";

interface GroupedAuditEntry {
  key: string;
  entry: AuditEntry;
  count: number;
  firstTimestamp: string;
}

const PAGE_SIZE = 5;

const props = withDefaults(
  defineProps<{
    serviceId: string;
    serviceName?: string;
    status?: string;
    allowedActions?: OperationAction[];
    pendingOperation?: PendingOperation | null;
    auditLog?: AuditEntry[];
    isLoading?: boolean;
    error?: string | null;
    userRole?: UserRole;
  }>(),
  {
    serviceName: "",
    status: "unknown",
    allowedActions: () => ["start", "stop", "restart"],
    pendingOperation: null,
    auditLog: () => [],
    isLoading: false,
    error: null,
    userRole: undefined,
  }
);

const canRunL3 = computed(() => !props.userRole || props.userRole === "admin");

const canConfirmPending = computed(() => {
  if (!props.pendingOperation) return false;
  if (!props.userRole) return true;
  if (props.userRole === "viewer") return false;
  if (props.pendingOperation.riskLevel === "L3") return props.userRole === "admin";
  return true;
});

const emit = defineEmits<{
  (e: "requestAction", action: OperationAction, serviceId: string): void;
  (e: "confirmOperation", operationId: string, token: string): void;
  (e: "cancelOperation"): void;
}>();

const currentPage = ref(1);

watch(
  () => props.serviceId,
  () => {
    currentPage.value = 1;
  }
);

const groupedAuditEntries = computed<GroupedAuditEntry[]>(() => {
  const ordered = props.auditLog
    .map((entry, idx) => ({ entry, idx, ts: Date.parse(entry.timestamp) }))
    .sort((a, b) => {
      const timeDiff = (Number.isNaN(b.ts) ? 0 : b.ts) - (Number.isNaN(a.ts) ? 0 : a.ts);
      return timeDiff !== 0 ? timeDiff : b.idx - a.idx;
    });

  const groups: GroupedAuditEntry[] = [];
  for (const { entry } of ordered) {
    const prev = groups[groups.length - 1];
    if (
      prev &&
      prev.entry.action === entry.action &&
      prev.entry.outcome === entry.outcome &&
      prev.entry.riskLevel === entry.riskLevel &&
      prev.entry.actor === entry.actor &&
      (prev.entry.details ?? "") === (entry.details ?? "")
    ) {
      prev.count += 1;
      prev.firstTimestamp = entry.timestamp;
    } else {
      groups.push({
        key: entry.id,
        entry,
        count: 1,
        firstTimestamp: entry.timestamp,
      });
    }
  }
  return groups;
});

const auditCountSummary = computed(() => {
  const total = props.auditLog.length;
  const grouped = groupedAuditEntries.value.length;
  return grouped < total ? `${total} events · ${grouped} grouped` : `${total} events`;
});

const totalPages = computed(() =>
  Math.max(1, Math.ceil(groupedAuditEntries.value.length / PAGE_SIZE))
);

const safePage = computed(() => Math.min(Math.max(1, currentPage.value), totalPages.value));

const paginatedAuditEntries = computed(() => {
  const start = (safePage.value - 1) * PAGE_SIZE;
  return groupedAuditEntries.value.slice(start, start + PAGE_SIZE);
});

function isActionAllowed(action: OperationAction): boolean {
  return props.allowedActions.includes(action);
}

function formatTime(isoStr: string): string {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return isoStr;
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}
</script>

<style scoped>
.service-operations {
  margin-top: 1.5rem;
  padding: 1rem;
  background: #18191f;
  border: 1px solid #2d3139;
  border-radius: 6px;
}

.actions-bar {
  display: flex;
  gap: 0.5rem;
  margin-bottom: 1rem;
}

.btn {
  padding: 0.4rem 0.8rem;
  border-radius: 4px;
  cursor: pointer;
  font-weight: 500;
  border: none;
}

.btn-action {
  background: #2b313a;
  color: #f3f4f6;
}

.btn-action:hover {
  background: #3b4252;
}

.btn-stop {
  background: #4c1d24;
  color: #fca5a5;
}

.btn-stop:hover {
  background: #5f242c;
}

.confirmation-dialog {
  background: #23272e;
  border: 1px solid #f59e0b;
  border-radius: 6px;
  padding: 1rem;
  margin-bottom: 1rem;
}

.confirmation-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.5rem;
}

.warning-title {
  color: #f59e0b;
  font-weight: 600;
}

.risk-badge {
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 700;
}

.risk-badge.l2 {
  background: #78350f;
  color: #fde68a;
  border: 1px solid #b45309;
}

.risk-badge.l3 {
  background: #7f1d1d;
  color: #fecaca;
  border: 1px solid #dc2626;
}

.confirmation-actions {
  display: flex;
  gap: 0.5rem;
  margin-top: 0.75rem;
}

.btn-confirm {
  background: #dc2626;
  color: #ffffff;
}

.btn-confirm:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.role-notice {
  margin: 0 0 0.75rem 0;
  font-size: 0.85rem;
  color: #fbbf24;
}

.btn-cancel {
  background: #374151;
  color: #e5e7eb;
}

.audit-trail {
  margin-top: 1rem;
}

.audit-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.audit-header h5 {
  margin: 0;
}

.audit-count {
  font-size: 0.72rem;
  color: #9ca3af;
}

.audit-list {
  list-style: none;
  padding: 0;
  margin: 0.5rem 0 0 0;
}

.audit-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.45rem;
  padding: 0.25rem 0.4rem;
  border-bottom: 1px solid #282c34;
  font-size: 0.78rem;
}

.audit-item .risk-badge {
  font-size: 0.68rem;
  padding: 0.1rem 0.35rem;
}

.audit-repeat-badge {
  padding: 0.08rem 0.35rem;
  border-radius: 9999px;
  background: #1e293b;
  color: #93c5fd;
  font-size: 0.7rem;
  font-weight: 600;
}

.audit-details {
  max-width: 14rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #9ca3af;
  font-size: 0.72rem;
}

.audit-time {
  color: #9ca3af;
  font-family: monospace;
}

.audit-outcome.success {
  color: #34d399;
}

.audit-outcome.rejected {
  color: #f87171;
}
</style>
