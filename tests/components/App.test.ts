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
});
