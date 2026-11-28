// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import ServiceLogs from "../../src/components/ServiceLogs.vue";

describe("ServiceLogs component", () => {
  it("renders log entries and emits filter changes when controls are modified", async () => {
    const logs = [
      {
        timestamp: "2026-10-31T22:00:00.000Z",
        level: "info" as const,
        message: "Auth header received: Bearer [REDACTED]",
      },
      {
        timestamp: "2026-10-31T22:01:00.000Z",
        level: "error" as const,
        message: "Database connection failed",
      },
    ];

    const wrapper = mount(ServiceLogs, {
      props: { logs },
    });

    expect(wrapper.text()).toContain("Auth header received: Bearer [REDACTED]");
    expect(wrapper.text()).toContain("Database connection failed");
    expect(wrapper.findAll(".log-entry")).toHaveLength(2);

    const queryInput = wrapper.find('input[name="logQuery"]');
    const levelSelect = wrapper.find('select[name="logLevel"]');
    expect(queryInput.exists()).toBe(true);
    expect(levelSelect.exists()).toBe(true);

    await queryInput.setValue("Database");
    await levelSelect.setValue("error");

    expect(wrapper.emitted("filterChange")).toBeTruthy();
    const lastEmission = wrapper.emitted("filterChange")?.slice(-1)[0][0];
    expect(lastEmission).toMatchObject({
      query: "Database",
      level: "error",
    });
  });

  it("renders accessible live tail status badge reflecting streaming state", () => {
    const live = mount(ServiceLogs, { props: { logs: [], streaming: true } });
    const liveBadge = live.find(".logs-stream-badge");
    expect(liveBadge.exists()).toBe(true);
    expect(liveBadge.attributes("role")).toBe("status");
    expect(liveBadge.attributes("aria-live")).toBe("polite");
    expect(liveBadge.classes()).toContain("active");
    expect(liveBadge.text()).toBe("Live tail");

    const snapshot = mount(ServiceLogs, { props: { logs: [], streaming: false } });
    const snapBadge = snapshot.find(".logs-stream-badge");
    expect(snapBadge.classes()).toContain("inactive");
    expect(snapBadge.text()).toBe("Snapshot");
    expect(snapshot.find(".logs-empty").exists()).toBe(true);
    expect(snapshot.find(".logs-empty").text()).toBe("No logs available");

    const withLogs = mount(ServiceLogs, {
      props: {
        logs: [{ timestamp: "2026-11-28T21:00:00Z", level: "info", message: "ok" }],
        streaming: true,
      },
    });
    expect(withLogs.find(".logs-empty").exists()).toBe(false);
  });
});
