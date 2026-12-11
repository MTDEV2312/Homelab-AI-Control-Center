<template>
  <main class="container">
    <div v-if="authState === 'loading'" class="auth-loading" role="status">
      Checking authentication...
    </div>

    <AuthGate
      v-else-if="authState === 'setup' || authState === 'login'"
      :mode="authState"
      :loading="authLoading"
      :error="authError"
      @submit="handleAuthSubmit"
    />

    <template v-else>
      <AccessControlPanel
        v-if="showAccessControl && currentUser?.role === 'admin'"
        :users="users"
        :tokens="apiTokens"
        :current-user-id="currentUser.id"
        :newly-created-token="newlyCreatedToken"
        :loading="accessLoading"
        :error="accessError"
        @create-user="handleCreateUser"
        @update-user="handleUpdateUser"
        @delete-user="handleDeleteUser"
        @create-token="handleCreateToken"
        @revoke-token="handleRevokeToken"
        @dismiss-token="newlyCreatedToken = null"
        @close="showAccessControl = false"
      />

      <Dashboard
        :summary="data.summary"
        :integration-status="data.integrationStatus"
        :services="data.services"
        :logs="activeLogs"
        :logs-streaming="logsStreaming"
        :health-history="activeHealthHistory"
        :sse-status="sseStatus"
        :webmcp-status="webmcpStatus"
        :mcp-server-status="mcpServerStatus"
        :assistant-response="assistantResponse"
        :assistant-loading="assistantLoading"
        :assistant-error="assistantError"
        :pending-operation="pendingOperation"
        :audit-log="activeAuditLog"
        :operations-loading="operationsLoading"
        :operations-error="operationsError"
        :incidents="activeIncidents"
        :uptime-kuma-monitors="uptimeKumaMonitors"
        :n8n-summary="n8nSummary"
        :n8n-workflows="n8nWorkflows"
        :n8n-executions="n8nExecutions"
        :n8n-failed-executions="n8nFailedExecutions"
        :n8n-unreviewed-failures="n8nUnreviewedFailures"
        :current-user="currentUser"
        @register-service="handleRegister"
        @update-service="handleUpdateService"
        @delete-service="handleDeleteService"
        @select-service="handleSelectService"
        @deselect-service="handleDeselectService"
        @filter-logs="handleFilterLogs"
        @run-health-check="handleRunHealthCheck"
        @ask-ai-assistant="handleAskAiAssistant"
        @request-action="handleRequestAction"
        @confirm-operation="handleConfirmOperation"
        @cancel-operation="handleCancelOperation"
        @create-incident="handleCreateIncident"
        @update-incident="handleUpdateIncident"
        @link-monitor="handleLinkMonitor"
        @filter-executions="handleFilterExecutions"
        @filter-failed-executions="handleFilterFailedExecutions"
        @review-execution="handleReviewExecution"
        @reopen-execution="handleReopenExecution"
        @logout="handleLogout"
        @open-access-control="handleOpenAccessControl"
      />
    </template>
  </main>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from "vue";
import Dashboard, {
  type Summary,
  type ServiceItem,
  type WebMcpStatus,
  type SseConnectionStatus,
} from "./components/Dashboard.vue";
import AuthGate from "./components/AuthGate.vue";
import AccessControlPanel from "./components/AccessControlPanel.vue";
import { registerWebMcpTools } from "./services/webmcp.ts";
import type { LogEntry, LogLevel, HealthCheckResult } from "./interfaces/service.ts";
import type { DiagnosticResponse } from "./interfaces/assistant.ts";
import type { OperationAction, PendingOperation, AuditEntry } from "./interfaces/operation.ts";
import type { Incident, CreateIncidentInput, UpdateIncidentInput } from "./interfaces/incident.ts";
import type { UptimeKumaMonitor } from "./interfaces/uptimeKuma.ts";
import type {
  N8nWorkflow,
  N8nExecution,
  N8nExecutionFilter,
  N8nFailedExecutionFilter,
} from "./interfaces/n8n.ts";
import type { McpServerStatus } from "./interfaces/mcp.ts";
import type {
  ApiTokenScope,
  AuthStatusResponse,
  PublicApiToken,
  PublicUser,
  UserRole,
} from "./interfaces/auth.ts";

const authState = ref<"loading" | "setup" | "login" | "authenticated">("loading");
const currentUser = ref<PublicUser | null>(null);
const authLoading = ref(false);
const authError = ref<string | null>(null);

const showAccessControl = ref(false);
const users = ref<PublicUser[]>([]);
const apiTokens = ref<PublicApiToken[]>([]);
const newlyCreatedToken = ref<string | null>(null);
const accessLoading = ref(false);
const accessError = ref<string | null>(null);

const data = ref<{
  summary: Summary;
  integrationStatus: { docker: string; uptimeKuma?: string; n8n?: string };
  services: ServiceItem[];
}>({
  summary: { total: 0, online: 0, unhealthy: 0 },
  integrationStatus: { docker: "available" },
  services: [],
});

const webmcpStatus = ref<WebMcpStatus>({
  supported: false,
  registeredCount: 0,
});
const sseStatus = ref<SseConnectionStatus>("disconnected");
const mcpServerStatus = ref<McpServerStatus | null>(null);
let eventSource: EventSource | null = null;

const activeLogs = ref<LogEntry[]>([]);
const logsStreaming = ref(false);
const activeLogFilters = ref<{ query: string; level?: LogLevel }>({ query: "" });
const activeHealthHistory = ref<HealthCheckResult[]>([]);
const currentSelectedId = ref<string | null>(null);
let logsEventSource: EventSource | null = null;
let logReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let postOpRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let lastHandledOperationId: string | null = null;

const assistantResponse = ref<DiagnosticResponse | null>(null);
const assistantLoading = ref(false);
const assistantError = ref<string | null>(null);

const pendingOperation = ref<PendingOperation | null>(null);
const activeAuditLog = ref<AuditEntry[]>([]);
const operationsLoading = ref(false);
const operationsError = ref<string | null>(null);
const activeIncidents = ref<Incident[]>([]);
const uptimeKumaMonitors = ref<UptimeKumaMonitor[]>([]);
const n8nSummary = ref<{ total: number; active: number; failedExecutions: number }>({
  total: 0,
  active: 0,
  failedExecutions: 0,
});
const n8nWorkflows = ref<N8nWorkflow[]>([]);
const n8nExecutions = ref<N8nExecution[]>([]);
const n8nFailedExecutions = ref<N8nExecution[]>([]);
const n8nUnreviewedFailures = ref<number | undefined>(undefined);
const activeN8nExecutionFilter = ref<N8nExecutionFilter>({});

async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 401 && authState.value === "authenticated") {
    handleUnauthorized();
  }
  return res;
}

function resetWorkspaceState() {
  disconnectLogStream();
  eventSource?.close();
  eventSource = null;
  sseStatus.value = "disconnected";
  currentSelectedId.value = null;
  activeLogs.value = [];
  activeHealthHistory.value = [];
  activeAuditLog.value = [];
  pendingOperation.value = null;
  activeIncidents.value = [];
  data.value = {
    summary: { total: 0, online: 0, unhealthy: 0 },
    integrationStatus: { docker: "available" },
    services: [],
  };
  showAccessControl.value = false;
  users.value = [];
  apiTokens.value = [];
  newlyCreatedToken.value = null;
  n8nUnreviewedFailures.value = undefined;
  activeN8nExecutionFilter.value = {};
}

function handleUnauthorized(message = "Session expired. Please sign in again.") {
  resetWorkspaceState();
  currentUser.value = null;
  authState.value = "login";
  authError.value = message;
}

function startAuthenticatedSession(user: PublicUser) {
  currentUser.value = user;
  authState.value = "authenticated";
  authError.value = null;
  loadServices();
  fetchUptimeKumaMonitors();
  fetchN8nData();
  fetchMcpServerStatus();
  initWebMcp();
  connectSse();
}

async function checkAuthStatus() {
  try {
    const res = await fetch("/api/auth/status");
    if (!res.ok) {
      authState.value = "login";
      return;
    }
    const status = (await res.json()) as AuthStatusResponse;
    if (status.authenticated && status.user) {
      startAuthenticatedSession(status.user);
    } else {
      authState.value = status.initialized ? "login" : "setup";
    }
  } catch {
    authState.value = "login";
  }
}

async function handleAuthSubmit(payload: { username: string; password: string }) {
  authLoading.value = true;
  authError.value = null;
  try {
    const endpoint = authState.value === "setup" ? "/api/auth/setup" : "/api/auth/login";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error || "Authentication failed");
    }
    startAuthenticatedSession(body.user as PublicUser);
  } catch (err: any) {
    authError.value = err?.message || "Authentication failed";
  } finally {
    authLoading.value = false;
  }
}

async function handleLogout() {
  try {
    await fetch("/api/auth/logout", { method: "POST" });
  } catch {
    // Ignore logout transport failures
  }
  resetWorkspaceState();
  currentUser.value = null;
  authState.value = "login";
  authError.value = null;
}

async function loadAccessControlData() {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const [usersRes, tokensRes] = await Promise.all([
      apiFetch("/api/auth/users"),
      apiFetch("/api/auth/tokens"),
    ]);
    if (usersRes.ok) {
      users.value = await usersRes.json();
    }
    if (tokensRes.ok) {
      apiTokens.value = await tokensRes.json();
    }
  } catch (err: any) {
    accessError.value = err?.message || "Failed to load access control data";
  } finally {
    accessLoading.value = false;
  }
}

async function handleOpenAccessControl() {
  showAccessControl.value = !showAccessControl.value;
  if (showAccessControl.value) {
    await loadAccessControlData();
  }
}

async function handleCreateUser(payload: { username: string; password: string; role: UserRole }) {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const res = await apiFetch("/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error || "Failed to create user");
    }
    await loadAccessControlData();
  } catch (err: any) {
    accessError.value = err?.message || "Failed to create user";
  } finally {
    accessLoading.value = false;
  }
}

async function handleUpdateUser(
  id: string,
  payload: { role?: UserRole; disabled?: boolean }
) {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const res = await apiFetch(`/api/auth/users/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error || "Failed to update user");
    }
    await loadAccessControlData();
  } catch (err: any) {
    accessError.value = err?.message || "Failed to update user";
  } finally {
    accessLoading.value = false;
  }
}

async function handleDeleteUser(id: string) {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const res = await apiFetch(`/api/auth/users/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const body = await res.json();
      throw new Error(body.error || "Failed to delete user");
    }
    await loadAccessControlData();
  } catch (err: any) {
    accessError.value = err?.message || "Failed to delete user";
  } finally {
    accessLoading.value = false;
  }
}

async function handleCreateToken(payload: { name: string; scope: ApiTokenScope }) {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const res = await apiFetch("/api/auth/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error || "Failed to create token");
    }
    newlyCreatedToken.value = body.plaintextToken;
    await loadAccessControlData();
  } catch (err: any) {
    accessError.value = err?.message || "Failed to create token";
  } finally {
    accessLoading.value = false;
  }
}

async function handleRevokeToken(id: string) {
  accessLoading.value = true;
  accessError.value = null;
  try {
    const res = await apiFetch(`/api/auth/tokens/${id}`, { method: "DELETE" });
    const body = await res.json();
    if (!res.ok) {
      throw new Error(body.error || "Failed to revoke token");
    }
    await loadAccessControlData();
  } catch (err: any) {
    accessError.value = err?.message || "Failed to revoke token";
  } finally {
    accessLoading.value = false;
  }
}

async function fetchN8nData() {
  try {
    const [wfRes, execRes] = await Promise.all([
      apiFetch("/api/n8n/workflows"),
      apiFetch("/api/n8n/executions"),
    ]);
    if (wfRes.ok) {
      const wfPayload = await wfRes.json();
      n8nSummary.value = wfPayload.summary || { total: 0, active: 0, failedExecutions: 0 };
      n8nWorkflows.value = wfPayload.workflows || [];
    }
    if (execRes.ok) {
      const execPayload = await execRes.json();
      n8nExecutions.value = execPayload.executions || [];
      n8nFailedExecutions.value = n8nExecutions.value.filter((e) => e.status === "error");
      n8nUnreviewedFailures.value =
        typeof execPayload.unreviewedFailures === "number"
          ? execPayload.unreviewedFailures
          : undefined;
    }
  } catch (error) {
    console.error("Failed to fetch n8n data", error);
  }
}

async function handleFilterExecutions(filter: N8nExecutionFilter) {
  activeN8nExecutionFilter.value = { ...filter };
  try {
    const params = new URLSearchParams();
    if (filter.workflowId) params.append("workflowId", filter.workflowId);
    if (filter.status) params.append("status", filter.status);
    if (filter.since) params.append("since", filter.since);
    if (filter.unreviewedOnly) params.append("unreviewedOnly", "true");

    const query = params.toString();
    const res = await apiFetch(`/api/n8n/executions${query ? `?${query}` : ""}`);
    if (res.ok) {
      const payload = await res.json();
      n8nExecutions.value = payload.executions || [];
      if (typeof payload.unreviewedFailures === "number") {
        n8nUnreviewedFailures.value = payload.unreviewedFailures;
      }
    }
  } catch (error) {
    console.error("Failed to filter n8n executions", error);
  }
}

async function handleReviewExecution(executionId: string, notes?: string) {
  try {
    const res = await apiFetch(`/api/n8n/executions/${executionId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notes ? { notes } : {}),
    });
    if (res.ok) {
      await handleFilterExecutions(activeN8nExecutionFilter.value);
    }
  } catch (error) {
    console.error("Failed to review n8n execution", error);
  }
}

async function handleReopenExecution(executionId: string) {
  try {
    const res = await apiFetch(`/api/n8n/executions/${executionId}/review`, {
      method: "DELETE",
    });
    if (res.ok) {
      await handleFilterExecutions(activeN8nExecutionFilter.value);
    }
  } catch (error) {
    console.error("Failed to reopen n8n execution", error);
  }
}

async function handleFilterFailedExecutions(filter: N8nFailedExecutionFilter) {
  try {
    const params = new URLSearchParams();
    if (filter.workflowId) params.append("workflowId", filter.workflowId);
    if (filter.since) params.append("since", filter.since);

    const query = params.toString();
    const res = await apiFetch(`/api/n8n/executions/failed${query ? `?${query}` : ""}`);
    if (res.ok) {
      const payload = await res.json();
      n8nFailedExecutions.value = payload.executions || [];
    }
  } catch (error) {
    console.error("Failed to filter n8n failed executions", error);
  }
}

async function fetchMcpServerStatus() {
  try {
    const res = await apiFetch("/api/mcp/status");
    if (res.ok) {
      mcpServerStatus.value = await res.json();
    }
  } catch (error) {
    console.error("Failed to fetch MCP server status", error);
  }
}

async function fetchPendingOperations(serviceId: string) {
  try {
    const res = await apiFetch(`/api/operations/pending?serviceId=${serviceId}`);
    if (res.ok) {
      const pending: PendingOperation[] = await res.json();
      pendingOperation.value = pending[0] ?? null;
    }
  } catch (error) {
    console.error("Failed to fetch pending operations", error);
  }
}

async function fetchUptimeKumaMonitors() {
  try {
    const res = await apiFetch("/api/uptime-kuma/monitors");
    if (res.ok) {
      const payload = await res.json();
      uptimeKumaMonitors.value = payload.monitors || [];
    }
  } catch (error) {
    console.error("Failed to fetch Uptime Kuma monitors", error);
  }
}

async function handleLinkMonitor(monitorId: string, serviceId: string) {
  try {
    const res = await apiFetch(`/api/uptime-kuma/monitors/${monitorId}/link`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId }),
    });
    if (res.ok) {
      await fetchUptimeKumaMonitors();
      await loadServices();
    }
  } catch (error) {
    console.error("Failed to link Uptime Kuma monitor", error);
  }
}

async function fetchIncidents(serviceId?: string) {
  try {
    const url = serviceId ? `/api/incidents?serviceId=${serviceId}` : "/api/incidents";
    const res = await apiFetch(url);
    if (res.ok) {
      activeIncidents.value = await res.json();
    }
  } catch (error) {
    console.error("Failed to fetch incidents", error);
  }
}

async function handleCreateIncident(input: CreateIncidentInput) {
  try {
    const res = await apiFetch("/api/incidents", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (res.ok) {
      await fetchIncidents(input.serviceId);
    }
  } catch (error) {
    console.error("Failed to create incident", error);
  }
}

async function handleUpdateIncident(id: string, input: UpdateIncidentInput) {
  try {
    const res = await apiFetch(`/api/incidents/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    if (res.ok) {
      if (currentSelectedId.value) {
        await fetchIncidents(currentSelectedId.value);
      } else {
        await fetchIncidents();
      }
    }
  } catch (error) {
    console.error("Failed to update incident", error);
  }
}

async function fetchAuditLog(serviceId?: string) {
  try {
    const url = serviceId ? `/api/audit?serviceId=${serviceId}` : "/api/audit";
    const res = await apiFetch(url);
    if (res.ok) {
      activeAuditLog.value = await res.json();
    }
  } catch (error) {
    console.error("Failed to fetch audit log", error);
  }
}

async function handleRequestAction(action: OperationAction, serviceId: string) {
  operationsLoading.value = true;
  operationsError.value = null;
  try {
    const res = await apiFetch("/api/operations/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ serviceId, action }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to request operation");
    }
    pendingOperation.value = data.operation;
  } catch (err: any) {
    operationsError.value = err?.message || "Operation request failed";
  } finally {
    operationsLoading.value = false;
  }
}

async function handleConfirmOperation(operationId: string, confirmationToken: string) {
  operationsLoading.value = true;
  operationsError.value = null;
  try {
    const res = await apiFetch(`/api/operations/${operationId}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmationToken }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to confirm operation");
    }
    pendingOperation.value = null;
    if (currentSelectedId.value) {
      await handlePostOperationSync(
        currentSelectedId.value,
        data.operation?.action,
        operationId
      );
    } else {
      await loadServices();
    }
  } catch (err: any) {
    operationsError.value = err?.message || "Operation confirmation failed";
  } finally {
    operationsLoading.value = false;
  }
}

function handleCancelOperation() {
  pendingOperation.value = null;
  operationsError.value = null;
}

async function handleAskAiAssistant(query: string, serviceId?: string) {
  assistantLoading.value = true;
  assistantError.value = null;
  try {
    const res = await apiFetch("/api/assistant/diagnose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, serviceId }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || "Failed to execute diagnostic inquiry");
    }
    assistantResponse.value = data;
  } catch (err: any) {
    assistantError.value = err?.message || "Assistant error";
  } finally {
    assistantLoading.value = false;
  }
}

async function initWebMcp() {
  try {
    const res = await apiFetch("/api/tools");
    if (res.ok) {
      const { tools } = await res.json();
      const result = await registerWebMcpTools({ tools });
      webmcpStatus.value = {
        supported: result.supported,
        registeredCount: result.registeredTools.length,
      };

      if (!result.supported) {
        setTimeout(async () => {
          const retry = await registerWebMcpTools({ tools });
          if (retry.supported) {
            webmcpStatus.value = {
              supported: true,
              registeredCount: retry.registeredTools.length,
            };
          }
        }, 500);
      }
    }
  } catch (error) {
    console.warn("Failed to initialize WebMCP tools", error);
  }
}

async function loadServices() {
  try {
    const res = await apiFetch("/api/services");
    if (res.ok) {
      const nextData = await res.json();
      if (currentSelectedId.value) {
        const prevSelected = data.value.services.find(
          (s) => s.id === currentSelectedId.value
        );
        if (prevSelected?.metrics) {
          const nextIdx = nextData.services.findIndex(
            (s: ServiceItem) => s.id === currentSelectedId.value
          );
          if (nextIdx !== -1 && !nextData.services[nextIdx].metrics) {
            nextData.services[nextIdx].metrics = prevSelected.metrics;
          }
        }
      }
      data.value = nextData;
    }
  } catch (error) {
    console.error("Failed to fetch services", error);
  }
}

async function refreshSelectedServiceDetail(serviceId: string): Promise<ServiceItem | null> {
  try {
    const res = await apiFetch(`/api/services/${serviceId}`);
    if (res.ok) {
      const detailed = (await res.json()) as ServiceItem;
      const idx = data.value.services.findIndex((s) => s.id === serviceId);
      if (idx !== -1) {
        data.value.services[idx] = detailed;
      }
      return detailed;
    }
  } catch (error) {
    console.error("Failed to refresh service details", error);
  }
  return null;
}

async function handlePostOperationSync(
  serviceId: string,
  action?: string,
  operationId?: string
) {
  if (operationId && lastHandledOperationId === operationId) {
    return;
  }
  if (operationId) {
    lastHandledOperationId = operationId;
  }

  await loadServices();
  await fetchAuditLog(serviceId);
  await refreshSelectedServiceDetail(serviceId);

  if (action === "start" || action === "restart") {
    await connectLogStream(serviceId, activeLogFilters.value, {
      preserveUntilFirstLog: true,
    });
    schedulePostOperationRefresh(serviceId);
  } else if (action === "stop") {
    if (!logsEventSource) {
      await fetchLogs(serviceId, activeLogFilters.value);
    }
    schedulePostOperationRefresh(serviceId);
  }
}

function schedulePostOperationRefresh(serviceId: string) {
  if (postOpRefreshTimer) {
    clearTimeout(postOpRefreshTimer);
  }
  postOpRefreshTimer = setTimeout(() => {
    postOpRefreshTimer = null;
    if (currentSelectedId.value === serviceId) {
      void loadServices();
      void refreshSelectedServiceDetail(serviceId);
    }
  }, 1000);
}

async function handleRegister(payload: { name: string; externalId: string; integration: string }) {
  try {
    const res = await apiFetch("/api/services", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      await loadServices();
    }
  } catch (error) {
    console.error("Failed to register service", error);
  }
}

async function handleUpdateService(
  id: string,
  payload: { name: string; externalId: string }
) {
  const prevExternalId = data.value.services.find((s) => s.id === id)?.externalId;
  try {
    const res = await apiFetch(`/api/services/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      await loadServices();
      if (currentSelectedId.value === id) {
        await refreshSelectedServiceDetail(id);
        if (prevExternalId !== payload.externalId) {
          await connectLogStream(id, activeLogFilters.value);
        }
      }
    }
  } catch (error) {
    console.error("Failed to update service", error);
  }
}

async function handleDeleteService(id: string) {
  try {
    const res = await apiFetch(`/api/services/${id}`, {
      method: "DELETE",
    });
    if (res.ok) {
      if (currentSelectedId.value === id) {
        handleDeselectService();
      }
      await Promise.all([loadServices(), fetchUptimeKumaMonitors()]);
    }
  } catch (error) {
    console.error("Failed to delete service", error);
  }
}

async function handleSelectService(service: ServiceItem) {
  currentSelectedId.value = service.id;
  activeLogFilters.value = { query: "" };
  try {
    await refreshSelectedServiceDetail(service.id);
    await connectLogStream(service.id);
    await fetchHealthHistory(service.id);
    await fetchAuditLog(service.id);
    await fetchIncidents(service.id);
    await fetchUptimeKumaMonitors();
    await fetchPendingOperations(service.id);
  } catch (error) {
    console.error("Failed to fetch service details", error);
  }
}

function handleDeselectService() {
  currentSelectedId.value = null;
  disconnectLogStream();
}

async function fetchHealthHistory(serviceId: string) {
  try {
    const res = await apiFetch(`/api/services/${serviceId}/health-checks`);
    if (res.ok) {
      const histData = await res.json();
      activeHealthHistory.value = histData.history || [];
    }
  } catch (error) {
    console.error("Failed to fetch health checks history", error);
  }
}

async function handleRunHealthCheck(serviceId: string) {
  try {
    const res = await apiFetch(`/api/services/${serviceId}/health-check`, {
      method: "POST",
    });
    if (res.ok) {
      await loadServices();
      await fetchHealthHistory(serviceId);
      if (currentSelectedId.value === serviceId) {
        await refreshSelectedServiceDetail(serviceId);
      }
    }
  } catch (error) {
    console.error("Failed to execute health check", error);
  }
}

async function fetchLogs(serviceId: string, filters?: { query?: string; level?: LogLevel }) {
  try {
    const params = new URLSearchParams();
    if (filters?.query) params.append("query", filters.query);
    if (filters?.level) params.append("level", filters.level);

    const res = await apiFetch(`/api/services/${serviceId}/logs?${params.toString()}`);
    if (res.ok) {
      const logData = await res.json();
      activeLogs.value = logData.entries || [];
    }
  } catch (error) {
    console.error("Failed to fetch logs", error);
  }
}

function disconnectLogStream() {
  if (logReconnectTimer) {
    clearTimeout(logReconnectTimer);
    logReconnectTimer = null;
  }
  logsEventSource?.close();
  logsEventSource = null;
  logsStreaming.value = false;
}

async function connectLogStream(
  serviceId: string,
  filters?: { query?: string; level?: LogLevel },
  options?: { preserveUntilFirstLog?: boolean }
) {
  disconnectLogStream();

  if (typeof EventSource === "undefined") {
    await fetchLogs(serviceId, filters);
    return;
  }

  let replaceOnFirstLog = Boolean(options?.preserveUntilFirstLog);
  if (!replaceOnFirstLog) {
    activeLogs.value = [];
  }

  const params = new URLSearchParams({ tail: "100" });
  if (filters?.query) params.append("query", filters.query);
  if (filters?.level) params.append("level", filters.level);

  const source = new EventSource(`/api/services/${serviceId}/logs/stream?${params.toString()}`);
  logsEventSource = source;

  source.onopen = () => {
    if (logsEventSource === source) {
      logsStreaming.value = true;
    }
  };

  source.addEventListener("connected", () => {
    if (logsEventSource === source) {
      logsStreaming.value = true;
    }
  });

  source.addEventListener("log", (event) => {
    if (logsEventSource !== source) return;
    try {
      const entry = JSON.parse((event as MessageEvent).data) as LogEntry;
      if (replaceOnFirstLog) {
        activeLogs.value = [entry];
        replaceOnFirstLog = false;
      } else {
        const next = [...activeLogs.value, entry];
        activeLogs.value = next.length > 500 ? next.slice(-500) : next;
      }
    } catch {
      // Ignore malformed SSE log payload
    }
  });

  source.addEventListener("stream.ended", async () => {
    if (logsEventSource !== source) return;
    logsStreaming.value = false;
    source.close();
    logsEventSource = null;

    if (currentSelectedId.value !== serviceId) {
      return;
    }

    const detailed = await refreshSelectedServiceDetail(serviceId);
    if (
      currentSelectedId.value === serviceId &&
      detailed &&
      (detailed.status === "running" || detailed.status === "unhealthy")
    ) {
      logReconnectTimer = setTimeout(() => {
        logReconnectTimer = null;
        if (currentSelectedId.value === serviceId) {
          void connectLogStream(serviceId, activeLogFilters.value, {
            preserveUntilFirstLog: true,
          });
        }
      }, 1500);
    }
  });

  source.onerror = () => {
    if (logsEventSource === source) {
      logsStreaming.value = false;
      source.close();
      logsEventSource = null;
    }
  };
}

async function handleFilterLogs(filters: { query: string; level?: LogLevel }) {
  activeLogFilters.value = filters;
  if (currentSelectedId.value) {
    await connectLogStream(currentSelectedId.value, filters);
  }
}

function parseSseData(event: Event): { data?: Record<string, unknown> } | null {
  try {
    return JSON.parse((event as MessageEvent).data);
  } catch {
    return null;
  }
}

function connectSse() {
  if (typeof EventSource === "undefined") {
    return;
  }

  eventSource?.close();
  eventSource = new EventSource("/api/events");

  eventSource.onopen = () => {
    sseStatus.value = "connected";
  };

  eventSource.onerror = () => {
    sseStatus.value =
      eventSource?.readyState === EventSource.CLOSED ? "disconnected" : "reconnecting";
  };

  eventSource.addEventListener("connected", () => {
    sseStatus.value = "connected";
  });

  eventSource.addEventListener("service.registered", () => {
    void loadServices();
  });

  eventSource.addEventListener("service.updated", (event) => {
    void loadServices();
    const payload = parseSseData(event);
    if (
      currentSelectedId.value &&
      payload?.data?.serviceId === currentSelectedId.value
    ) {
      void refreshSelectedServiceDetail(currentSelectedId.value);
    }
  });

  eventSource.addEventListener("service.deleted", (event) => {
    const payload = parseSseData(event);
    if (
      currentSelectedId.value &&
      payload?.data?.serviceId === currentSelectedId.value
    ) {
      handleDeselectService();
    }
    void loadServices();
    void fetchUptimeKumaMonitors();
  });

  eventSource.addEventListener("health.checked", (event) => {
    void loadServices();
    const payload = parseSseData(event);
    if (
      currentSelectedId.value &&
      payload?.data?.serviceId === currentSelectedId.value
    ) {
      void fetchHealthHistory(currentSelectedId.value);
    }
  });

  const handleOperationEvent = (event: Event) => {
    void loadServices();
    const payload = parseSseData(event);
    if (
      currentSelectedId.value &&
      (!payload?.data?.serviceId || payload.data.serviceId === currentSelectedId.value)
    ) {
      if (event.type === "operation.confirmed") {
        const action =
          typeof payload?.data?.action === "string" ? payload.data.action : undefined;
        const operationId =
          typeof payload?.data?.operationId === "string" ? payload.data.operationId : undefined;
        void fetchPendingOperations(currentSelectedId.value);
        void handlePostOperationSync(currentSelectedId.value, action, operationId);
      } else {
        void fetchPendingOperations(currentSelectedId.value);
        void fetchAuditLog(currentSelectedId.value);
      }
    }
  };

  eventSource.addEventListener("operation.requested", handleOperationEvent);
  eventSource.addEventListener("operation.confirmed", handleOperationEvent);
  eventSource.addEventListener("audit.recorded", handleOperationEvent);

  const handleIncidentEvent = () => {
    void fetchIncidents(currentSelectedId.value ?? undefined);
  };

  eventSource.addEventListener("incident.created", handleIncidentEvent);
  eventSource.addEventListener("incident.updated", handleIncidentEvent);

  eventSource.addEventListener("monitor.linked", () => {
    void fetchUptimeKumaMonitors();
    void loadServices();
  });

  eventSource.addEventListener("n8n.execution.reviewed", () => {
    void handleFilterExecutions(activeN8nExecutionFilter.value);
  });
}

onMounted(() => {
  void checkAuthStatus();
});

onUnmounted(() => {
  if (postOpRefreshTimer) {
    clearTimeout(postOpRefreshTimer);
    postOpRefreshTimer = null;
  }
  disconnectLogStream();
  eventSource?.close();
  eventSource = null;
});
</script>

<style>
body {
  margin: 0;
  font-family: system-ui, -apple-system, sans-serif;
  background-color: #0f172a;
  color: #f8fafc;
}
.container {
  max-width: 900px;
  margin: 0 auto;
  padding: 2rem 1rem;
}
.header-main {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.header-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  align-items: center;
}
.auth-loading {
  text-align: center;
  padding: 3rem 1rem;
  color: #94a3b8;
}
.user-badge {
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  font-size: 0.85rem;
  font-weight: 600;
  background: #1e293b;
  color: #e2e8f0;
  border: 1px solid #475569;
}
.access-control-btn,
.logout-btn {
  padding: 0.3rem 0.65rem;
  font-size: 0.85rem;
}
.logout-btn {
  background: #334155;
}
.logout-btn:hover {
  background: #475569;
}
.sse-status,
.webmcp-status,
.mcp-server-status {
  padding: 0.3rem 0.65rem;
  border-radius: 6px;
  font-size: 0.85rem;
  font-weight: 600;
}
.sse-status.connected,
.webmcp-status.active,
.mcp-server-status.active {
  background: #064e3b;
  color: #6ee7b7;
  border: 1px solid #059669;
}
.sse-status.reconnecting {
  background: #78350f;
  color: #fde68a;
  border: 1px solid #d97706;
}
.sse-status.disconnected,
.webmcp-status.inactive,
.mcp-server-status.inactive {
  background: #1e293b;
  color: #94a3b8;
  border: 1px solid #334155;
}
.summary-cards {
  display: flex;
  gap: 1rem;
  margin: 1.5rem 0;
}
.card {
  flex: 1;
  background: #1e293b;
  padding: 1rem;
  border-radius: 8px;
  border: 1px solid #334155;
  font-weight: bold;
}
.banner.warning {
  background: #7f1d1d;
  color: #fca5a5;
  padding: 0.75rem;
  border-radius: 6px;
  margin: 1rem 0;
}
.service-registration form {
  display: flex;
  gap: 0.5rem;
  margin: 1.5rem 0;
}
input {
  flex: 1;
  padding: 0.6rem;
  background: #1e293b;
  border: 1px solid #334155;
  border-radius: 6px;
  color: #fff;
}
button {
  padding: 0.6rem 1.2rem;
  background: #2563eb;
  border: none;
  border-radius: 6px;
  color: #fff;
  cursor: pointer;
  font-weight: 600;
}
button:hover {
  background: #1d4ed8;
}
ul {
  list-style: none;
  padding: 0;
  margin: 0;
}
.service-item {
  background: #1e293b;
  padding: 0.75rem 1rem;
  margin-bottom: 0.5rem;
  border-radius: 6px;
  border: 1px solid #334155;
  cursor: pointer;
  transition: background 0.15s ease;
}
.service-item:hover {
  background: #273549;
}
.service-status {
  padding: 0.2rem 0.5rem;
  border-radius: 4px;
  font-size: 0.85rem;
  text-transform: uppercase;
  background: #334155;
}
.service-latency {
  background: #0f172a;
  border: 1px solid #334155;
  color: #94a3b8;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
  padding: 0.15rem 0.4rem;
  border-radius: 4px;
}
.service-failures {
  background: #7f1d1d;
  color: #fca5a5;
  font-size: 0.8rem;
  padding: 0.15rem 0.4rem;
  border-radius: 4px;
}
.service-detail-panel {
  background: #1e293b;
  border: 1px solid #3b82f6;
  border-radius: 8px;
  padding: 1.25rem;
  margin-top: 1.5rem;
}
.panel-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.close-btn {
  background: transparent;
  border: none;
  font-size: 1.2rem;
  cursor: pointer;
  color: #94a3b8;
  padding: 0.2rem 0.5rem;
}
.close-btn:hover {
  color: #fff;
  background: #334155;
}
.metrics-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 1rem;
  margin-top: 1rem;
}
.metric-item {
  background: #0f172a;
  padding: 0.75rem;
  border-radius: 6px;
  border: 1px solid #334155;
}
.metrics-notice {
  margin-top: 1rem;
  color: #94a3b8;
}
</style>
