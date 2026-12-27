<template>
  <div class="dashboard">
    <header class="dashboard-header">
      <div class="header-main">
        <h1>Homelab Control Center</h1>
        <div class="header-badges">
          <span
            class="sse-status"
            role="status"
            aria-live="polite"
            :class="sseStatus"
          >
            {{ sseStatus === 'connected' ? 'Live: Connected' : sseStatus === 'reconnecting' ? 'Live: Reconnecting' : 'Live: Offline' }}
          </span>
          <span
            v-if="mcpServerStatus"
            class="mcp-server-status"
            :class="{ active: mcpServerStatus.enabled, inactive: !mcpServerStatus.enabled }"
          >
            {{ mcpServerStatus.enabled ? `MCP Server Active (${mcpServerStatus.toolCount} tools)` : 'MCP Server Inactive' }}
          </span>
          <span
            class="webmcp-status"
            :class="{ active: webmcpStatus?.supported, inactive: !webmcpStatus?.supported }"
          >
            {{ webmcpStatus?.supported ? `WebMCP Active (${webmcpStatus.registeredCount} tools)` : 'WebMCP Unavailable' }}
          </span>
          <template v-if="currentUser">
            <span class="user-badge">
              {{ currentUser.username }} · {{ currentUser.role }}
            </span>
            <button
              v-if="currentUser.role === 'admin'"
              type="button"
              class="access-control-btn"
              @click="emit('openAccessControl')"
            >
              Access Control
            </button>
            <button
              type="button"
              class="logout-btn"
              @click="emit('logout')"
            >
              Sign Out
            </button>
          </template>
        </div>
      </div>
      <div v-if="integrationStatus.docker === 'unavailable'" class="banner warning">
        Docker Integration Unavailable
      </div>
      <div v-if="integrationStatus.uptimeKuma === 'unavailable'" class="banner warning">
        Uptime Kuma Integration Unavailable
      </div>
      <div v-if="integrationStatus.n8n === 'unavailable'" class="banner warning">
        n8n Integration Unavailable
      </div>
    </header>

    <section class="summary-cards">
      <div class="card">Total Services: {{ summary.total }}</div>
      <div class="card">Online: {{ summary.online }}</div>
      <div class="card">Unhealthy: {{ summary.unhealthy }}</div>
    </section>

    <div class="section-submenu" role="tablist" aria-label="Integration sections">
      <button
        id="section-tab-docker"
        :ref="(el) => { tabRefs['docker'] = el as HTMLButtonElement | null; }"
        type="button"
        role="tab"
        data-section="docker"
        :aria-selected="activeSection === 'docker' ? 'true' : 'false'"
        :tabindex="activeSection === 'docker' ? 0 : -1"
        @click="activeSection = 'docker'"
        @keydown="handleSectionKeydown($event, 'docker')"
      >
        Docker <span class="tab-count">{{ services.length }}</span>
      </button>
      <button
        id="section-tab-uptime-kuma"
        :ref="(el) => { tabRefs['uptime-kuma'] = el as HTMLButtonElement | null; }"
        type="button"
        role="tab"
        data-section="uptime-kuma"
        :aria-selected="activeSection === 'uptime-kuma' ? 'true' : 'false'"
        :tabindex="activeSection === 'uptime-kuma' ? 0 : -1"
        @click="activeSection = 'uptime-kuma'"
        @keydown="handleSectionKeydown($event, 'uptime-kuma')"
      >
        Uptime Kuma <span class="tab-count">{{ uptimeKumaMonitors.length }}</span>
      </button>
      <button
        id="section-tab-n8n"
        :ref="(el) => { tabRefs['n8n'] = el as HTMLButtonElement | null; }"
        type="button"
        role="tab"
        data-section="n8n"
        :aria-selected="activeSection === 'n8n' ? 'true' : 'false'"
        :tabindex="activeSection === 'n8n' ? 0 : -1"
        @click="activeSection = 'n8n'"
        @keydown="handleSectionKeydown($event, 'n8n')"
      >
        n8n <span class="tab-count">{{ n8nWorkflows.length }}</span>
      </button>
    </div>

    <div v-if="activeSection === 'docker'" role="tabpanel" aria-labelledby="section-tab-docker">
      <section v-if="!currentUser || currentUser.role === 'admin'" class="service-registration">
        <form @submit.prevent="handleSubmit">
          <input v-model="form.name" name="name" placeholder="Service Name" required />
          <input v-model="form.externalId" name="externalId" placeholder="Container ID / Name" required />
          <button type="submit">Register Service</button>
        </form>
      </section>

      <div role="search" class="service-search">
        <label for="container-search" class="service-search-label">Filter containers</label>
        <input
          id="container-search"
          v-model="serviceSearch"
          type="search"
          name="serviceSearch"
          placeholder="Search by container name or ID..."
          autocorrect="off"
          autocapitalize="none"
          spellcheck="false"
        />
      </div>

      <section class="service-list">
        <div
          v-if="serviceSearch.trim() && filteredServices.length === 0"
          class="service-search-empty"
          role="status"
        >
          <span>No containers match "{{ serviceSearch.trim() }}".</span>
          <button
            type="button"
            class="clear-search-btn"
            data-action="clear-service-search"
            @click="serviceSearch = ''"
          >
            Clear search
          </button>
        </div>
        <template v-else>
          <ul>
            <li
              v-for="service in paginatedServices"
              :key="service.id"
              class="service-entry"
              :class="{ expanded: selectedService?.id === service.id }"
            >
              <div
                class="service-item"
                role="button"
                tabindex="0"
                :aria-expanded="selectedService?.id === service.id ? 'true' : 'false'"
                @click="selectService(service)"
                @keydown.enter.prevent="selectService(service)"
                @keydown.space.prevent="selectService(service)"
              >
                <span class="service-name" :title="service.name">{{ service.name }}</span>
                <span class="service-integration">{{ service.integration }}</span>
                <span class="service-signals">
                  <span v-if="service.healthCheck" class="service-latency">{{ service.healthCheck.latencyMs }}ms</span>
                  <span v-if="service.consecutiveFailures" class="service-failures">{{ service.consecutiveFailures }} failed</span>
                  <span
                    v-if="service.uptimeKumaMonitor"
                    class="service-kuma-badge"
                    :class="service.uptimeKumaMonitor.status"
                  >
                    Kuma: {{ service.uptimeKumaMonitor.status }} ({{ service.uptimeKumaMonitor.uptimePercent }}%)
                  </span>
                </span>
                <span class="service-status" :class="service.status">{{ service.status }}</span>
                <span class="service-checked">{{ service.lastCheckedAt }}</span>
              </div>

              <aside v-if="selectedService?.id === service.id" class="service-detail-panel">
                <div class="panel-header">
                  <h3>{{ selectedService.name }} Details</h3>
                  <div class="panel-header-actions">
                    <button
                      v-if="(!currentUser || currentUser.role === 'admin') && editingServiceId !== selectedService.id"
                      type="button"
                      class="edit-service-btn"
                      data-action="edit-service"
                      @click="startEditingService(selectedService)"
                    >
                      Edit
                    </button>
                    <button
                      v-if="(!currentUser || currentUser.role === 'admin') && confirmingDeleteServiceId !== selectedService.id"
                      type="button"
                      class="delete-service-btn"
                      data-action="delete-service"
                      @click="requestDeleteService(selectedService.id)"
                    >
                      Delete
                    </button>
                    <button type="button" class="close-btn" @click="closeServiceDetail">✕</button>
                  </div>
                </div>
                <form
                  v-if="editingServiceId === selectedService.id"
                  class="service-edit-form"
                  novalidate
                  @submit.prevent="handleEditSubmit"
                >
                  <div class="edit-field">
                    <label for="edit-service-name">Service Name</label>
                    <input
                      id="edit-service-name"
                      v-model="editForm.name"
                      name="editName"
                      type="text"
                      required
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                    />
                  </div>
                  <div class="edit-field">
                    <label for="edit-service-external-id">Container ID / Name</label>
                    <input
                      id="edit-service-external-id"
                      v-model="editForm.externalId"
                      name="editExternalId"
                      type="text"
                      required
                      autocorrect="off"
                      autocapitalize="none"
                      spellcheck="false"
                    />
                  </div>
                  <p v-if="editValidationError" class="service-edit-error" role="alert">
                    {{ editValidationError }}
                  </p>
                  <div class="service-edit-actions">
                    <button type="submit" data-action="save-service">Save changes</button>
                    <button
                      type="button"
                      class="cancel-edit-btn"
                      data-action="cancel-edit-service"
                      @click="cancelEditingService"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
                <div
                  v-if="confirmingDeleteServiceId === selectedService.id"
                  class="service-delete-confirm"
                  role="alert"
                >
                  <p>
                    Remove <strong>{{ selectedService.name }}</strong> from the control center? This does not stop or delete the Docker container on the host.
                  </p>
                  <div class="service-delete-actions">
                    <button
                      type="button"
                      class="confirm-delete-btn"
                      data-action="confirm-delete-service"
                      @click="confirmDeleteService(selectedService.id)"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      class="cancel-edit-btn"
                      data-action="cancel-delete-service"
                      @click="cancelDeleteService"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
                <p>Container: {{ selectedService.externalId }}</p>
                <p>Status: {{ selectedService.status }}</p>

                <div v-if="selectedService.metrics?.available" class="metrics-cards">
                  <div class="metric-item">
                    <strong>CPU Usage:</strong> {{ selectedService.metrics.cpuPercent }}%
                  </div>
                  <div class="metric-item">
                    <strong>Memory Usage:</strong>
                    {{ formatMemoryUsage(selectedService.metrics.memoryUsedBytes, selectedService.metrics.memoryLimitBytes) }}
                  </div>
                  <div v-if="selectedService.metrics.uptimeSeconds !== undefined" class="metric-item">
                    <strong>Uptime:</strong> {{ selectedService.metrics.uptimeSeconds }}s
                  </div>
                </div>
                <div v-else class="metrics-notice">
                  <em>Metrics unavailable: {{ selectedService.metrics?.reason || 'No metrics' }}</em>
                </div>

                <ServiceHealth
                  :service-id="selectedService.id"
                  :health-check="selectedService.healthCheck"
                  :consecutive-failures="selectedService.consecutiveFailures"
                  :history="healthHistory"
                  @run-check="(id) => emit('runHealthCheck', id)"
                />

                <h4>Container Logs</h4>
                <ServiceLogs
                  :logs="logs"
                  :streaming="logsStreaming"
                  @filter-change="(f) => emit('filterLogs', f)"
                />

                <AiAssistant
                  :service-id="selectedService.id"
                  :service-name="selectedService.name"
                  :diagnostic-response="assistantResponse"
                  :is-loading="assistantLoading"
                  :error="assistantError"
                  @ask="(q, id) => emit('askAiAssistant', q, id)"
                  @confirm-operation="(id, t) => emit('confirmOperation', id, t)"
                />

                <ServiceOperations
                  :service-id="selectedService.id"
                  :service-name="selectedService.name"
                  :status="selectedService.status"
                  :allowed-actions="selectedService.allowedActions"
                  :pending-operation="pendingOperation"
                  :audit-log="auditLog"
                  :is-loading="operationsLoading"
                  :error="operationsError"
                  :user-role="currentUser?.role"
                  @request-action="(a, id) => emit('requestAction', a, id)"
                  @confirm-operation="(id, t) => emit('confirmOperation', id, t)"
                  @cancel-operation="() => emit('cancelOperation')"
                />

                <ServiceIncidents
                  :service-id="selectedService.id"
                  :incidents="serviceIncidents"
                  @create-incident="(input) => emit('createIncident', input)"
                  @update-incident="(id, input) => emit('updateIncident', id, input)"
                />
              </aside>
            </li>
          </ul>
          <ListPagination
            :current-page="servicePage"
            :total-pages="totalServicePages"
            :total-items="filteredServices.length"
            :page-size="SERVICE_PAGE_SIZE"
            label="Containers"
            @update:page="(page) => (servicePage = page)"
          />
        </template>
      </section>
    </div>

    <div v-if="activeSection === 'uptime-kuma'" role="tabpanel" aria-labelledby="section-tab-uptime-kuma">
      <UptimeKumaMonitors
        :service-id="selectedService?.id"
        :monitors="uptimeKumaMonitors"
        @link-monitor="(mId, sId) => emit('linkMonitor', mId, sId)"
      />
    </div>

    <div v-if="activeSection === 'n8n'" role="tabpanel" aria-labelledby="section-tab-n8n">
      <N8nWorkflows
        :summary="n8nSummary"
        :workflows="n8nWorkflows"
        :executions="n8nExecutions"
        :failed-executions="n8nFailedExecutions"
        :unreviewed-failures="n8nUnreviewedFailures"
        :user-role="currentUser?.role"
        @filter-executions="(f) => emit('filterExecutions', f)"
        @filter-failed-executions="(f) => emit('filterFailedExecutions', f)"
        @review-execution="(id, notes) => emit('reviewExecution', id, notes)"
        @reopen-execution="(id) => emit('reopenExecution', id)"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch } from "vue";
import ServiceLogs from "./ServiceLogs.vue";
import ServiceHealth from "./ServiceHealth.vue";
import AiAssistant from "./AiAssistant.vue";
import ServiceOperations from "./ServiceOperations.vue";
import ServiceIncidents from "./ServiceIncidents.vue";
import UptimeKumaMonitors from "./UptimeKumaMonitors.vue";
import N8nWorkflows from "./N8nWorkflows.vue";
import ListPagination from "./ListPagination.vue";
import type { LogEntry, LogLevel, HealthCheckResult } from "../interfaces/service.ts";
import type { DiagnosticResponse } from "../interfaces/assistant.ts";
import type { OperationAction, PendingOperation, AuditEntry } from "../interfaces/operation.ts";
import type { Incident, CreateIncidentInput, UpdateIncidentInput } from "../interfaces/incident.ts";
import type { UptimeKumaMonitor } from "../interfaces/uptimeKuma.ts";
import type {
  N8nWorkflow,
  N8nExecution,
  N8nExecutionFilter,
  N8nFailedExecutionFilter,
} from "../interfaces/n8n.ts";
import type { McpServerStatus } from "../interfaces/mcp.ts";
import type { PublicUser } from "../interfaces/auth.ts";

export interface ServiceItem {
  id: string;
  name: string;
  externalId: string;
  integration: string;
  status: "running" | "stopped" | "unhealthy" | "unknown";
  allowedActions?: OperationAction[];
  lastCheckedAt?: string;
  consecutiveFailures?: number;
  healthCheck?: HealthCheckResult;
  uptimeKumaMonitor?: UptimeKumaMonitor;
  metrics?: {
    available: boolean;
    reason?: string;
    cpuPercent?: number;
    memoryUsedBytes?: number;
    memoryLimitBytes?: number;
    uptimeSeconds?: number;
  };
}

export interface Summary {
  total: number;
  online: number;
  unhealthy: number;
}

export interface WebMcpStatus {
  supported: boolean;
  registeredCount: number;
}

export type SseConnectionStatus = "connected" | "reconnecting" | "disconnected";

const props = withDefaults(
  defineProps<{
    summary?: Summary;
    integrationStatus?: { docker?: string; uptimeKuma?: string; n8n?: string };
    services?: ServiceItem[];
    logs?: LogEntry[];
    logsStreaming?: boolean;
    healthHistory?: HealthCheckResult[];
    sseStatus?: SseConnectionStatus;
    webmcpStatus?: WebMcpStatus;
    mcpServerStatus?: McpServerStatus | null;
    assistantResponse?: DiagnosticResponse | null;
    assistantLoading?: boolean;
    assistantError?: string | null;
    pendingOperation?: PendingOperation | null;
    auditLog?: AuditEntry[];
    operationsLoading?: boolean;
    operationsError?: string | null;
    incidents?: Incident[];
    uptimeKumaMonitors?: UptimeKumaMonitor[];
    n8nSummary?: { total: number; active: number; failedExecutions: number };
    n8nWorkflows?: N8nWorkflow[];
    n8nExecutions?: N8nExecution[];
    n8nFailedExecutions?: N8nExecution[];
    n8nUnreviewedFailures?: number;
    currentUser?: PublicUser | null;
  }>(),
  {
    summary: () => ({ total: 0, online: 0, unhealthy: 0 }),
    integrationStatus: () => ({ docker: "available" }),
    services: () => [],
    logs: () => [],
    logsStreaming: false,
    healthHistory: () => [],
    sseStatus: "disconnected",
    webmcpStatus: () => ({ supported: false, registeredCount: 0 }),
    mcpServerStatus: null,
    assistantResponse: null,
    assistantLoading: false,
    assistantError: null,
    pendingOperation: null,
    auditLog: () => [],
    operationsLoading: false,
    operationsError: null,
    incidents: () => [],
    uptimeKumaMonitors: () => [],
    n8nSummary: () => ({ total: 0, active: 0, failedExecutions: 0 }),
    n8nWorkflows: () => [],
    n8nExecutions: undefined,
    n8nFailedExecutions: () => [],
    n8nUnreviewedFailures: undefined,
    currentUser: null,
  }
);

const emit = defineEmits<{
  (e: "registerService", payload: { name: string; externalId: string; integration: string }): void;
  (e: "updateService", id: string, payload: { name: string; externalId: string }): void;
  (e: "deleteService", id: string): void;
  (e: "selectService", service: ServiceItem): void;
  (e: "deselectService"): void;
  (e: "filterLogs", filters: { query: string; level?: LogLevel }): void;
  (e: "runHealthCheck", serviceId: string): void;
  (e: "askAiAssistant", query: string, serviceId?: string): void;
  (e: "requestAction", action: OperationAction, serviceId: string): void;
  (e: "confirmOperation", operationId: string, token: string): void;
  (e: "cancelOperation"): void;
  (e: "createIncident", input: CreateIncidentInput): void;
  (e: "updateIncident", id: string, input: UpdateIncidentInput): void;
  (e: "linkMonitor", monitorId: string, serviceId: string): void;
  (e: "filterExecutions", filter: N8nExecutionFilter): void;
  (e: "filterFailedExecutions", filter: N8nFailedExecutionFilter): void;
  (e: "reviewExecution", executionId: string, notes?: string): void;
  (e: "reopenExecution", executionId: string): void;
  (e: "logout"): void;
  (e: "openAccessControl"): void;
}>();

const form = ref({
  name: "",
  externalId: "",
});

type DashboardSection = "docker" | "uptime-kuma" | "n8n";
const sectionOrder: DashboardSection[] = ["docker", "uptime-kuma", "n8n"];
const activeSection = ref<DashboardSection>("docker");
const tabRefs = ref<Partial<Record<DashboardSection, HTMLButtonElement | null>>>({});

function handleSectionKeydown(event: KeyboardEvent, current: DashboardSection) {
  const currentIndex = sectionOrder.indexOf(current);
  let nextIndex: number;

  if (event.key === "ArrowRight") {
    nextIndex = (currentIndex + 1) % sectionOrder.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (currentIndex - 1 + sectionOrder.length) % sectionOrder.length;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = sectionOrder.length - 1;
  } else {
    return;
  }

  event.preventDefault();
  const nextSection = sectionOrder[nextIndex];
  activeSection.value = nextSection;
  tabRefs.value[nextSection]?.focus();
}

const selectedId = ref<string | null>(null);
const selectedService = computed(() =>
  props.services.find((s) => s.id === selectedId.value) ?? null
);

const serviceSearch = ref("");
const filteredServices = computed(() => {
  const query = serviceSearch.value.trim().toLowerCase();
  if (!query) {
    return props.services;
  }
  return props.services.filter(
    (s) =>
      s.name.toLowerCase().includes(query) ||
      s.externalId.toLowerCase().includes(query)
  );
});

const SERVICE_PAGE_SIZE = 10;
const servicePage = ref(1);
const totalServicePages = computed(() =>
  Math.max(1, Math.ceil(filteredServices.value.length / SERVICE_PAGE_SIZE))
);
const paginatedServices = computed(() => {
  const start = (servicePage.value - 1) * SERVICE_PAGE_SIZE;
  return filteredServices.value.slice(start, start + SERVICE_PAGE_SIZE);
});

watch(serviceSearch, () => {
  servicePage.value = 1;
});

watch(totalServicePages, (maxPages) => {
  if (servicePage.value > maxPages) {
    servicePage.value = maxPages;
  }
});

const serviceIncidents = computed(() =>
  props.incidents.filter((inc) => inc.serviceId === selectedService.value?.id)
);

const editingServiceId = ref<string | null>(null);
const editForm = ref({ name: "", externalId: "" });
const editValidationError = ref<string | null>(null);
const confirmingDeleteServiceId = ref<string | null>(null);

function startEditingService(service: ServiceItem) {
  confirmingDeleteServiceId.value = null;
  editingServiceId.value = service.id;
  editForm.value = { name: service.name, externalId: service.externalId };
  editValidationError.value = null;
}

function cancelEditingService() {
  editingServiceId.value = null;
  editValidationError.value = null;
}

function requestDeleteService(id: string) {
  editingServiceId.value = null;
  editValidationError.value = null;
  confirmingDeleteServiceId.value = id;
}

function cancelDeleteService() {
  confirmingDeleteServiceId.value = null;
}

function confirmDeleteService(id: string) {
  confirmingDeleteServiceId.value = null;
  emit("deleteService", id);
}

function handleEditSubmit() {
  if (!selectedService.value) return;
  const name = editForm.value.name.trim();
  const externalId = editForm.value.externalId.trim();
  if (!name || !externalId) {
    editValidationError.value = "Service name and container ID are required.";
    return;
  }
  emit("updateService", selectedService.value.id, { name, externalId });
  editingServiceId.value = null;
  editValidationError.value = null;
}

function selectService(service: ServiceItem) {
  if (selectedId.value === service.id) {
    closeServiceDetail();
    return;
  }
  editingServiceId.value = null;
  editValidationError.value = null;
  confirmingDeleteServiceId.value = null;
  selectedId.value = service.id;
  emit("selectService", service);
}

function closeServiceDetail() {
  editingServiceId.value = null;
  editValidationError.value = null;
  confirmingDeleteServiceId.value = null;
  selectedId.value = null;
  emit("deselectService");
}

const BYTES_PER_GB = 1024 ** 3;

function formatBytesToGb(bytes: number): string {
  return `${(bytes / BYTES_PER_GB).toFixed(2)} GB`;
}

function formatMemoryUsage(usedBytes?: number, limitBytes?: number): string {
  if (typeof usedBytes !== "number" || !Number.isFinite(usedBytes) || usedBytes < 0) {
    return "N/A";
  }
  const used = formatBytesToGb(usedBytes);
  if (typeof limitBytes === "number" && Number.isFinite(limitBytes) && limitBytes > 0) {
    return `${used} / ${formatBytesToGb(limitBytes)}`;
  }
  return used;
}

function handleSubmit() {
  emit("registerService", {
    name: form.value.name,
    externalId: form.value.externalId,
    integration: "docker",
  });
  form.value.name = "";
  form.value.externalId = "";
}
</script>

<style scoped>
.section-submenu {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  gap: 0.25rem;
  border-bottom: 1px solid #334155;
  margin: 1.25rem 0 1rem;
}

.section-submenu [role="tab"] {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.6rem 1rem;
  background: transparent;
  color: #94a3b8;
  border: none;
  border-radius: 6px 6px 0 0;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.section-submenu [role="tab"]:hover {
  color: #e2e8f0;
  background: #1e293b;
}

.section-submenu [role="tab"]:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: -2px;
}

.section-submenu [role="tab"][aria-selected="true"] {
  color: #f8fafc;
}

.section-submenu [role="tab"][aria-selected="true"]::after {
  content: "";
  position: absolute;
  inset: auto 0 0;
  border-block-end: 3px solid #3b82f6;
}

.tab-count {
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  font-size: 0.75rem;
  background: #1e293b;
  color: #cbd5e1;
  border: 1px solid #334155;
}

.service-list {
  container-type: inline-size;
}

.service-search {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  margin-block-end: 0.9rem;
}

.service-search-label {
  font-size: 0.85rem;
  font-weight: 600;
  color: #cbd5e1;
}

.service-search input {
  font: inherit;
}

.service-search input:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

.service-search-empty {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  padding: 0.9rem 1rem;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 6px;
  color: #cbd5e1;
  font-size: 0.9rem;
}

.clear-search-btn {
  padding: 0.35rem 0.75rem;
  font-size: 0.85rem;
  background: #334155;
}

.clear-search-btn:hover {
  background: #475569;
}

.service-item {
  display: grid;
  grid-template-columns: minmax(10rem, 1.7fr) 4.75rem minmax(0, 1fr) 6.5rem 13.5rem;
  align-items: center;
  column-gap: 0.75rem;
  row-gap: 0.35rem;
}

.service-name {
  min-inline-size: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 500;
}

.service-integration {
  color: #cbd5e1;
  white-space: nowrap;
}

.service-signals {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
  min-inline-size: 0;
}

.service-status {
  justify-self: center;
  min-inline-size: 5.5rem;
  text-align: center;
  white-space: nowrap;
}

.service-checked {
  justify-self: end;
  font-variant-numeric: tabular-nums;
  font-size: 0.85rem;
  color: #cbd5e1;
  white-space: nowrap;
}

@container (inline-size < 720px) {
  .service-item {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .service-integration {
    justify-self: end;
  }

  .service-signals {
    grid-column: 1 / -1;
  }

  .service-status {
    justify-self: start;
  }

  .service-checked {
    justify-self: end;
  }
}

.service-entry {
  margin-block-end: 0.5rem;
}

.service-entry .service-item {
  margin-bottom: 0;
}

.service-entry .service-item:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

.service-entry.expanded .service-item {
  border-color: #3b82f6;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
  border-bottom-color: #334155;
}

.service-entry .service-detail-panel {
  margin-top: 0;
  border-top: none;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}

.panel-header-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.edit-service-btn {
  padding: 0.35rem 0.75rem;
  font-size: 0.85rem;
  background: #334155;
}

.edit-service-btn:hover {
  background: #475569;
}

.edit-service-btn:focus-visible,
.service-edit-form input:focus-visible,
.service-edit-actions button:focus-visible {
  outline: 2px solid #60a5fa;
  outline-offset: 2px;
}

.service-edit-form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  margin-block: 0.75rem 1rem;
  padding: 0.9rem 1rem;
  background: #0f172a;
  border: 1px solid #334155;
  border-radius: 6px;
}

.edit-field {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.edit-field label {
  font-size: 0.85rem;
  font-weight: 600;
  color: #cbd5e1;
}

.edit-field input {
  font: inherit;
}

.service-edit-error {
  margin: 0;
  color: #fca5a5;
  font-size: 0.85rem;
}

.service-edit-actions {
  display: flex;
  gap: 0.5rem;
}

.cancel-edit-btn {
  background: #334155;
}

.cancel-edit-btn:hover {
  background: #475569;
}

.delete-service-btn {
  padding: 0.35rem 0.75rem;
  font-size: 0.85rem;
  background: #991b1b;
}

.delete-service-btn:hover,
.confirm-delete-btn:hover {
  background: #b91c1c;
}

.delete-service-btn:focus-visible,
.service-delete-actions button:focus-visible {
  outline: 2px solid #fca5a5;
  outline-offset: 2px;
}

.service-delete-confirm {
  margin-block: 0.75rem 1rem;
  padding: 0.9rem 1rem;
  background: #450a0a;
  border: 1px solid #dc2626;
  border-radius: 6px;
  color: #fecaca;
}

.service-delete-confirm p {
  margin: 0 0 0.75rem 0;
  font-size: 0.9rem;
}

.service-delete-actions {
  display: flex;
  gap: 0.5rem;
}

.confirm-delete-btn {
  background: #991b1b;
}
</style>
