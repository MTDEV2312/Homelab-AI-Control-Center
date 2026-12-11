<template>
  <section class="n8n-workflows">
    <div class="n8n-header">
      <h3>n8n Automations</h3>
      <div class="n8n-summary">
        <span class="summary-chip">Total Workflows: {{ summary.total }}</span>
        <span class="summary-chip active">Active: {{ summary.active }}</span>
        <span class="summary-chip failed">Failed Executions: {{ summary.failedExecutions }}</span>
        <span class="summary-chip unreviewed" data-summary="unreviewedFailures">
          Unreviewed Failures: {{ unreviewedFailuresCount }}
        </span>
      </div>
    </div>

    <div class="workflows-section">
      <h4>Workflows</h4>
      <div v-if="workflows.length === 0" class="empty-state">
        No n8n workflows found.
      </div>
      <ul v-else class="workflow-list">
        <li
          v-for="wf in workflows"
          :key="wf.id"
          :data-workflow-id="wf.id"
          class="workflow-item"
        >
          <div class="workflow-info">
            <span class="workflow-name">{{ wf.name }}</span>
            <span class="workflow-state" :class="wf.active ? 'active' : 'inactive'">
              {{ wf.active ? "active" : "inactive" }}
            </span>
          </div>
          <span
            v-if="wf.lastExecutionStatus"
            class="workflow-last-status"
            :class="wf.lastExecutionStatus"
          >
            {{ wf.lastExecutionStatus }}
          </span>
        </li>
      </ul>
    </div>

    <div class="executions-section">
      <div class="executions-header">
        <h4>Execution History</h4>
        <div class="executions-filters">
          <select
            v-model="selectedWorkflowId"
            data-field="workflowFilter"
            aria-label="Filter by workflow"
            class="filter-select"
            @change="handleFilterChange"
          >
            <option value="">All Workflows</option>
            <option v-for="wf in workflows" :key="wf.id" :value="wf.id">
              {{ wf.name }}
            </option>
          </select>
          <select
            v-model="selectedStatus"
            data-field="statusFilter"
            aria-label="Filter by execution status"
            class="filter-select"
            @change="handleFilterChange"
          >
            <option value="">All Statuses</option>
            <option value="error">Failed</option>
            <option value="success">Success</option>
            <option value="running">Running</option>
            <option value="waiting">Waiting</option>
            <option value="canceled">Canceled</option>
          </select>
          <label class="unreviewed-filter">
            <input
              v-model="unreviewedOnly"
              type="checkbox"
              data-field="unreviewedOnly"
              @change="handleFilterChange"
            />
            <span>Unreviewed failures only</span>
          </label>
        </div>
      </div>

      <div v-if="displayedExecutions.length === 0" class="empty-state">
        No matching executions recorded.
      </div>
      <ul v-else class="execution-list">
        <li
          v-for="ex in displayedExecutions"
          :key="ex.id"
          :data-execution-id="ex.id"
          class="execution-item"
          :class="{ 'failed-execution-item': ex.status === 'error' }"
        >
          <div class="execution-meta">
            <div class="execution-title-group">
              <span class="execution-workflow">{{ ex.workflowName }}</span>
              <span class="execution-status" :class="ex.status">{{ ex.status }}</span>
            </div>
            <span class="execution-time">
              {{ ex.startedAt }}<template v-if="ex.stoppedAt"> → {{ ex.stoppedAt }}</template>
            </span>
          </div>
          <p v-if="ex.errorMessage" class="execution-error">{{ ex.errorMessage }}</p>
          <div v-if="ex.status === 'error'" class="execution-review">
            <template v-if="ex.review">
              <div class="review-meta">
                <span class="review-badge reviewed">Reviewed</span>
                <span class="review-by">
                  by {{ ex.review.reviewedBy }} at {{ ex.review.reviewedAt }}
                </span>
                <button
                  v-if="canReview"
                  type="button"
                  class="review-action-btn"
                  data-action="reopen-execution"
                  @click="emit('reopenExecution', ex.id)"
                >
                  Reopen
                </button>
              </div>
              <p v-if="ex.review.notes" class="review-notes">{{ ex.review.notes }}</p>
            </template>
            <template v-else>
              <div class="review-meta">
                <span class="review-badge unreviewed">Unreviewed</span>
                <button
                  v-if="canReview && reviewingExecutionId !== ex.id"
                  type="button"
                  class="review-action-btn"
                  data-action="start-review-execution"
                  @click="startReview(ex.id)"
                >
                  Mark Reviewed
                </button>
              </div>
              <form
                v-if="canReview && reviewingExecutionId === ex.id"
                class="review-form"
                data-form="review-execution"
                @submit.prevent="submitReview(ex.id)"
              >
                <label :for="`review-note-${ex.id}`" class="sr-only">Review note (optional)</label>
                <input
                  :id="`review-note-${ex.id}`"
                  v-model="reviewNote"
                  type="text"
                  class="review-note-input"
                  data-field="reviewNote"
                  placeholder="Optional note (e.g. rotated token)"
                  maxlength="500"
                />
                <button
                  type="submit"
                  class="review-action-btn"
                  data-action="confirm-review-execution"
                >
                  Confirm Review
                </button>
                <button
                  type="button"
                  class="review-action-btn cancel"
                  data-action="cancel-review-execution"
                  @click="cancelReview"
                >
                  Cancel
                </button>
              </form>
            </template>
          </div>
        </li>
      </ul>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed } from "vue";
import type {
  N8nWorkflow,
  N8nExecution,
  N8nExecutionFilter,
  N8nExecutionStatus,
} from "../interfaces/n8n.ts";
import type { UserRole } from "../interfaces/auth.ts";

const props = withDefaults(
  defineProps<{
    summary?: { total: number; active: number; failedExecutions: number };
    workflows?: N8nWorkflow[];
    executions?: N8nExecution[];
    failedExecutions?: N8nExecution[];
    unreviewedFailures?: number;
    userRole?: UserRole;
  }>(),
  {
    summary: () => ({ total: 0, active: 0, failedExecutions: 0 }),
    workflows: () => [],
    executions: undefined,
    failedExecutions: () => [],
    unreviewedFailures: undefined,
    userRole: undefined,
  }
);

const emit = defineEmits<{
  (e: "filterExecutions", filter: N8nExecutionFilter): void;
  (e: "filterFailedExecutions", filter: { workflowId?: string }): void;
  (e: "reviewExecution", executionId: string, notes?: string): void;
  (e: "reopenExecution", executionId: string): void;
}>();

const selectedWorkflowId = ref("");
const selectedStatus = ref<N8nExecutionStatus | "">("");
const unreviewedOnly = ref(false);
const reviewingExecutionId = ref<string | null>(null);
const reviewNote = ref("");
const displayedExecutions = computed(() => props.executions ?? props.failedExecutions);
const canReview = computed(() => props.userRole === "admin" || props.userRole === "operator");
const unreviewedFailuresCount = computed(
  () =>
    props.unreviewedFailures ??
    displayedExecutions.value.filter((ex) => ex.status === "error" && !ex.review).length
);

function startReview(executionId: string) {
  reviewingExecutionId.value = executionId;
  reviewNote.value = "";
}

function cancelReview() {
  reviewingExecutionId.value = null;
  reviewNote.value = "";
}

function submitReview(executionId: string) {
  const trimmed = reviewNote.value.trim();
  emit("reviewExecution", executionId, trimmed || undefined);
  reviewingExecutionId.value = null;
  reviewNote.value = "";
}

function handleFilterChange() {
  const filter: N8nExecutionFilter = {};
  if (selectedWorkflowId.value) filter.workflowId = selectedWorkflowId.value;
  if (selectedStatus.value) filter.status = selectedStatus.value;
  if (unreviewedOnly.value) filter.unreviewedOnly = true;
  emit("filterExecutions", filter);
  emit(
    "filterFailedExecutions",
    selectedWorkflowId.value ? { workflowId: selectedWorkflowId.value } : {}
  );
}
</script>

<style scoped>
.n8n-workflows {
  margin-top: 1.5rem;
  padding: 1rem;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 8px;
}

.n8n-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 1rem;
}

.n8n-header h3 {
  margin: 0;
  color: #f8fafc;
}

.n8n-summary {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.summary-chip {
  padding: 0.2rem 0.55rem;
  border-radius: 4px;
  font-size: 0.8rem;
  font-weight: 600;
  background: #0f172a;
  color: #cbd5e1;
  border: 1px solid #334155;
}

.summary-chip.active {
  color: #6ee7b7;
  border-color: #059669;
}

.summary-chip.failed {
  color: #fca5a5;
  border-color: #dc2626;
}

.workflows-section,
.executions-section {
  margin-top: 1rem;
}

.workflows-section h4,
.executions-section h4 {
  margin: 0 0 0.5rem 0;
  color: #e2e8f0;
  font-size: 0.95rem;
}

.executions-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-bottom: 0.5rem;
}

.executions-filters {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.filter-select {
  padding: 0.35rem 0.6rem;
  background: #0f172a;
  border: 1px solid #475569;
  border-radius: 4px;
  color: #f8fafc;
  font-size: 0.85rem;
}

.empty-state {
  color: #94a3b8;
  font-size: 0.85rem;
}

.workflow-list,
.execution-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.workflow-item,
.execution-item,
.failed-execution-item {
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 0.6rem 0.85rem;
}

.execution-title-group {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.execution-status {
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
}

.execution-status.success {
  background: #064e3b;
  color: #a7f3d0;
}

.execution-status.error {
  background: #7f1d1d;
  color: #fecaca;
}

.execution-status.running {
  background: #1e3a8a;
  color: #bfdbfe;
}

.execution-status.waiting {
  background: #78350f;
  color: #fde68a;
}

.execution-status.canceled {
  background: #334155;
  color: #94a3b8;
}

.workflow-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.workflow-info {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.workflow-name,
.execution-workflow {
  font-weight: 600;
  color: #f8fafc;
}

.workflow-state,
.workflow-last-status {
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
}

.workflow-state.active {
  background: #064e3b;
  color: #a7f3d0;
}

.workflow-state.inactive {
  background: #334155;
  color: #cbd5e1;
}

.workflow-last-status.success {
  background: #064e3b;
  color: #a7f3d0;
}

.workflow-last-status.error {
  background: #7f1d1d;
  color: #fecaca;
}

.workflow-last-status.canceled {
  background: #334155;
  color: #94a3b8;
}

.execution-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.5rem;
}

.execution-time {
  font-size: 0.8rem;
  color: #94a3b8;
}

.execution-error {
  margin: 0.4rem 0 0 0;
  font-size: 0.85rem;
  color: #fca5a5;
  font-family: monospace;
}

.summary-chip.unreviewed {
  color: #fde68a;
  border-color: #d97706;
}

.unreviewed-filter {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.85rem;
  color: #e2e8f0;
  cursor: pointer;
}

.execution-review {
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px solid #1e293b;
}

.review-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5rem;
}

.review-badge {
  padding: 0.15rem 0.45rem;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 600;
  text-transform: uppercase;
}

.review-badge.reviewed {
  background: #064e3b;
  color: #a7f3d0;
}

.review-badge.unreviewed {
  background: #78350f;
  color: #fde68a;
}

.review-by {
  font-size: 0.8rem;
  color: #94a3b8;
}

.review-notes {
  margin: 0.35rem 0 0 0;
  font-size: 0.85rem;
  color: #cbd5e1;
}

.review-form {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin-top: 0.45rem;
}

.review-note-input {
  flex: 1 1 220px;
  padding: 0.3rem 0.55rem;
  background: #1e293b;
  border: 1px solid #475569;
  border-radius: 4px;
  color: #f8fafc;
  font-size: 0.85rem;
}

.review-action-btn {
  padding: 0.25rem 0.6rem;
  font-size: 0.8rem;
  border-radius: 4px;
  border: 1px solid #475569;
  background: #1e293b;
  color: #f8fafc;
  cursor: pointer;
}

.review-action-btn.cancel {
  background: #0f172a;
  color: #94a3b8;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
