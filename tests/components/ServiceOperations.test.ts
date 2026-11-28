// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import ServiceOperations from "../../src/components/ServiceOperations.vue";
import type { PendingOperation, AuditEntry } from "../../src/interfaces/operation.ts";

describe("ServiceOperations component", () => {
  it("renders action buttons and prompts explicit confirmation displaying risk level badge before confirming", async () => {
    const pendingOp: PendingOperation = {
      id: "op-123",
      serviceId: "srv-1",
      action: "stop",
      riskLevel: "L3",
      status: "pending",
      expiresAt: new Date(Date.now() + 300000).toISOString(),
      confirmationToken: "token-abc-123",
      createdAt: new Date().toISOString(),
    };

    const auditTrail: AuditEntry[] = [
      {
        id: "aud-1",
        actor: "admin",
        action: "restart",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: "2026-11-04T12:00:00Z",
      },
    ];

    const wrapper = mount(ServiceOperations, {
      props: {
        serviceId: "srv-1",
        serviceName: "vaultwarden",
        status: "running",
        allowedActions: ["start", "stop", "restart"],
        pendingOperation: null,
        auditLog: auditTrail,
      },
    });

    // 1. Action buttons exist
    const stopBtn = wrapper.find('button[data-action="stop"]');
    expect(stopBtn.exists()).toBe(true);

    await stopBtn.trigger("click");
    expect(wrapper.emitted("requestAction")).toBeTruthy();
    expect(wrapper.emitted("requestAction")?.[0]).toEqual(["stop", "srv-1"]);

    // 2. Set pending operation prop to display confirmation UI
    await wrapper.setProps({ pendingOperation: pendingOp });

    const confirmationBox = wrapper.find(".confirmation-dialog");
    expect(confirmationBox.exists()).toBe(true);

    const riskBadge = confirmationBox.find(".risk-badge");
    expect(riskBadge.exists()).toBe(true);
    expect(riskBadge.text()).toContain("L3");
    expect(confirmationBox.text()).toContain("stop");

    // 3. Confirm trigger
    const confirmBtn = confirmationBox.find(".btn-confirm");
    expect(confirmBtn.exists()).toBe(true);
    await confirmBtn.trigger("click");

    expect(wrapper.emitted("confirmOperation")).toBeTruthy();
    expect(wrapper.emitted("confirmOperation")?.[0]).toEqual(["op-123", "token-abc-123"]);

    // 4. Audit trail renders previous events
    const auditSection = wrapper.find(".audit-trail");
    expect(auditSection.exists()).toBe(true);
    expect(auditSection.text()).toContain("restart");
    expect(auditSection.text()).toContain("success");
    expect(auditSection.text()).toContain("L2");
  });

  it("collapses consecutive duplicate audit entries and paginates at max 5 rows per page", async () => {
    const baseTime = Date.parse("2026-11-28T16:00:00.000Z");
    const duplicateTrail: AuditEntry[] = [
      // Consecutive restarts (should group into 1 row with ×3)
      {
        id: "dup-1",
        actor: "admin",
        action: "restart",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 1000).toISOString(),
      },
      {
        id: "dup-2",
        actor: "admin",
        action: "restart",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 2000).toISOString(),
      },
      {
        id: "dup-3",
        actor: "admin",
        action: "restart",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 3000).toISOString(),
      },
      // 5 more distinct alternating entries to produce 6 groups total (2 pages: 5 + 1)
      {
        id: "e-4",
        actor: "admin",
        action: "stop",
        riskLevel: "L3",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 4000).toISOString(),
      },
      {
        id: "e-5",
        actor: "admin",
        action: "start",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 5000).toISOString(),
      },
      {
        id: "e-6",
        actor: "agent",
        action: "stop",
        riskLevel: "L3",
        serviceId: "srv-1",
        outcome: "rejected",
        timestamp: new Date(baseTime + 6000).toISOString(),
      },
      {
        id: "e-7",
        actor: "agent",
        action: "restart",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "failure",
        timestamp: new Date(baseTime + 7000).toISOString(),
      },
      {
        id: "e-8",
        actor: "admin",
        action: "start",
        riskLevel: "L2",
        serviceId: "srv-1",
        outcome: "success",
        timestamp: new Date(baseTime + 8000).toISOString(),
      },
    ];

    const wrapper = mount(ServiceOperations, {
      props: {
        serviceId: "srv-1",
        auditLog: duplicateTrail,
      },
    });

    // Page 1 shows newest 5 grouped entries
    expect(wrapper.findAll(".audit-item")).toHaveLength(5);
    expect(wrapper.find(".audit-count").text()).toContain("8 events · 6 grouped");
    expect(wrapper.find(".pagination-summary").text()).toBe("1–5 of 6");

    // Navigate to page 2 -> shows the oldest grouped entry (×3 repeated restart)
    await wrapper.find('button[data-action="next-page"]').trigger("click");
    const page2Items = wrapper.findAll(".audit-item");
    expect(page2Items).toHaveLength(1);
    expect(page2Items[0].find(".audit-repeat-badge").text()).toBe("×3");
    expect(wrapper.find(".pagination-summary").text()).toBe("6–6 of 6");

    // Navigate back to page 1
    await wrapper.find('button[data-action="prev-page"]').trigger("click");
    expect(wrapper.findAll(".audit-item")).toHaveLength(5);
  });
});
