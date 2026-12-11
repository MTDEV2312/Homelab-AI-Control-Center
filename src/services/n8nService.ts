import { redactLogMessage } from "./serviceManager.ts";
import type { EventBus } from "./eventBus.ts";
import type { ControlCenterRepository } from "../interfaces/repository.ts";
import type {
  N8nClient,
  N8nWorkflowsResult,
  N8nExecutionFilter,
  N8nExecutionReview,
  N8nExecutionsResult,
  N8nFailedExecutionFilter,
  N8nFailedExecutionsResult,
} from "../interfaces/n8n.ts";

export class N8nService {
  private client?: N8nClient;
  private repository?: ControlCenterRepository;
  private eventBus?: EventBus;
  private reviews = new Map<string, N8nExecutionReview>();

  constructor(
    options: {
      client?: N8nClient;
      repository?: ControlCenterRepository;
      eventBus?: EventBus;
    } = {}
  ) {
    this.client = options.client;
    this.repository = options.repository;
    this.eventBus = options.eventBus;
  }

  hasClient(): boolean {
    return Boolean(this.client);
  }

  private getReviewsMap(): Map<string, N8nExecutionReview> {
    return this.repository ? this.repository.listN8nExecutionReviews() : this.reviews;
  }

  reviewExecution(
    executionId: string,
    input: { reviewedBy: string; notes?: string }
  ): N8nExecutionReview {
    const trimmedId = executionId.trim();
    if (!trimmedId) {
      throw new Error("Execution ID is required");
    }

    const trimmedNotes = input.notes?.trim();
    const review: N8nExecutionReview = {
      executionId: trimmedId,
      reviewedBy: input.reviewedBy,
      reviewedAt: new Date().toISOString(),
      ...(trimmedNotes ? { notes: trimmedNotes } : {}),
    };

    if (this.repository) {
      this.repository.saveN8nExecutionReview(review);
    } else {
      this.reviews.set(trimmedId, review);
    }
    this.eventBus?.publish("n8n.execution.reviewed", {
      executionId: trimmedId,
      reviewed: true,
      reviewedBy: review.reviewedBy,
    });
    return review;
  }

  reopenExecution(executionId: string): boolean {
    const trimmedId = executionId.trim();
    if (!trimmedId) {
      return false;
    }

    const existed = this.repository
      ? this.repository.deleteN8nExecutionReview(trimmedId)
      : this.reviews.delete(trimmedId);
    if (existed) {
      this.eventBus?.publish("n8n.execution.reviewed", {
        executionId: trimmedId,
        reviewed: false,
      });
    }
    return existed;
  }

  async listWorkflows(): Promise<N8nWorkflowsResult> {
    if (!this.client) {
      return {
        integrationStatus: "available",
        summary: { total: 0, active: 0, failedExecutions: 0 },
        workflows: [],
      };
    }

    try {
      const workflows = await this.client.getWorkflows();
      const executions = this.client.getExecutions
        ? await this.client.getExecutions()
        : [];
      const active = workflows.filter((w) => w.active).length;
      const failedExecutions = executions.filter((e) => e.status === "error").length;

      return {
        integrationStatus: "available",
        summary: {
          total: workflows.length,
          active,
          failedExecutions,
        },
        workflows,
      };
    } catch {
      return {
        integrationStatus: "unavailable",
        summary: { total: 0, active: 0, failedExecutions: 0 },
        workflows: [],
      };
    }
  }

  private async fetchFilteredExecutions(
    filter?: N8nExecutionFilter
  ): Promise<N8nExecutionsResult> {
    if (!this.client?.getExecutions) {
      return {
        integrationStatus: "available",
        executions: [],
        unreviewedFailures: 0,
      };
    }

    try {
      let scoped = await this.client.getExecutions(filter);

      if (filter?.workflowId) {
        scoped = scoped.filter((e) => e.workflowId === filter.workflowId);
      }

      if (filter?.since) {
        const sinceMs = new Date(filter.since).getTime();
        if (!isNaN(sinceMs)) {
          scoped = scoped.filter((e) => new Date(e.startedAt).getTime() >= sinceMs);
        }
      }

      const reviews = this.getReviewsMap();
      const unreviewedFailures = scoped.filter(
        (e) => e.status === "error" && !reviews.has(e.id)
      ).length;

      let filtered = scoped;
      if (filter?.status) {
        filtered = filtered.filter((e) => e.status === filter.status);
      }
      if (filter?.unreviewedOnly) {
        filtered = filtered.filter((e) => e.status === "error" && !reviews.has(e.id));
      }

      const executions = filtered.map((e) => {
        const review = reviews.get(e.id);
        return {
          ...e,
          ...(e.errorMessage ? { errorMessage: redactLogMessage(e.errorMessage) } : {}),
          ...(review ? { review } : {}),
        };
      });

      return {
        integrationStatus: "available",
        executions,
        unreviewedFailures,
      };
    } catch {
      return {
        integrationStatus: "unavailable",
        executions: [],
      };
    }
  }

  async listExecutions(filter?: N8nExecutionFilter): Promise<N8nExecutionsResult> {
    const result = await this.fetchFilteredExecutions(filter);
    return {
      integrationStatus: result.integrationStatus,
      executions: [...result.executions].sort(
        (a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)
      ),
      ...(result.unreviewedFailures !== undefined
        ? { unreviewedFailures: result.unreviewedFailures }
        : {}),
    };
  }

  async listFailedExecutions(
    filter?: N8nFailedExecutionFilter
  ): Promise<N8nFailedExecutionsResult> {
    const result = await this.fetchFilteredExecutions({ ...filter, status: "error" });
    return {
      integrationStatus: result.integrationStatus,
      executions: result.executions,
    };
  }
}
