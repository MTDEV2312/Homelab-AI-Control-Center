// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import App from "../../src/App.vue";

class MockEventSource {
  static instances: MockEventSource[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;

  url: string;
  readyState = MockEventSource.OPEN;
  onopen: ((ev: Event) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  private listeners = new Map<string, ((ev: Event) => void)[]>();
  closed = false;

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: Event) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  emit(type: string, data?: unknown) {
    const payload = data === undefined ? "{}" : JSON.stringify(data);
    const event = new MessageEvent(type, { data: payload });
    if (type === "open" && this.onopen) {
      this.onopen(event);
    }
    if (type === "error" && this.onerror) {
      this.onerror(event);
    }
    for (const cb of this.listeners.get(type) ?? []) {
      cb(event);
    }
  }

  close() {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }
}

describe("App live log streaming & stopped container stability", () => {
  const originalEventSource = globalThis.EventSource;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    MockEventSource.instances = [];
    vi.useFakeTimers();
    (globalThis as any).EventSource = MockEventSource;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.EventSource = originalEventSource;
    globalThis.fetch = originalFetch;
  });

  it("does not loop log stream reconnects or clear logs when a container is stopped, and resumes on start", async () => {
    let currentStatus: "running" | "stopped" = "stopped";

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: {
              id: "u-admin",
              username: "admin",
              role: "admin",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: 1, online: currentStatus === "running" ? 1 : 0, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: [
              {
                id: "srv-1",
                name: "jellyfin",
                externalId: "jf-ctr",
                integration: "docker",
                status: currentStatus,
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services/srv-1") {
        return new Response(
          JSON.stringify({
            id: "srv-1",
            name: "jellyfin",
            externalId: "jf-ctr",
            integration: "docker",
            status: currentStatus,
            metrics: { available: false, reason: "Container is not running" },
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/services/srv-1/health-checks")) {
        return new Response(JSON.stringify({ serviceId: "srv-1", history: [] }), { status: 200 });
      }
      if (url.startsWith("/api/services/srv-1/logs?")) {
        return new Response(JSON.stringify({ serviceId: "srv-1", entries: [] }), { status: 200 });
      }
      if (url.startsWith("/api/uptime-kuma")) {
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({ summary: { total: 0, active: 0, failedExecutions: 0 }, workflows: [] }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions/failed")) {
        return new Response(JSON.stringify({ executions: [] }), { status: 200 });
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    // Select stopped service -> opens one log stream
    await wrapper.find(".service-item").trigger("click");
    await flushPromises();

    const logStreams = () =>
      MockEventSource.instances.filter((es) => es.url.includes("/logs/stream"));
    expect(logStreams()).toHaveLength(1);

    const firstStream = logStreams()[0];
    firstStream.emit("connected", { serviceId: "srv-1" });
    firstStream.emit("log", {
      timestamp: "2026-11-28T21:48:00.000Z",
      level: "info",
      message: "Jellyfin shutdown complete",
    });
    await flushPromises();

    expect(wrapper.text()).toContain("Jellyfin shutdown complete");

    // Docker finishes dumping logs and closes stream while container is stopped
    firstStream.emit("stream.ended", { serviceId: "srv-1", reason: "container_stream_ended" });
    await flushPromises();

    // Advance timers 5 seconds: must NOT reconnect or wipe existing logs
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();

    expect(logStreams()).toHaveLength(1);
    expect(wrapper.text()).toContain("Jellyfin shutdown complete");
    expect(wrapper.find(".logs-stream-badge").text()).toBe("Snapshot");

    // When container is started via operation.confirmed, a fresh live log stream opens
    currentStatus = "running";
    const mainSse = MockEventSource.instances.find((es) => es.url === "/api/events")!;
    mainSse.emit("operation.confirmed", {
      id: "99",
      type: "operation.confirmed",
      timestamp: "2026-11-28T21:49:00.000Z",
      data: { operationId: "op-start-1", serviceId: "srv-1", action: "start", outcome: "success" },
    });
    await flushPromises();

    expect(logStreams()).toHaveLength(2);
  });

  it("gates unauthenticated users behind AuthGate without opening SSE or fetching services until authenticated", async () => {
    const requestedUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      requestedUrls.push(url);

      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({ initialized: false, authenticated: false, user: null }),
          { status: 200 }
        );
      }
      if (url === "/api/auth/setup") {
        return new Response(
          JSON.stringify({
            user: {
              id: "u-admin",
              username: "alice",
              role: "admin",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 201 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: 0, online: 0, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: [],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/uptime-kuma")) {
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({ summary: { total: 0, active: 0, failedExecutions: 0 }, workflows: [] }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions/failed")) {
        return new Response(JSON.stringify({ executions: [] }), { status: 200 });
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    expect(wrapper.find(".auth-gate").exists()).toBe(true);
    expect(MockEventSource.instances).toHaveLength(0);
    expect(requestedUrls).toEqual(["/api/auth/status"]);

    await wrapper.find("#auth-username").setValue("alice");
    await wrapper.find("#auth-password").setValue("super-secret-123");
    await wrapper.find("form").trigger("submit.prevent");
    await flushPromises();

    expect(wrapper.find(".auth-gate").exists()).toBe(false);
    expect(wrapper.text()).toContain("alice · admin");
    expect(requestedUrls).toContain("/api/auth/setup");
    expect(requestedUrls).toContain("/api/services");
    expect(MockEventSource.instances.some((es) => es.url === "/api/events")).toBe(true);
  });

  it("submits PATCH /api/services/:id from App, refreshes service details, and reconnects live logs when container externalId changes", async () => {
    const service = {
      id: "srv-1",
      name: "jellyfin",
      externalId: "jf-v1",
      integration: "docker",
      status: "running" as const,
    };
    const patchCalls: { url: string; body: unknown }[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: {
              id: "u-admin",
              username: "admin",
              role: "admin",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: 1, online: 1, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: [{ ...service }],
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services/srv-1" && init?.method === "PATCH") {
        const parsedBody = JSON.parse(String(init.body));
        patchCalls.push({ url, body: parsedBody });
        if (parsedBody.name) service.name = parsedBody.name;
        if (parsedBody.externalId) service.externalId = parsedBody.externalId;
        return new Response(JSON.stringify({ ...service }), { status: 200 });
      }
      if (url === "/api/services/srv-1") {
        return new Response(
          JSON.stringify({
            ...service,
            metrics: { available: false, reason: "No metrics" },
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/services/srv-1/health-checks")) {
        return new Response(JSON.stringify({ serviceId: "srv-1", history: [] }), { status: 200 });
      }
      if (url.startsWith("/api/uptime-kuma")) {
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({ summary: { total: 0, active: 0, failedExecutions: 0 }, workflows: [] }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions/failed")) {
        return new Response(JSON.stringify({ executions: [] }), { status: 200 });
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    const logStreams = () =>
      MockEventSource.instances.filter((es) => es.url.includes("/logs/stream"));

    await wrapper.find(".service-item").trigger("click");
    await flushPromises();
    expect(logStreams()).toHaveLength(1);

    await wrapper.find('[data-action="edit-service"]').trigger("click");
    await wrapper.find("input#edit-service-name").setValue("Jellyfin Media");
    await wrapper.find("input#edit-service-external-id").setValue("jf-v2");
    await wrapper.find(".service-edit-form").trigger("submit.prevent");
    await flushPromises();

    expect(patchCalls).toEqual([
      {
        url: "/api/services/srv-1",
        body: { name: "Jellyfin Media", externalId: "jf-v2" },
      },
    ]);
    expect(wrapper.text()).toContain("Jellyfin Media");
    expect(wrapper.text()).toContain("Container: jf-v2");
    expect(logStreams()).toHaveLength(2);

    service.name = "Jellyfin SSE";
    const mainSse = MockEventSource.instances.find((es) => es.url === "/api/events")!;
    mainSse.emit("service.updated", {
      id: "100",
      type: "service.updated",
      timestamp: "2026-12-06T21:20:00Z",
      data: { serviceId: "srv-1", name: "Jellyfin SSE", externalId: "jf-v2" },
    });
    await flushPromises();

    expect(wrapper.text()).toContain("Jellyfin SSE");
  });

  it("submits DELETE /api/services/:id from App, closes detail panel, disconnects live log stream, refreshes services/monitors, and syncs on SSE service.deleted", async () => {
    const services = [
      { id: "srv-1", name: "bazarr", externalId: "bazarr-ctr", integration: "docker", status: "running" as const },
      { id: "srv-2", name: "jellyfin", externalId: "jellyfin-ctr", integration: "docker", status: "running" as const },
    ];
    const deleteCalls: string[] = [];
    let monitorFetchCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: {
              id: "u-admin",
              username: "admin",
              role: "admin",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: services.length, online: services.length, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: services.map((s) => ({ ...s })),
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/services/") && init?.method === "DELETE") {
        const targetId = url.slice("/api/services/".length);
        deleteCalls.push(url);
        const idx = services.findIndex((s) => s.id === targetId);
        if (idx !== -1) {
          services.splice(idx, 1);
        }
        return new Response(JSON.stringify({ deleted: true, id: targetId }), { status: 200 });
      }
      if (url === "/api/services/srv-1" || url === "/api/services/srv-2") {
        const targetId = url.slice("/api/services/".length);
        const found = services.find((s) => s.id === targetId);
        return found
          ? new Response(
              JSON.stringify({ ...found, metrics: { available: false, reason: "No metrics" } }),
              { status: 200 }
            )
          : new Response(JSON.stringify({ message: "Service not found" }), { status: 404 });
      }
      if (/^\/api\/services\/[^/]+\/health-checks/.test(url)) {
        return new Response(JSON.stringify({ serviceId: "srv-1", history: [] }), { status: 200 });
      }
      if (url.startsWith("/api/uptime-kuma/monitors")) {
        monitorFetchCount += 1;
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({ summary: { total: 0, active: 0, failedExecutions: 0 }, workflows: [] }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions/failed")) {
        return new Response(JSON.stringify({ executions: [] }), { status: 200 });
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    const logStreams = () =>
      MockEventSource.instances.filter((es) => es.url.includes("/logs/stream"));
    const initialMonitorFetches = monitorFetchCount;

    await wrapper.findAll(".service-item")[0].trigger("click");
    await flushPromises();
    expect(logStreams()).toHaveLength(1);
    expect(logStreams()[0].closed).toBe(false);

    await wrapper.find('[data-action="delete-service"]').trigger("click");
    await wrapper.find('[data-action="confirm-delete-service"]').trigger("click");
    await flushPromises();

    expect(deleteCalls).toEqual(["/api/services/srv-1"]);
    expect(logStreams()[0].closed).toBe(true);
    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
    expect(wrapper.text()).not.toContain("bazarr");
    expect(wrapper.text()).toContain("jellyfin");
    expect(monitorFetchCount).toBeGreaterThan(initialMonitorFetches);

    await wrapper.findAll(".service-item")[0].trigger("click");
    await flushPromises();
    expect(logStreams()).toHaveLength(2);
    expect(logStreams()[1].closed).toBe(false);

    services.splice(0, services.length);
    const mainSse = MockEventSource.instances.find((es) => es.url === "/api/events")!;
    mainSse.emit("service.deleted", {
      id: "101",
      type: "service.deleted",
      timestamp: "2026-12-11T18:15:00Z",
      data: { serviceId: "srv-2", name: "jellyfin" },
    });
    await flushPromises();

    expect(logStreams()[1].closed).toBe(true);
    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
    expect(wrapper.findAll(".service-item")).toHaveLength(0);
  });

  it("loads full n8n execution history in App and queries GET /api/n8n/executions when workflow or status filters change", async () => {
    const executionRequests: string[] = [];
    const allExecutions = [
      {
        id: "ex-1",
        workflowId: "wf-1",
        workflowName: "Nightly Backup",
        status: "success" as const,
        startedAt: "2026-11-16T10:00:00Z",
        stoppedAt: "2026-11-16T10:00:05Z",
      },
      {
        id: "ex-2",
        workflowId: "wf-2",
        workflowName: "Webhook Relay",
        status: "error" as const,
        startedAt: "2026-11-16T12:00:00Z",
        errorMessage: "Timeout",
      },
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: {
              id: "u-admin",
              username: "admin",
              role: "admin",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: 0, online: 0, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: [],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/uptime-kuma/monitors")) {
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({
            integrationStatus: "available",
            summary: { total: 2, active: 2, failedExecutions: 1 },
            workflows: [
              { id: "wf-1", name: "Nightly Backup", active: true, lastExecutionStatus: "success" },
              { id: "wf-2", name: "Webhook Relay", active: true, lastExecutionStatus: "error" },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions") && !url.startsWith("/api/n8n/executions/failed")) {
        executionRequests.push(url);
        const parsed = new URL(url, "http://localhost");
        const wfId = parsed.searchParams.get("workflowId");
        const status = parsed.searchParams.get("status");
        const filtered = allExecutions.filter(
          (ex) => (!wfId || ex.workflowId === wfId) && (!status || ex.status === status)
        );
        return new Response(
          JSON.stringify({ integrationStatus: "available", executions: filtered }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/n8n/executions/failed")) {
        return new Response(JSON.stringify({ executions: [] }), { status: 200 });
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    await wrapper.find('[data-section="n8n"]').trigger("click");
    await flushPromises();

    expect(executionRequests[0]).toBe("/api/n8n/executions");
    expect(wrapper.find('[data-execution-id="ex-1"]').exists()).toBe(true);
    expect(wrapper.find('[data-execution-id="ex-2"]').exists()).toBe(true);

    await wrapper.find('select[data-field="statusFilter"]').setValue("error");
    await flushPromises();

    expect(executionRequests).toContain("/api/n8n/executions?status=error");
    expect(wrapper.find('[data-execution-id="ex-2"]').exists()).toBe(true);
    expect(wrapper.find('[data-execution-id="ex-1"]').exists()).toBe(false);

    await wrapper.find('select[data-field="workflowFilter"]').setValue("wf-2");
    await flushPromises();

    expect(executionRequests).toContain("/api/n8n/executions?workflowId=wf-2&status=error");
  });

  it("wires n8n execution review and reopen actions, unreviewedOnly filter, and n8n.execution.reviewed SSE refresh in App", async () => {
    const executionRequests: string[] = [];
    const reviewCalls: Array<{ url: string; method: string; body?: unknown }> = [];
    const reviews = new Map<
      string,
      { executionId: string; reviewedBy: string; reviewedAt: string; notes?: string }
    >();

    const baseExecutions = [
      {
        id: "ex-1",
        workflowId: "wf-1",
        workflowName: "Nightly Backup",
        status: "success" as const,
        startedAt: "2026-11-16T10:00:00Z",
      },
      {
        id: "ex-2",
        workflowId: "wf-2",
        workflowName: "Webhook Relay",
        status: "error" as const,
        startedAt: "2026-11-16T12:00:00Z",
        errorMessage: "Timeout",
      },
      {
        id: "ex-3",
        workflowId: "wf-2",
        workflowName: "Webhook Relay",
        status: "error" as const,
        startedAt: "2026-11-16T14:00:00Z",
        errorMessage: "502 Bad Gateway",
      },
    ];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "/api/auth/status") {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: true,
            user: {
              id: "u-op",
              username: "bob",
              role: "operator",
              disabled: false,
              createdAt: "2026-12-01T00:00:00Z",
              updatedAt: "2026-12-01T00:00:00Z",
            },
          }),
          { status: 200 }
        );
      }
      if (url === "/api/services") {
        return new Response(
          JSON.stringify({
            summary: { total: 0, online: 0, unhealthy: 0 },
            integrationStatus: { docker: "available" },
            services: [],
          }),
          { status: 200 }
        );
      }
      if (url.startsWith("/api/uptime-kuma/monitors")) {
        return new Response(JSON.stringify({ integrationStatus: "available", monitors: [] }), {
          status: 200,
        });
      }
      if (url.startsWith("/api/n8n/workflows")) {
        return new Response(
          JSON.stringify({
            integrationStatus: "available",
            summary: { total: 2, active: 2, failedExecutions: 2 },
            workflows: [
              { id: "wf-1", name: "Nightly Backup", active: true, lastExecutionStatus: "success" },
              { id: "wf-2", name: "Webhook Relay", active: true, lastExecutionStatus: "error" },
            ],
          }),
          { status: 200 }
        );
      }
      const reviewMatch = /^\/api\/n8n\/executions\/([^/]+)\/review$/.exec(url);
      if (reviewMatch && method === "POST") {
        const executionId = reviewMatch[1];
        const parsedBody = init?.body ? JSON.parse(String(init.body)) : {};
        reviewCalls.push({ url, method, body: parsedBody });
        const review = {
          executionId,
          reviewedBy: "bob",
          reviewedAt: "2026-12-11T18:20:00Z",
          ...(parsedBody.notes ? { notes: parsedBody.notes } : {}),
        };
        reviews.set(executionId, review);
        return new Response(JSON.stringify({ review }), { status: 200 });
      }
      if (reviewMatch && method === "DELETE") {
        const executionId = reviewMatch[1];
        reviewCalls.push({ url, method });
        const reopened = reviews.delete(executionId);
        return new Response(JSON.stringify({ executionId, reopened }), { status: 200 });
      }
      if (url.startsWith("/api/n8n/executions") && !url.startsWith("/api/n8n/executions/failed")) {
        executionRequests.push(url);
        const parsed = new URL(url, "http://localhost");
        const unreviewedOnly = parsed.searchParams.get("unreviewedOnly") === "true";
        const unreviewedFailures = baseExecutions.filter(
          (ex) => ex.status === "error" && !reviews.has(ex.id)
        ).length;
        const executions = baseExecutions
          .filter((ex) => !unreviewedOnly || (ex.status === "error" && !reviews.has(ex.id)))
          .map((ex) => ({
            ...ex,
            ...(reviews.get(ex.id) ? { review: reviews.get(ex.id) } : {}),
          }));
        return new Response(
          JSON.stringify({ integrationStatus: "available", executions, unreviewedFailures }),
          { status: 200 }
        );
      }
      if (url === "/api/mcp/status") {
        return new Response(JSON.stringify({ enabled: true, toolCount: 5 }), { status: 200 });
      }
      if (url === "/api/tools") {
        return new Response(JSON.stringify({ tools: [] }), { status: 200 });
      }
      return new Response(JSON.stringify([]), { status: 200 });
    }) as any;

    const wrapper = mount(App);
    await flushPromises();

    await wrapper.find('[data-section="n8n"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 2"
    );
    expect(
      wrapper.find('[data-execution-id="ex-2"] [data-action="start-review-execution"]').exists()
    ).toBe(true);

    await wrapper
      .find('[data-execution-id="ex-2"] [data-action="start-review-execution"]')
      .trigger("click");
    const reviewForm = wrapper.find('[data-execution-id="ex-2"] [data-form="review-execution"]');
    await reviewForm.find('[data-field="reviewNote"]').setValue("Fixed webhook");
    await reviewForm.trigger("submit");
    await flushPromises();

    expect(reviewCalls[0]).toEqual({
      url: "/api/n8n/executions/ex-2/review",
      method: "POST",
      body: { notes: "Fixed webhook" },
    });
    expect(wrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 1"
    );
    expect(wrapper.find('[data-execution-id="ex-2"]').text()).toContain("Fixed webhook");

    await wrapper.find('input[data-field="unreviewedOnly"]').setValue(true);
    await flushPromises();

    expect(executionRequests).toContain("/api/n8n/executions?unreviewedOnly=true");
    expect(wrapper.find('[data-execution-id="ex-3"]').exists()).toBe(true);
    expect(wrapper.find('[data-execution-id="ex-2"]').exists()).toBe(false);

    await wrapper.find('input[data-field="unreviewedOnly"]').setValue(false);
    await flushPromises();

    await wrapper
      .find('[data-execution-id="ex-2"] [data-action="reopen-execution"]')
      .trigger("click");
    await flushPromises();

    expect(reviewCalls[1]).toEqual({
      url: "/api/n8n/executions/ex-2/review",
      method: "DELETE",
    });
    expect(wrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 2"
    );

    reviews.set("ex-3", {
      executionId: "ex-3",
      reviewedBy: "alice",
      reviewedAt: "2026-12-11T18:30:00Z",
      notes: "Checked remotely",
    });
    const mainSse = MockEventSource.instances.find((es) => es.url === "/api/events")!;
    mainSse.emit("n8n.execution.reviewed", {
      id: "201",
      type: "n8n.execution.reviewed",
      timestamp: "2026-12-11T18:30:00Z",
      data: { executionId: "ex-3", reviewed: true, reviewedBy: "alice" },
    });
    await flushPromises();

    expect(wrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 1"
    );
    expect(wrapper.find('[data-execution-id="ex-3"]').text()).toContain("alice");
  });
});
