// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import N8nWorkflows from "../../src/components/N8nWorkflows.vue";
import type { N8nWorkflow, N8nExecution } from "../../src/interfaces/n8n.ts";

describe("N8nWorkflows component", () => {
  it("renders workflows with active/inactive badges, failed executions list, and emits filterFailedExecutions event", async () => {
    const workflows: N8nWorkflow[] = [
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
    ];

    const failedExecutions: N8nExecution[] = [
      {
        id: "ex-2",
        workflowId: "wf-2",
        workflowName: "Alert Webhook Relay",
        status: "error",
        startedAt: "2026-11-16T12:00:00Z",
        stoppedAt: "2026-11-16T12:00:03Z",
        errorMessage: "Webhook auth rejected: Bearer [REDACTED]",
      },
    ];

    const wrapper = mount(N8nWorkflows, {
      props: {
        summary: { total: 2, active: 1, failedExecutions: 1 },
        workflows,
        failedExecutions,
      },
    });

    // 1. Renders summary and workflow items with active/inactive badges
    expect(wrapper.text()).toContain("Active: 1");
    expect(wrapper.text()).toContain("Failed Executions: 1");

    const wf1 = wrapper.find('[data-workflow-id="wf-1"]');
    expect(wf1.exists()).toBe(true);
    expect(wf1.text()).toContain("Nightly Database Backup");
    expect(wf1.find(".workflow-state.active").exists()).toBe(true);

    const wf2 = wrapper.find('[data-workflow-id="wf-2"]');
    expect(wf2.exists()).toBe(true);
    expect(wf2.text()).toContain("Alert Webhook Relay");
    expect(wf2.find(".workflow-state.inactive").exists()).toBe(true);

    // 2. Renders failed executions with sanitized error message
    const failedItem = wrapper.find('[data-execution-id="ex-2"]');
    expect(failedItem.exists()).toBe(true);
    expect(failedItem.text()).toContain("Alert Webhook Relay");
    expect(failedItem.text()).toContain("Webhook auth rejected: Bearer [REDACTED]");

    // 3. Emits filterFailedExecutions when workflow filter select changes
    const filterSelect = wrapper.find('select[data-field="workflowFilter"]');
    expect(filterSelect.exists()).toBe(true);
    await filterSelect.setValue("wf-2");

    expect(wrapper.emitted("filterFailedExecutions")).toBeTruthy();
    expect(wrapper.emitted("filterFailedExecutions")?.[0]).toEqual([{ workflowId: "wf-2" }]);
  });

  it("renders complete execution history with status badges and emits filterExecutions for workflow and status filters", async () => {
    const workflows: N8nWorkflow[] = [
      { id: "wf-1", name: "Nightly Backup", active: true, lastExecutionStatus: "running" },
      { id: "wf-2", name: "Webhook Relay", active: true, lastExecutionStatus: "error" },
    ];

    const executions: N8nExecution[] = [
      {
        id: "ex-1",
        workflowId: "wf-1",
        workflowName: "Nightly Backup",
        status: "success",
        startedAt: "2026-11-16T10:00:00Z",
        stoppedAt: "2026-11-16T10:00:05Z",
      },
      {
        id: "ex-2",
        workflowId: "wf-2",
        workflowName: "Webhook Relay",
        status: "error",
        startedAt: "2026-11-16T12:00:00Z",
        errorMessage: "Timeout",
      },
      {
        id: "ex-3",
        workflowId: "wf-1",
        workflowName: "Nightly Backup",
        status: "running",
        startedAt: "2026-11-16T12:05:00Z",
      },
    ];

    const wrapper = mount(N8nWorkflows, {
      props: {
        summary: { total: 2, active: 2, failedExecutions: 1 },
        workflows,
        executions,
      },
    });

    const ex1 = wrapper.find('[data-execution-id="ex-1"]');
    expect(ex1.exists()).toBe(true);
    expect(ex1.find(".execution-status.success").text()).toBe("success");

    const ex2 = wrapper.find('[data-execution-id="ex-2"]');
    expect(ex2.exists()).toBe(true);
    expect(ex2.find(".execution-status.error").text()).toBe("error");
    expect(ex2.text()).toContain("Timeout");

    const ex3 = wrapper.find('[data-execution-id="ex-3"]');
    expect(ex3.exists()).toBe(true);
    expect(ex3.find(".execution-status.running").text()).toBe("running");

    const statusSelect = wrapper.find('select[data-field="statusFilter"]');
    expect(statusSelect.exists()).toBe(true);
    const optionValues = statusSelect.findAll("option").map((opt) => opt.attributes("value"));
    expect(optionValues).toEqual(["", "error", "success", "running", "waiting", "canceled"]);

    await statusSelect.setValue("error");
    expect(wrapper.emitted("filterExecutions")?.[0]).toEqual([{ status: "error" }]);

    await wrapper.find('select[data-field="workflowFilter"]').setValue("wf-2");
    expect(wrapper.emitted("filterExecutions")?.[1]).toEqual([
      { workflowId: "wf-2", status: "error" },
    ]);

    const emptyWrapper = mount(N8nWorkflows, {
      props: {
        summary: { total: 2, active: 2, failedExecutions: 0 },
        workflows,
        executions: [],
      },
    });
    expect(emptyWrapper.find(".executions-section .empty-state").exists()).toBe(true);
  });

  it("renders unreviewed failures count, review metadata, unreviewedOnly filter, operator/admin Mark Reviewed and Reopen actions, and hides actions for viewer", async () => {
    const workflows: N8nWorkflow[] = [
      { id: "wf-1", name: "Alert Relay", active: true, lastExecutionStatus: "error" },
    ];

    const executions: N8nExecution[] = [
      {
        id: "ex-ok",
        workflowId: "wf-1",
        workflowName: "Alert Relay",
        status: "success",
        startedAt: "2026-11-16T10:00:00Z",
      },
      {
        id: "ex-unreviewed",
        workflowId: "wf-1",
        workflowName: "Alert Relay",
        status: "error",
        startedAt: "2026-11-16T12:00:00Z",
        errorMessage: "Timeout",
      },
      {
        id: "ex-reviewed",
        workflowId: "wf-1",
        workflowName: "Alert Relay",
        status: "error",
        startedAt: "2026-11-16T11:00:00Z",
        errorMessage: "502",
        review: {
          executionId: "ex-reviewed",
          reviewedBy: "alice",
          reviewedAt: "2026-11-16T15:00:00Z",
          notes: "False alarm",
        },
      },
    ];

    const opWrapper = mount(N8nWorkflows, {
      props: {
        summary: { total: 1, active: 1, failedExecutions: 2 },
        workflows,
        executions,
        unreviewedFailures: 1,
        userRole: "operator",
      },
    });

    expect(opWrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 1"
    );

    const okItem = opWrapper.find('[data-execution-id="ex-ok"]');
    expect(okItem.find(".execution-review").exists()).toBe(false);

    const reviewedItem = opWrapper.find('[data-execution-id="ex-reviewed"]');
    expect(reviewedItem.find(".execution-review").exists()).toBe(true);
    expect(reviewedItem.text()).toContain("Reviewed");
    expect(reviewedItem.text()).toContain("alice");
    expect(reviewedItem.text()).toContain("2026-11-16T15:00:00Z");
    expect(reviewedItem.text()).toContain("False alarm");

    const reopenBtn = reviewedItem.find('[data-action="reopen-execution"]');
    expect(reopenBtn.exists()).toBe(true);
    await reopenBtn.trigger("click");
    expect(opWrapper.emitted("reopenExecution")?.[0]).toEqual(["ex-reviewed"]);

    const unreviewedItem = opWrapper.find('[data-execution-id="ex-unreviewed"]');
    expect(unreviewedItem.text()).toContain("Unreviewed");
    const startReviewBtn = unreviewedItem.find('[data-action="start-review-execution"]');
    expect(startReviewBtn.exists()).toBe(true);
    await startReviewBtn.trigger("click");

    const reviewForm = unreviewedItem.find('[data-form="review-execution"]');
    expect(reviewForm.exists()).toBe(true);
    await reviewForm.find('[data-field="reviewNote"]').setValue("Rotated webhook token");
    await reviewForm.trigger("submit");

    expect(opWrapper.emitted("reviewExecution")?.[0]).toEqual([
      "ex-unreviewed",
      "Rotated webhook token",
    ]);
    expect(unreviewedItem.find('[data-form="review-execution"]').exists()).toBe(false);

    const unreviewedFilter = opWrapper.find('input[data-field="unreviewedOnly"]');
    expect(unreviewedFilter.exists()).toBe(true);
    await unreviewedFilter.setValue(true);
    expect(opWrapper.emitted("filterExecutions")?.[0]).toEqual([{ unreviewedOnly: true }]);

    const viewerWrapper = mount(N8nWorkflows, {
      props: {
        summary: { total: 1, active: 1, failedExecutions: 2 },
        workflows,
        executions,
        unreviewedFailures: 1,
        userRole: "viewer",
      },
    });

    expect(viewerWrapper.find('[data-summary="unreviewedFailures"]').text()).toContain(
      "Unreviewed Failures: 1"
    );
    expect(viewerWrapper.text()).toContain("Reviewed");
    expect(viewerWrapper.text()).toContain("alice");
    expect(viewerWrapper.text()).toContain("False alarm");
    expect(viewerWrapper.find('[data-action="start-review-execution"]').exists()).toBe(false);
    expect(viewerWrapper.find('[data-action="reopen-execution"]').exists()).toBe(false);
    expect(viewerWrapper.find('[data-form="review-execution"]').exists()).toBe(false);
  });
});
