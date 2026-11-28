import type {
  N8nClient,
  N8nExecution,
  N8nExecutionStatus,
  N8nFailedExecutionFilter,
  N8nWorkflow,
} from "../interfaces/n8n.ts";

export interface N8nAdapterOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
}

interface RawN8nWorkflow {
  id: string | number;
  name: string;
  active?: boolean;
  isArchived?: boolean;
  updatedAt?: string;
}

interface RawN8nExecution {
  id: string | number;
  workflowId: string | number;
  status?: string;
  startedAt: string;
  stoppedAt?: string;
  workflowData?: { name?: string };
  data?: { resultData?: { error?: { message?: string } } };
  error?: { message?: string };
}

const EXECUTION_STATUS_MAP: Record<string, N8nExecutionStatus> = {
  success: "success",
  error: "error",
  crashed: "error",
  running: "running",
  waiting: "waiting",
  canceled: "canceled",
};

/** HTTP adapter reading workflows and executions from the n8n REST API. */
export class N8nAdapter implements N8nClient {
  private baseUrl: string;
  private apiKey: string;
  private timeoutMs: number;

  constructor(options: N8nAdapterOptions) {
    this.baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.apiKey = options.apiKey.trim();
    if (!this.baseUrl || !this.apiKey) {
      throw new Error("N8nAdapter requires both baseUrl and apiKey");
    }
    this.timeoutMs = options.timeoutMs ?? 5000;
  }

  private async fetchJson<T>(path: string): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: { "X-N8N-API-KEY": this.apiKey },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`n8n API request failed with status ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async getWorkflows(): Promise<N8nWorkflow[]> {
    const body = await this.fetchJson<{ data?: RawN8nWorkflow[] }>("/api/v1/workflows");

    return (body.data ?? [])
      .filter((wf) => !wf.isArchived)
      .map((wf) => ({
        id: String(wf.id),
        name: wf.name,
        active: Boolean(wf.active),
        ...(wf.updatedAt ? { updatedAt: wf.updatedAt } : {}),
      }));
  }

  async getExecutions(options?: N8nFailedExecutionFilter): Promise<N8nExecution[]> {
    const params = new URLSearchParams({ includeData: "true" });
    if (options?.workflowId) {
      params.set("workflowId", options.workflowId);
    }

    const body = await this.fetchJson<{ data?: RawN8nExecution[] }>(
      `/api/v1/executions?${params.toString()}`
    );

    return (body.data ?? []).map((ex) => {
      const errorMessage = ex.data?.resultData?.error?.message ?? ex.error?.message;
      const status = (ex.status ? EXECUTION_STATUS_MAP[ex.status] : undefined) ?? "waiting";

      return {
        id: String(ex.id),
        workflowId: String(ex.workflowId),
        workflowName: ex.workflowData?.name ?? String(ex.workflowId),
        status,
        startedAt: ex.startedAt,
        ...(ex.stoppedAt ? { stoppedAt: ex.stoppedAt } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };
    });
  }
}
