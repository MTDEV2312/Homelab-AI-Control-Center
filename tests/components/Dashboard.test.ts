// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import Dashboard from "../../src/components/Dashboard.vue";

describe("Dashboard component", () => {
  it("renders summary cards, service list items with status badges, and registration form", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        summary: { total: 2, online: 1, unhealthy: 1 },
        integrationStatus: { docker: "available" },
        services: [
          {
            id: "1",
            name: "jellyfin",
            externalId: "jellyfin-c",
            integration: "docker",
            status: "running",
            lastCheckedAt: "2026-10-31T21:00:00.000Z",
          },
          {
            id: "2",
            name: "n8n",
            externalId: "n8n-c",
            integration: "docker",
            status: "unhealthy",
            lastCheckedAt: "2026-10-31T21:00:00.000Z",
          },
        ],
      },
    });

    expect(wrapper.text()).toContain("Total Services: 2");
    expect(wrapper.text()).toContain("Online: 1");
    expect(wrapper.text()).toContain("Unhealthy: 1");

    expect(wrapper.text()).toContain("jellyfin");
    expect(wrapper.text()).toContain("running");
    expect(wrapper.text()).toContain("docker");

    expect(wrapper.text()).toContain("n8n");
    expect(wrapper.text()).toContain("unhealthy");

    const nameInput = wrapper.find('input[name="name"]');
    const externalIdInput = wrapper.find('input[name="externalId"]');
    expect(nameInput.exists()).toBe(true);
    expect(externalIdInput.exists()).toBe(true);

    await nameInput.setValue("traefik");
    await externalIdInput.setValue("traefik-c");
    await wrapper.find("form").trigger("submit.prevent");

    expect(wrapper.emitted("registerService")).toBeTruthy();
    expect(wrapper.emitted("registerService")?.[0]).toEqual([
      { name: "traefik", externalId: "traefik-c", integration: "docker" },
    ]);
  });

  it("opens service detail panel with live metrics when clicking a service item", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        summary: { total: 1, online: 1, unhealthy: 0 },
        integrationStatus: { docker: "available" },
        services: [
          {
            id: "1",
            name: "jellyfin",
            externalId: "jellyfin-c",
            integration: "docker",
            status: "running",
            metrics: {
              available: true,
              cpuPercent: 12.5,
              memoryUsedBytes: 536870912,
              memoryLimitBytes: 2147483648,
              uptimeSeconds: 86400,
            },
          },
        ],
      },
    });

    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);

    await wrapper.find(".service-item").trigger("click");

    const detailPanel = wrapper.find(".service-detail-panel");
    expect(detailPanel.exists()).toBe(true);
    expect(detailPanel.text()).toContain("jellyfin");
    expect(detailPanel.text()).toContain("12.5%");
    expect(detailPanel.text()).toContain("CPU Usage");
    expect(detailPanel.text()).toContain("Memory Usage");
    expect(detailPanel.text()).toContain("0.50 GB / 2.00 GB");
    expect(detailPanel.text()).not.toContain("536870912");
    expect(detailPanel.text()).not.toContain("2147483648");

    await detailPanel.find(".close-btn").trigger("click");
    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
  });

  it("formats memory usage edge cases in GB", async () => {
    const cases = [
      {
        metrics: { available: true, cpuPercent: 1, memoryUsedBytes: 134217728, memoryLimitBytes: 4294967296 },
        expected: "0.13 GB / 4.00 GB",
      },
      {
        metrics: { available: true, cpuPercent: 1, memoryUsedBytes: 536870912, memoryLimitBytes: 0 },
        expected: "0.50 GB",
        notExpected: "/ 0.00 GB",
      },
      {
        metrics: { available: true, cpuPercent: 1 },
        expected: "N/A",
      },
    ];

    for (const testCase of cases) {
      const wrapper = mount(Dashboard, {
        props: {
          services: [
            {
              id: "1",
              name: "jellyfin",
              externalId: "jellyfin-c",
              integration: "docker",
              status: "running",
              metrics: testCase.metrics,
            },
          ],
        },
      });

      await wrapper.find(".service-item").trigger("click");
      const detailPanel = wrapper.find(".service-detail-panel");
      expect(detailPanel.text()).toContain(`Memory Usage: ${testCase.expected}`);
      if (testCase.notExpected) {
        expect(detailPanel.text()).not.toContain(testCase.notExpected);
      }
    }
  });

  it("renders WebMCP status badge and tolerates missing browser support", async () => {
    const wrapperSupported = mount(Dashboard, {
      props: {
        webmcpStatus: { supported: true, registeredCount: 3 },
      },
    });

    expect(wrapperSupported.find(".webmcp-status").exists()).toBe(true);
    expect(wrapperSupported.find(".webmcp-status").text()).toContain("WebMCP Active (3 tools)");

    const wrapperUnsupported = mount(Dashboard, {
      props: {
        webmcpStatus: { supported: false, registeredCount: 0 },
      },
    });

    expect(wrapperUnsupported.find(".webmcp-status").exists()).toBe(true);
    expect(wrapperUnsupported.find(".webmcp-status").text()).toContain("WebMCP Unavailable");
  });

  it("embeds AiAssistant in detail drawer and forwards ask event", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
          },
        ],
      },
    });

    await wrapper.find(".service-item").trigger("click");
    const assistant = wrapper.findComponent({ name: "AiAssistant" });
    expect(assistant.exists()).toBe(true);

    await assistant.vm.$emit("ask", "Why is vaultwarden locked?", "srv-1");
    expect(wrapper.emitted("askAiAssistant")).toBeTruthy();
    expect(wrapper.emitted("askAiAssistant")?.[0]).toEqual(["Why is vaultwarden locked?", "srv-1"]);
  });

  it("embeds ServiceOperations and renders audit trail in service drawer", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
          },
        ],
        auditLog: [
          {
            id: "aud-1",
            actor: "admin",
            action: "restart",
            riskLevel: "L2",
            serviceId: "srv-1",
            outcome: "success",
            timestamp: "2026-11-04T12:00:00Z",
          },
        ],
      },
    });

    await wrapper.find(".service-item").trigger("click");
    const operationsComp = wrapper.findComponent({ name: "ServiceOperations" });
    expect(operationsComp.exists()).toBe(true);

    await operationsComp.vm.$emit("requestAction", "restart", "srv-1");
    expect(wrapper.emitted("requestAction")).toBeTruthy();
    expect(wrapper.emitted("requestAction")?.[0]).toEqual(["restart", "srv-1"]);

    await operationsComp.vm.$emit("confirmOperation", "op-1", "token-1");
    expect(wrapper.emitted("confirmOperation")).toBeTruthy();
    expect(wrapper.emitted("confirmOperation")?.[0]).toEqual(["op-1", "token-1"]);
  });

  it("forwards assistant proposed operation confirmation into shared confirmOperation event", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
          },
        ],
        assistantResponse: {
          query: "Fix memory leak",
          toolTraces: [],
          diagnosis: {
            facts: ["Memory leak"],
            hypotheses: [],
            evidence: [],
            recommendations: ["Restart container"],
          },
          proposedOperation: {
            id: "op-ai-456",
            serviceId: "srv-1",
            action: "restart",
            riskLevel: "L2",
            status: "pending",
            expiresAt: new Date(Date.now() + 300000).toISOString(),
            confirmationToken: "token-ai-456",
            createdAt: new Date().toISOString(),
          },
        },
      },
    });

    await wrapper.find(".service-item").trigger("click");
    const assistant = wrapper.findComponent({ name: "AiAssistant" });
    expect(assistant.exists()).toBe(true);

    await assistant.vm.$emit("confirmOperation", "op-ai-456", "token-ai-456");
    expect(wrapper.emitted("confirmOperation")).toBeTruthy();
    expect(wrapper.emitted("confirmOperation")?.[0]).toEqual(["op-ai-456", "token-ai-456"]);
  });

  it("embeds ServiceIncidents in detail drawer and forwards incident create and update events", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
          },
        ],
        incidents: [
          {
            id: "inc-1",
            serviceId: "srv-1",
            title: "Database locked",
            severity: "high",
            status: "open",
            startedAt: "2026-11-04T12:00:00Z",
            hypotheses: ["Stuck backup process"],
            evidence: ["500 internal server error"],
            actions: [],
          },
        ],
      },
    });

    await wrapper.find(".service-item").trigger("click");
    const incidentsComp = wrapper.findComponent({ name: "ServiceIncidents" });
    expect(incidentsComp.exists()).toBe(true);

    // Forward createIncident
    const createPayload = {
      serviceId: "srv-1",
      title: "High memory alert",
      severity: "medium" as const,
    };
    await incidentsComp.vm.$emit("createIncident", createPayload);
    expect(wrapper.emitted("createIncident")).toBeTruthy();
    expect(wrapper.emitted("createIncident")?.[0]).toEqual([createPayload]);

    // Forward updateIncident
    const updatePayload = {
      status: "resolved" as const,
      confirmedCause: "Resolved memory spike",
    };
    await incidentsComp.vm.$emit("updateIncident", "inc-1", updatePayload);
    expect(wrapper.emitted("updateIncident")).toBeTruthy();
    expect(wrapper.emitted("updateIncident")?.[0]).toEqual(["inc-1", updatePayload]);
  });

  it("renders Uptime Kuma unavailable banner, displays linked monitor badge on services, and embeds UptimeKumaMonitors in detail drawer", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        integrationStatus: { docker: "available", uptimeKuma: "unavailable" },
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
            uptimeKumaMonitor: {
              id: "mon-vw",
              name: "Vaultwarden Public Endpoint",
              status: "down",
              uptimePercent: 94.2,
              latencyMs: 0,
              serviceId: "srv-1",
              heartbeats: [
                { status: "down", timestamp: "2026-11-15T20:01:00Z", latencyMs: 0, message: "502 Bad Gateway" },
              ],
            },
          },
        ],
        uptimeKumaMonitors: [
          {
            id: "mon-vw",
            name: "Vaultwarden Public Endpoint",
            status: "down",
            uptimePercent: 94.2,
            latencyMs: 0,
            serviceId: "srv-1",
            heartbeats: [
              { status: "down", timestamp: "2026-11-15T20:01:00Z", latencyMs: 0, message: "502 Bad Gateway" },
            ],
          },
        ],
      },
    });

    // 1. Non-blocking unavailable banner
    expect(wrapper.text()).toContain("Uptime Kuma Integration Unavailable");

    // 2. Service item shows linked monitor status and uptime percentage alongside container status
    const serviceItem = wrapper.find(".service-item");
    expect(serviceItem.text()).toContain("running");
    expect(serviceItem.find(".service-kuma-badge").exists()).toBe(true);
    expect(serviceItem.find(".service-kuma-badge").text()).toContain("Kuma: down (94.2%)");

    // 3. Clicking service opens detail drawer, then switching to Uptime Kuma shows UptimeKumaMonitors and forwards linkMonitor
    await serviceItem.trigger("click");
    await wrapper.find('[data-section="uptime-kuma"]').trigger("click");
    const kumaComp = wrapper.findComponent({ name: "UptimeKumaMonitors" });
    expect(kumaComp.exists()).toBe(true);

    await kumaComp.vm.$emit("linkMonitor", "mon-vw", "srv-1");
    expect(wrapper.emitted("linkMonitor")).toBeTruthy();
    expect(wrapper.emitted("linkMonitor")?.[0]).toEqual(["mon-vw", "srv-1"]);
  });

  it("renders n8n unavailable warning banner and embeds N8nWorkflows panel forwarding filter events", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        integrationStatus: { docker: "available", n8n: "unavailable" },
        n8nSummary: { total: 2, active: 1, failedExecutions: 1 },
        n8nWorkflows: [
          {
            id: "wf-1",
            name: "Nightly Database Backup",
            active: true,
            lastExecutionStatus: "success",
          },
          {
            id: "wf-2",
            name: "Alert Webhook Relay",
            active: false,
            lastExecutionStatus: "error",
          },
        ],
        n8nFailedExecutions: [
          {
            id: "ex-2",
            workflowId: "wf-2",
            workflowName: "Alert Webhook Relay",
            status: "error",
            startedAt: "2026-11-16T12:00:00Z",
            errorMessage: "Webhook auth rejected: Bearer [REDACTED]",
          },
        ],
      },
    });

    // 1. Non-blocking n8n unavailable warning banner
    expect(wrapper.text()).toContain("n8n Integration Unavailable");

    // 2. Switching to n8n embeds N8nWorkflows with workflows and failed executions
    await wrapper.find('[data-section="n8n"]').trigger("click");
    const n8nComp = wrapper.findComponent({ name: "N8nWorkflows" });
    expect(n8nComp.exists()).toBe(true);
    expect(n8nComp.text()).toContain("Nightly Database Backup");
    expect(n8nComp.text()).toContain("Webhook auth rejected: Bearer [REDACTED]");

    // 3. Forwards filterFailedExecutions event
    await n8nComp.vm.$emit("filterFailedExecutions", { workflowId: "wf-2" });
    expect(wrapper.emitted("filterFailedExecutions")).toBeTruthy();
    expect(wrapper.emitted("filterFailedExecutions")?.[0]).toEqual([{ workflowId: "wf-2" }]);
  });

  it("renders MCP Server status badge and surfaces pending MCP-requested operation in service detail drawer for human confirmation", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        mcpServerStatus: { enabled: true, toolCount: 5 },
        services: [
          {
            id: "srv-1",
            name: "vaultwarden",
            externalId: "vw-ctr",
            integration: "docker",
            status: "running",
          },
        ],
        pendingOperation: {
          id: "op-mcp-1",
          serviceId: "srv-1",
          action: "restart",
          riskLevel: "L2",
          status: "pending",
          actor: "mcp",
          expiresAt: new Date(Date.now() + 300000).toISOString(),
          confirmationToken: "token-mcp-1",
          createdAt: new Date().toISOString(),
        },
      },
    });

    // 1. Renders MCP Server status badge in header
    const mcpBadge = wrapper.find(".mcp-server-status");
    expect(mcpBadge.exists()).toBe(true);
    expect(mcpBadge.text()).toContain("MCP Server Active (5 tools)");

    // 2. Selecting service surfaces the MCP-requested pending operation in the detail drawer for confirmation
    await wrapper.find(".service-item").trigger("click");
    const confirmBox = wrapper.find(".confirmation-dialog");
    expect(confirmBox.exists()).toBe(true);
    expect(confirmBox.text()).toContain("L2");
    expect(confirmBox.text()).toContain("restart");

    await confirmBox.find(".btn-confirm").trigger("click");
    expect(wrapper.emitted("confirmOperation")).toBeTruthy();
    expect(wrapper.emitted("confirmOperation")?.[0]).toEqual(["op-mcp-1", "token-mcp-1"]);
  });

  it("renders accessible live SSE status badge across connected, reconnecting, and disconnected states", () => {
    const connected = mount(Dashboard, { props: { sseStatus: "connected" } });
    const badge = connected.find(".sse-status");
    expect(badge.exists()).toBe(true);
    expect(badge.attributes("role")).toBe("status");
    expect(badge.attributes("aria-live")).toBe("polite");
    expect(badge.classes()).toContain("connected");
    expect(badge.text()).toContain("Live: Connected");

    const reconnecting = mount(Dashboard, { props: { sseStatus: "reconnecting" } });
    expect(reconnecting.find(".sse-status").classes()).toContain("reconnecting");
    expect(reconnecting.find(".sse-status").text()).toContain("Live: Reconnecting");

    const disconnected = mount(Dashboard, { props: { sseStatus: "disconnected" } });
    expect(disconnected.find(".sse-status").classes()).toContain("disconnected");
    expect(disconnected.find(".sse-status").text()).toContain("Live: Offline");
  });

  it("renders UptimeKumaMonitors at top level even when no service is selected", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [],
        uptimeKumaMonitors: [
          {
            id: "mon-1",
            name: "API BUN",
            status: "up",
            uptimePercent: 100,
            latencyMs: 18,
            heartbeats: [],
          },
        ],
      },
    });

    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
    await wrapper.find('[data-section="uptime-kuma"]').trigger("click");
    const kumaComp = wrapper.findComponent({ name: "UptimeKumaMonitors" });
    expect(kumaComp.exists()).toBe(true);
    expect(kumaComp.text()).toContain("API BUN");
    expect(kumaComp.text()).toContain("100%");
  });

  it("renders section submenu with Docker, Uptime Kuma, and n8n tabs with item counts and defaults to showing only Docker", () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "1",
            name: "jellyfin",
            externalId: "jellyfin-c",
            integration: "docker",
            status: "running",
          },
          {
            id: "2",
            name: "watchtower",
            externalId: "watchtower-c",
            integration: "docker",
            status: "running",
          },
        ],
        uptimeKumaMonitors: [
          {
            id: "mon-1",
            name: "Media Portal",
            status: "up",
            uptimePercent: 99.9,
            latencyMs: 25,
            heartbeats: [],
          },
        ],
        n8nWorkflows: [
          { id: "wf-1", name: "Backup", active: true },
          { id: "wf-2", name: "Alerts", active: true },
          { id: "wf-3", name: "Cleanup", active: false },
        ],
      },
    });

    const tablist = wrapper.find('[role="tablist"]');
    expect(tablist.exists()).toBe(true);
    expect(tablist.attributes("aria-label")).toBe("Integration sections");

    const tabs = tablist.findAll('[role="tab"]');
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) {
      expect(tab.attributes("type")).toBe("button");
      expect(tab.attributes("aria-controls")).toBeUndefined();
    }

    const dockerTab = tablist.find('[data-section="docker"]');
    expect(dockerTab.attributes("aria-selected")).toBe("true");
    expect(dockerTab.attributes("tabindex")).toBe("0");
    expect(dockerTab.text()).toContain("Docker");
    expect(dockerTab.text()).toContain("2");

    const kumaTab = tablist.find('[data-section="uptime-kuma"]');
    expect(kumaTab.attributes("aria-selected")).toBe("false");
    expect(kumaTab.attributes("tabindex")).toBe("-1");
    expect(kumaTab.text()).toContain("Uptime Kuma");
    expect(kumaTab.text()).toContain("1");

    const n8nTab = tablist.find('[data-section="n8n"]');
    expect(n8nTab.attributes("aria-selected")).toBe("false");
    expect(n8nTab.attributes("tabindex")).toBe("-1");
    expect(n8nTab.text()).toContain("n8n");
    expect(n8nTab.text()).toContain("3");

    const dockerPanel = wrapper.find('[role="tabpanel"][aria-labelledby="section-tab-docker"]');
    expect(dockerPanel.exists()).toBe(true);
    expect(dockerPanel.find(".service-list").exists()).toBe(true);
    expect(wrapper.findComponent({ name: "UptimeKumaMonitors" }).exists()).toBe(false);
    expect(wrapper.findComponent({ name: "N8nWorkflows" }).exists()).toBe(false);
  });

  it("switches exclusively between Docker, Uptime Kuma, and n8n panels when clicking submenu tabs", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "1",
            name: "jellyfin",
            externalId: "jellyfin-c",
            integration: "docker",
            status: "running",
          },
        ],
        uptimeKumaMonitors: [
          {
            id: "mon-1",
            name: "Media Portal",
            status: "up",
            uptimePercent: 99.9,
            latencyMs: 25,
            heartbeats: [],
          },
        ],
        n8nWorkflows: [{ id: "wf-1", name: "Backup", active: true }],
      },
    });

    const dockerTab = wrapper.find('[data-section="docker"]');
    const kumaTab = wrapper.find('[data-section="uptime-kuma"]');
    const n8nTab = wrapper.find('[data-section="n8n"]');

    expect(wrapper.find(".service-list").exists()).toBe(true);
    expect(wrapper.findComponent({ name: "UptimeKumaMonitors" }).exists()).toBe(false);
    expect(wrapper.findComponent({ name: "N8nWorkflows" }).exists()).toBe(false);

    await kumaTab.trigger("click");
    expect(dockerTab.attributes("aria-selected")).toBe("false");
    expect(kumaTab.attributes("aria-selected")).toBe("true");
    expect(n8nTab.attributes("aria-selected")).toBe("false");
    expect(wrapper.find(".service-list").exists()).toBe(false);
    expect(wrapper.findComponent({ name: "UptimeKumaMonitors" }).exists()).toBe(true);
    expect(wrapper.findComponent({ name: "N8nWorkflows" }).exists()).toBe(false);

    await n8nTab.trigger("click");
    expect(dockerTab.attributes("aria-selected")).toBe("false");
    expect(kumaTab.attributes("aria-selected")).toBe("false");
    expect(n8nTab.attributes("aria-selected")).toBe("true");
    expect(wrapper.find(".service-list").exists()).toBe(false);
    expect(wrapper.findComponent({ name: "UptimeKumaMonitors" }).exists()).toBe(false);
    expect(wrapper.findComponent({ name: "N8nWorkflows" }).exists()).toBe(true);

    await dockerTab.trigger("click");
    expect(dockerTab.attributes("aria-selected")).toBe("true");
    expect(kumaTab.attributes("aria-selected")).toBe("false");
    expect(n8nTab.attributes("aria-selected")).toBe("false");
    expect(wrapper.find(".service-list").exists()).toBe(true);
    expect(wrapper.findComponent({ name: "UptimeKumaMonitors" }).exists()).toBe(false);
    expect(wrapper.findComponent({ name: "N8nWorkflows" }).exists()).toBe(false);
  });

  it("supports keyboard navigation across section submenu tabs (ArrowRight, ArrowLeft, Home, End)", async () => {
    const wrapper = mount(Dashboard, {
      attachTo: document.body,
      props: {
        services: [],
        uptimeKumaMonitors: [],
        n8nWorkflows: [],
      },
    });

    try {
      const dockerTab = wrapper.find('[data-section="docker"]');
      const kumaTab = wrapper.find('[data-section="uptime-kuma"]');
      const n8nTab = wrapper.find('[data-section="n8n"]');

      await dockerTab.trigger("keydown", { key: "ArrowRight" });
      expect(kumaTab.attributes("aria-selected")).toBe("true");
      expect(kumaTab.attributes("tabindex")).toBe("0");
      expect(document.activeElement).toBe(kumaTab.element);

      await kumaTab.trigger("keydown", { key: "End" });
      expect(n8nTab.attributes("aria-selected")).toBe("true");
      expect(n8nTab.attributes("tabindex")).toBe("0");
      expect(document.activeElement).toBe(n8nTab.element);

      await n8nTab.trigger("keydown", { key: "ArrowRight" });
      expect(dockerTab.attributes("aria-selected")).toBe("true");
      expect(dockerTab.attributes("tabindex")).toBe("0");
      expect(document.activeElement).toBe(dockerTab.element);

      await dockerTab.trigger("keydown", { key: "ArrowLeft" });
      expect(n8nTab.attributes("aria-selected")).toBe("true");
      expect(n8nTab.attributes("tabindex")).toBe("0");
      expect(document.activeElement).toBe(n8nTab.element);

      await n8nTab.trigger("keydown", { key: "Home" });
      expect(dockerTab.attributes("aria-selected")).toBe("true");
      expect(dockerTab.attributes("tabindex")).toBe("0");
      expect(document.activeElement).toBe(dockerTab.element);
    } finally {
      wrapper.unmount();
    }
  });

  it("preserves header summary, unavailable banners, and active service selection across section switches", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        summary: { total: 4, online: 3, unhealthy: 1 },
        integrationStatus: {
          docker: "available",
          uptimeKuma: "unavailable",
          n8n: "unavailable",
        },
        services: [
          {
            id: "srv-1",
            name: "jellyfin",
            externalId: "jellyfin-c",
            integration: "docker",
            status: "running",
          },
        ],
        uptimeKumaMonitors: [
          {
            id: "mon-1",
            name: "Jellyfin External",
            status: "up",
            uptimePercent: 99.5,
            latencyMs: 30,
            heartbeats: [],
          },
        ],
        n8nWorkflows: [{ id: "wf-1", name: "Nightly Sync", active: true }],
      },
    });

    await wrapper.find(".service-item").trigger("click");
    expect(wrapper.find(".service-detail-panel").text()).toContain("jellyfin Details");

    await wrapper.find('[data-section="uptime-kuma"]').trigger("click");
    expect(wrapper.text()).toContain("Total Services: 4");
    expect(wrapper.text()).toContain("Online: 3");
    expect(wrapper.text()).toContain("Unhealthy: 1");
    expect(wrapper.text()).toContain("Uptime Kuma Integration Unavailable");
    expect(wrapper.text()).toContain("n8n Integration Unavailable");
    expect(wrapper.find('[data-action="link-monitor"]').exists()).toBe(true);

    await wrapper.find('[data-section="n8n"]').trigger("click");
    expect(wrapper.text()).toContain("Total Services: 4");
    expect(wrapper.text()).toContain("Uptime Kuma Integration Unavailable");
    expect(wrapper.text()).toContain("n8n Integration Unavailable");

    await wrapper.find('[data-section="docker"]').trigger("click");
    expect(wrapper.find(".service-detail-panel").exists()).toBe(true);
    expect(wrapper.find(".service-detail-panel").text()).toContain("jellyfin Details");
  });

  it("renders every container row with consistent aligned column slots including a dedicated signals cell even when optional badges are absent", () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "1",
            name: "bazarr",
            externalId: "bazarr",
            integration: "docker",
            status: "running",
            lastCheckedAt: "2026-12-07T00:28:14.036Z",
          },
          {
            id: "2",
            name: "homelab-ai-control-center-docker-proxy-1",
            externalId: "proxy",
            integration: "docker",
            status: "running",
            lastCheckedAt: "2026-12-07T00:28:14.037Z",
            healthCheck: {
              id: "hc-1",
              serviceId: "2",
              status: "healthy",
              latencyMs: 18,
              checkedAt: "2026-12-07T00:28:14.037Z",
            },
          },
        ],
      },
    });

    const rows = wrapper.findAll(".service-item");
    expect(rows).toHaveLength(2);

    for (const row of rows) {
      const childClasses = Array.from(row.element.children).map((el) => el.classList[0]);
      expect(childClasses).toEqual([
        "service-name",
        "service-integration",
        "service-signals",
        "service-status",
        "service-checked",
      ]);
    }

    const row1Signals = rows[0].find(".service-signals");
    expect(row1Signals.exists()).toBe(true);
    expect(row1Signals.find(".service-latency").exists()).toBe(false);
    expect(row1Signals.find(".service-failures").exists()).toBe(false);
    expect(row1Signals.find(".service-kuma-badge").exists()).toBe(false);

    const row2Signals = rows[1].find(".service-signals");
    expect(row2Signals.exists()).toBe(true);
    expect(row2Signals.find(".service-latency").text()).toBe("18ms");
  });

  it("preserves full container name in the DOM and exposes it via title attribute for long names alongside grouped optional badges", () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          {
            id: "srv-long",
            name: "homelab-ai-control-center-docker-proxy-1",
            externalId: "proxy-1",
            integration: "docker",
            status: "unhealthy",
            lastCheckedAt: "2026-12-07T00:28:14.037Z",
            healthCheck: {
              id: "hc-2",
              serviceId: "srv-long",
              status: "unhealthy",
              latencyMs: 42,
              checkedAt: "2026-12-07T00:28:14.037Z",
            },
            consecutiveFailures: 2,
            uptimeKumaMonitor: {
              id: "mon-proxy",
              name: "Proxy",
              status: "down",
              uptimePercent: 95.5,
              latencyMs: 42,
              serviceId: "srv-long",
              heartbeats: [],
            },
          },
        ],
      },
    });

    const nameEl = wrapper.find(".service-name");
    expect(nameEl.text()).toBe("homelab-ai-control-center-docker-proxy-1");
    expect(nameEl.attributes("title")).toBe("homelab-ai-control-center-docker-proxy-1");

    const signalsEl = wrapper.find(".service-signals");
    expect(signalsEl.find(".service-latency").text()).toBe("42ms");
    expect(signalsEl.find(".service-failures").text()).toBe("2 failed");
    expect(signalsEl.find(".service-kuma-badge").text()).toBe("Kuma: down (95.5%)");
  });

  it("filters Docker containers case-insensitively by name or container ID via an accessible search input", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          { id: "1", name: "bazarr", externalId: "bazarr-ctr", integration: "docker", status: "running" },
          {
            id: "2",
            name: "homelab-ai-control-center-docker-proxy-1",
            externalId: "proxy-2375",
            integration: "docker",
            status: "running",
          },
          {
            id: "3",
            name: "jellyseerr",
            externalId: "media-requests-1",
            integration: "docker",
            status: "running",
          },
        ],
      },
    });

    expect(wrapper.find('[role="search"]').exists()).toBe(true);
    expect(wrapper.find('label[for="container-search"]').exists()).toBe(true);

    const input = wrapper.find('input#container-search[type="search"][name="serviceSearch"]');
    expect(input.exists()).toBe(true);
    expect(input.attributes("autocorrect")).toBe("off");
    expect(input.attributes("autocapitalize")).toBe("none");
    expect(input.attributes("spellcheck")).toBe("false");

    await input.setValue("PROXY");
    let items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(1);
    expect(items[0].text()).toContain("homelab-ai-control-center-docker-proxy-1");

    await input.setValue("media-requests");
    items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(1);
    expect(items[0].text()).toContain("jellyseerr");

    await input.setValue("");
    expect(wrapper.findAll(".service-item")).toHaveLength(3);
  });

  it("shows an empty state with a clear button when no containers match the search query and restores the list when cleared", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          { id: "1", name: "bazarr", externalId: "bazarr-ctr", integration: "docker", status: "running" },
          { id: "2", name: "jellyfin", externalId: "jellyfin-ctr", integration: "docker", status: "running" },
        ],
      },
    });

    const input = wrapper.find("input#container-search");
    await input.setValue("nonexistent-app");

    expect(wrapper.findAll(".service-item")).toHaveLength(0);
    const empty = wrapper.find(".service-search-empty");
    expect(empty.exists()).toBe(true);
    expect(empty.attributes("role")).toBe("status");
    expect(empty.text()).toContain("No containers match");
    expect(empty.text()).toContain("nonexistent-app");

    const clearBtn = empty.find('button[type="button"][data-action="clear-service-search"]');
    expect(clearBtn.exists()).toBe(true);

    await clearBtn.trigger("click");
    expect((input.element as HTMLInputElement).value).toBe("");
    expect(wrapper.find(".service-search-empty").exists()).toBe(false);
    expect(wrapper.findAll(".service-item")).toHaveLength(2);
  });

  it("keeps summary cards and Docker tab total count unchanged while filtering containers", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        summary: { total: 3, online: 2, unhealthy: 1 },
        services: [
          { id: "1", name: "bazarr", externalId: "bazarr-ctr", integration: "docker", status: "running" },
          { id: "2", name: "jellyfin", externalId: "jellyfin-ctr", integration: "docker", status: "running" },
          { id: "3", name: "watchtower", externalId: "wt-ctr", integration: "docker", status: "unhealthy" },
        ],
      },
    });

    await wrapper.find("input#container-search").setValue("jelly");

    const items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(1);
    expect(items[0].text()).toContain("jellyfin");

    const summaryText = wrapper.find(".summary-cards").text();
    expect(summaryText).toContain("Total Services: 3");
    expect(summaryText).toContain("Online: 2");
    expect(summaryText).toContain("Unhealthy: 1");
    expect(wrapper.find('[data-section="docker"] .tab-count').text()).toBe("3");
  });

  it("paginates Docker containers to 10 per page, navigates with Next and Prev, and hides controls for single-page lists", async () => {
    const makeServices = (count: number) =>
      Array.from({ length: count }, (_, idx) => ({
        id: `id-${idx + 1}`,
        name: `svc-${idx + 1}`,
        externalId: `ctr-${idx + 1}`,
        integration: "docker",
        status: "running" as const,
      }));

    const wrapper = mount(Dashboard, {
      props: { services: makeServices(22) },
    });

    let items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(10);
    expect(items[0].text()).toContain("svc-1");
    expect(items[9].text()).toContain("svc-10");

    const pagination = wrapper.find(".list-pagination");
    expect(pagination.exists()).toBe(true);
    expect(pagination.text()).toContain("1–10 of 22");
    expect(pagination.text()).toContain("1 / 3");
    expect(pagination.find('[data-action="prev-page"]').attributes("disabled")).toBeDefined();
    expect(pagination.find('[data-action="next-page"]').attributes("disabled")).toBeUndefined();

    await pagination.find('[data-action="next-page"]').trigger("click");
    items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(10);
    expect(items[0].text()).toContain("svc-11");
    expect(items[9].text()).toContain("svc-20");
    expect(pagination.text()).toContain("11–20 of 22");
    expect(pagination.text()).toContain("2 / 3");
    expect(pagination.find('[data-action="prev-page"]').attributes("disabled")).toBeUndefined();
    expect(pagination.find('[data-action="next-page"]').attributes("disabled")).toBeUndefined();

    await pagination.find('[data-action="next-page"]').trigger("click");
    items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(2);
    expect(items[0].text()).toContain("svc-21");
    expect(items[1].text()).toContain("svc-22");
    expect(pagination.text()).toContain("21–22 of 22");
    expect(pagination.text()).toContain("3 / 3");
    expect(pagination.find('[data-action="prev-page"]').attributes("disabled")).toBeUndefined();
    expect(pagination.find('[data-action="next-page"]').attributes("disabled")).toBeDefined();

    await pagination.find('[data-action="prev-page"]').trigger("click");
    items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(10);
    expect(items[0].text()).toContain("svc-11");
    expect(pagination.text()).toContain("11–20 of 22");

    const singlePage = mount(Dashboard, {
      props: { services: makeServices(10) },
    });
    expect(singlePage.findAll(".service-item")).toHaveLength(10);
    expect(singlePage.find(".list-pagination").exists()).toBe(false);
  });

  it("resets pagination to page 1 when the container search query changes", async () => {
    const services = Array.from({ length: 22 }, (_, idx) => ({
      id: `id-${idx + 1}`,
      name: `svc-${idx + 1}`,
      externalId: `ctr-${idx + 1}`,
      integration: "docker",
      status: "running" as const,
    }));

    const wrapper = mount(Dashboard, { props: { services } });

    await wrapper.find('[data-action="next-page"]').trigger("click");
    expect(wrapper.find(".list-pagination").text()).toContain("2 / 3");

    const searchInput = wrapper.find("input#container-search");
    await searchInput.setValue("svc-1");

    expect(wrapper.find(".list-pagination").text()).toContain("1–10 of 11");
    expect(wrapper.find(".list-pagination").text()).toContain("1 / 2");
    const items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(10);
    expect(items[0].text()).toContain("svc-1");

    await wrapper.find('[data-action="next-page"]').trigger("click");
    expect(wrapper.find(".list-pagination").text()).toContain("2 / 2");

    await searchInput.setValue("svc-2");
    expect(wrapper.findAll(".service-item")).toHaveLength(4);
    expect(wrapper.find(".list-pagination").exists()).toBe(false);
  });

  it("clamps the current page within valid bounds when the container list shrinks", async () => {
    const services = Array.from({ length: 22 }, (_, idx) => ({
      id: `id-${idx + 1}`,
      name: `svc-${idx + 1}`,
      externalId: `ctr-${idx + 1}`,
      integration: "docker",
      status: "running" as const,
    }));

    const wrapper = mount(Dashboard, { props: { services } });

    await wrapper.find('[data-action="next-page"]').trigger("click");
    await wrapper.find('[data-action="next-page"]').trigger("click");
    expect(wrapper.find(".list-pagination").text()).toContain("3 / 3");
    expect(wrapper.findAll(".service-item")).toHaveLength(2);

    await wrapper.setProps({ services: services.slice(0, 12) });
    expect(wrapper.find(".list-pagination").text()).toContain("11–12 of 12");
    expect(wrapper.find(".list-pagination").text()).toContain("2 / 2");
    let items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(2);
    expect(items[0].text()).toContain("svc-11");
    expect(items[1].text()).toContain("svc-12");

    await wrapper.setProps({ services: services.slice(0, 5) });
    items = wrapper.findAll(".service-item");
    expect(items).toHaveLength(5);
    expect(items[0].text()).toContain("svc-1");
    expect(wrapper.find(".list-pagination").exists()).toBe(false);
  });

  it("renders the container detail panel inline inside the selected container card instead of at the bottom of the list", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          { id: "1", name: "alpha", externalId: "alpha-ctr", integration: "docker", status: "running" },
          { id: "2", name: "beta", externalId: "beta-ctr", integration: "docker", status: "running" },
          { id: "3", name: "gamma", externalId: "gamma-ctr", integration: "docker", status: "running" },
        ],
      },
    });

    await wrapper.findAll(".service-item")[0].trigger("click");

    const entries = wrapper.findAll("li.service-entry");
    expect(entries).toHaveLength(3);
    expect(entries[0].find(".service-detail-panel").exists()).toBe(true);
    expect(entries[0].find(".service-detail-panel").text()).toContain("alpha Details");
    expect(entries[1].find(".service-detail-panel").exists()).toBe(false);
    expect(entries[2].find(".service-detail-panel").exists()).toBe(false);
    expect(wrapper.findAll(".service-detail-panel")).toHaveLength(1);

    expect(entries[0].find(".service-item").attributes("aria-expanded")).toBe("true");
    expect(entries[1].find(".service-item").attributes("aria-expanded")).toBe("false");
    expect(entries[2].find(".service-item").attributes("aria-expanded")).toBe("false");
  });

  it("moves the inline detail panel to the newly selected container when another card is clicked", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          { id: "1", name: "alpha", externalId: "alpha-ctr", integration: "docker", status: "running" },
          { id: "2", name: "beta", externalId: "beta-ctr", integration: "docker", status: "running" },
          { id: "3", name: "gamma", externalId: "gamma-ctr", integration: "docker", status: "running" },
        ],
      },
    });

    const entries = wrapper.findAll("li.service-entry");
    await entries[0].find(".service-item").trigger("click");
    expect(entries[0].find(".service-detail-panel").text()).toContain("alpha Details");
    expect(entries[1].find(".service-detail-panel").exists()).toBe(false);

    await entries[1].find(".service-item").trigger("click");
    expect(entries[0].find(".service-detail-panel").exists()).toBe(false);
    expect(entries[0].find(".service-item").attributes("aria-expanded")).toBe("false");
    expect(entries[1].find(".service-detail-panel").exists()).toBe(true);
    expect(entries[1].find(".service-detail-panel").text()).toContain("beta Details");
    expect(entries[1].find(".service-item").attributes("aria-expanded")).toBe("true");
    expect(wrapper.findAll(".service-detail-panel")).toHaveLength(1);
    expect((wrapper.emitted("selectService")?.[1]?.[0] as { id: string }).id).toBe("2");
  });

  it("collapses the inline detail panel and emits deselectService when clicking the active container card again or clicking close", async () => {
    const wrapper = mount(Dashboard, {
      props: {
        services: [
          { id: "1", name: "alpha", externalId: "alpha-ctr", integration: "docker", status: "running" },
          { id: "2", name: "beta", externalId: "beta-ctr", integration: "docker", status: "running" },
        ],
      },
    });

    const entries = wrapper.findAll("li.service-entry");
    await entries[0].find(".service-item").trigger("click");
    expect(entries[0].find(".service-detail-panel").exists()).toBe(true);

    await entries[0].find(".service-item").trigger("click");
    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
    expect(entries[0].find(".service-item").attributes("aria-expanded")).toBe("false");
    expect(wrapper.emitted("deselectService")).toHaveLength(1);

    await entries[1].find(".service-item").trigger("click");
    expect(entries[1].find(".service-detail-panel").exists()).toBe(true);

    await entries[1].find(".close-btn").trigger("click");
    expect(wrapper.find(".service-detail-panel").exists()).toBe(false);
    expect(wrapper.emitted("deselectService")).toHaveLength(2);
  });

  it("allows admins to edit a registered container inline in the detail panel, validates blank fields, supports cancel, and hides edit controls for non-admins", async () => {
    const baseService = {
      id: "srv-1",
      name: "jellyfin",
      externalId: "jf-ctr",
      integration: "docker",
      status: "running" as const,
    };

    for (const role of ["operator", "viewer"] as const) {
      const nonAdmin = mount(Dashboard, {
        props: {
          services: [baseService],
          currentUser: {
            id: `u-${role}`,
            username: role,
            role,
            disabled: false,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        },
      });
      await nonAdmin.find(".service-item").trigger("click");
      expect(nonAdmin.find('[data-action="edit-service"]').exists()).toBe(false);
    }

    const wrapper = mount(Dashboard, {
      props: {
        services: [baseService],
        currentUser: {
          id: "u-admin",
          username: "admin",
          role: "admin",
          disabled: false,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      },
    });

    await wrapper.find(".service-item").trigger("click");
    await wrapper.find('[data-action="edit-service"]').trigger("click");

    const editForm = wrapper.find(".service-edit-form");
    expect(editForm.exists()).toBe(true);
    expect(editForm.find('label[for="edit-service-name"]').exists()).toBe(true);
    expect(editForm.find('label[for="edit-service-external-id"]').exists()).toBe(true);

    const nameInput = editForm.find("input#edit-service-name");
    const externalIdInput = editForm.find("input#edit-service-external-id");
    expect((nameInput.element as HTMLInputElement).value).toBe("jellyfin");
    expect((externalIdInput.element as HTMLInputElement).value).toBe("jf-ctr");

    await nameInput.setValue("   ");
    await editForm.trigger("submit.prevent");
    expect(wrapper.find('.service-edit-error[role="alert"]').exists()).toBe(true);
    expect(wrapper.emitted("updateService")).toBeFalsy();

    await wrapper.find('[data-action="cancel-edit-service"]').trigger("click");
    expect(wrapper.find(".service-edit-form").exists()).toBe(false);
    expect(wrapper.emitted("updateService")).toBeFalsy();

    await wrapper.find('[data-action="edit-service"]').trigger("click");
    expect((wrapper.find("input#edit-service-name").element as HTMLInputElement).value).toBe("jellyfin");
    expect((wrapper.find("input#edit-service-external-id").element as HTMLInputElement).value).toBe("jf-ctr");

    await wrapper.find("input#edit-service-name").setValue("  Jellyfin Media  ");
    await wrapper.find("input#edit-service-external-id").setValue("  jf-ctr-v2  ");
    await wrapper.find(".service-edit-form").trigger("submit.prevent");

    expect(wrapper.emitted("updateService")).toEqual([
      ["srv-1", { name: "Jellyfin Media", externalId: "jf-ctr-v2" }],
    ]);
    expect(wrapper.find(".service-edit-form").exists()).toBe(false);
  });

  it("allows admins to delete a registered container via inline confirmation, supports cancel, and hides delete controls for non-admins", async () => {
    const baseService = {
      id: "srv-1",
      name: "bazarr",
      externalId: "bazarr-ctr",
      integration: "docker",
      status: "running" as const,
    };

    for (const role of ["operator", "viewer"] as const) {
      const nonAdmin = mount(Dashboard, {
        props: {
          services: [baseService],
          currentUser: {
            id: `u-${role}`,
            username: role,
            role,
            disabled: false,
            createdAt: "2026-01-01T00:00:00Z",
            updatedAt: "2026-01-01T00:00:00Z",
          },
        },
      });
      await nonAdmin.find(".service-item").trigger("click");
      expect(nonAdmin.find('[data-action="delete-service"]').exists()).toBe(false);
    }

    const wrapper = mount(Dashboard, {
      props: {
        services: [baseService],
        currentUser: {
          id: "u-admin",
          username: "admin",
          role: "admin",
          disabled: false,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
        },
      },
    });

    await wrapper.find(".service-item").trigger("click");
    await wrapper.find('[data-action="delete-service"]').trigger("click");

    const confirmBox = wrapper.find('.service-delete-confirm[role="alert"]');
    expect(confirmBox.exists()).toBe(true);
    expect(confirmBox.text()).toContain("bazarr");
    expect(confirmBox.text()).toContain("does not stop or delete the Docker container");
    expect(wrapper.emitted("deleteService")).toBeFalsy();

    await wrapper.find('[data-action="cancel-delete-service"]').trigger("click");
    expect(wrapper.find(".service-delete-confirm").exists()).toBe(false);
    expect(wrapper.emitted("deleteService")).toBeFalsy();

    await wrapper.find('[data-action="delete-service"]').trigger("click");
    await wrapper.find('[data-action="confirm-delete-service"]').trigger("click");

    expect(wrapper.emitted("deleteService")).toEqual([["srv-1"]]);
    expect(wrapper.find(".service-delete-confirm").exists()).toBe(false);
  });
});
