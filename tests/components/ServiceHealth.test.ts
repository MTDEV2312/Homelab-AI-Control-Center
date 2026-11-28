// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import ServiceHealth from "../../src/components/ServiceHealth.vue";

describe("ServiceHealth component", () => {
  it("renders latest latency badge, consecutive failures, and triggers on-demand check", async () => {
    const wrapper = mount(ServiceHealth, {
      props: {
        serviceId: "srv-123",
        healthCheck: {
          id: "chk-1",
          serviceId: "srv-123",
          status: "unhealthy",
          latencyMs: 85,
          checkedAt: "2026-11-03T21:00:00.000Z",
          errorCode: "TIMEOUT",
        },
        consecutiveFailures: 3,
        history: [
          {
            id: "chk-0",
            serviceId: "srv-123",
            status: "healthy",
            latencyMs: 20,
            checkedAt: "2026-11-03T20:59:00.000Z",
          },
          {
            id: "chk-1",
            serviceId: "srv-123",
            status: "unhealthy",
            latencyMs: 85,
            checkedAt: "2026-11-03T21:00:00.000Z",
            errorCode: "TIMEOUT",
          },
        ],
      },
    });

    expect(wrapper.text()).toContain("85ms");
    expect(wrapper.text()).toContain("unhealthy");
    expect(wrapper.text()).toContain("3 consecutive failures");
    expect(wrapper.findAll(".health-history-item")).toHaveLength(2);

    const runBtn = wrapper.find(".run-check-btn");
    expect(runBtn.exists()).toBe(true);

    await runBtn.trigger("click");

    expect(wrapper.emitted("runCheck")).toBeTruthy();
    expect(wrapper.emitted("runCheck")?.[0]).toEqual(["srv-123"]);
  });

  it("collapses consecutive duplicate checks and paginates at max 5 rows per page", async () => {
    const baseTime = Date.parse("2026-11-28T16:00:00.000Z");
    const history = [
      // Oldest 3 consecutive healthy checks -> collapse into ×3 on page 2
      {
        id: "h-1",
        serviceId: "srv-123",
        status: "healthy" as const,
        latencyMs: 12,
        checkedAt: new Date(baseTime + 1000).toISOString(),
      },
      {
        id: "h-2",
        serviceId: "srv-123",
        status: "healthy" as const,
        latencyMs: 14,
        checkedAt: new Date(baseTime + 2000).toISOString(),
      },
      {
        id: "h-3",
        serviceId: "srv-123",
        status: "healthy" as const,
        latencyMs: 15,
        checkedAt: new Date(baseTime + 3000).toISOString(),
      },
      // 5 alternating checks -> 5 more groups = 6 groups total
      {
        id: "h-4",
        serviceId: "srv-123",
        status: "unhealthy" as const,
        latencyMs: 90,
        checkedAt: new Date(baseTime + 4000).toISOString(),
        errorCode: "TIMEOUT",
      },
      {
        id: "h-5",
        serviceId: "srv-123",
        status: "healthy" as const,
        latencyMs: 11,
        checkedAt: new Date(baseTime + 5000).toISOString(),
      },
      {
        id: "h-6",
        serviceId: "srv-123",
        status: "unhealthy" as const,
        latencyMs: 120,
        checkedAt: new Date(baseTime + 6000).toISOString(),
        errorCode: "ECONNREFUSED",
      },
      {
        id: "h-7",
        serviceId: "srv-123",
        status: "healthy" as const,
        latencyMs: 9,
        checkedAt: new Date(baseTime + 7000).toISOString(),
      },
      {
        id: "h-8",
        serviceId: "srv-123",
        status: "unhealthy" as const,
        latencyMs: 250,
        checkedAt: new Date(baseTime + 8000).toISOString(),
        errorCode: "HTTP_502",
      },
    ];

    const wrapper = mount(ServiceHealth, {
      props: {
        serviceId: "srv-123",
        history,
      },
    });

    expect(wrapper.findAll(".health-history-item")).toHaveLength(5);
    expect(wrapper.find(".history-count").text()).toContain("8 checks · 6 grouped");
    expect(wrapper.find(".pagination-summary").text()).toBe("1–5 of 6");

    await wrapper.find('button[data-action="next-page"]').trigger("click");
    const page2Items = wrapper.findAll(".health-history-item");
    expect(page2Items).toHaveLength(1);
    expect(page2Items[0].find(".check-repeat-badge").text()).toBe("×3");

    await wrapper.find('button[data-action="prev-page"]').trigger("click");
    expect(wrapper.findAll(".health-history-item")).toHaveLength(5);
  });
});
