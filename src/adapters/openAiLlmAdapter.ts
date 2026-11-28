import type { LlmChatInput, LlmChatOutput, LlmProvider } from "../interfaces/assistant.ts";
import type { OperationAction } from "../interfaces/operation.ts";

export interface OpenAiLlmAdapterOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
}

const ALLOWED_ACTIONS = new Set<OperationAction>(["start", "stop", "restart"]);

const SYSTEM_PROMPT = [
  "You are a homelab diagnostics assistant.",
  "Respond with strict JSON only, containing either:",
  '1) {"toolCall":{"tool":string,"parameters":object}} to run a read-only tool from availableTools, or',
  '2) {"diagnosis":{"facts":string[],"hypotheses":string[],"evidence":string[],"recommendations":string[]},"proposedAction"?:{"action":"start"|"stop"|"restart","serviceId"?:string}}.',
].join(" ");

/** OpenAI-compatible /v1/chat/completions LLM provider adapter. */
export class OpenAiLlmAdapter implements LlmProvider {
  private endpointUrl: string;
  private model: string;
  private apiKey?: string;
  private timeoutMs: number;

  constructor(options: OpenAiLlmAdapterOptions) {
    const cleanBase = options.baseUrl.trim().replace(/\/+$/, "");
    this.model = options.model.trim();
    if (!cleanBase || !this.model) {
      throw new Error("OpenAiLlmAdapter requires both baseUrl and model");
    }
    this.endpointUrl = cleanBase.endsWith("/v1")
      ? `${cleanBase}/chat/completions`
      : `${cleanBase}/v1/chat/completions`;
    this.apiKey = options.apiKey?.trim() || undefined;
    this.timeoutMs = options.timeoutMs ?? 30000;
  }

  async chat(input: LlmChatInput): Promise<LlmChatOutput> {
    let response: Response;
    try {
      response = await fetch(this.endpointUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
        },
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          model: this.model,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYSTEM_PROMPT },
            {
              role: "user",
              content: JSON.stringify({
                query: input.query,
                serviceId: input.serviceId,
                step: input.step,
                availableTools: input.availableTools,
                toolResults: input.toolResults,
              }),
            },
          ],
        }),
      });
    } catch (err: any) {
      if (err?.name === "TimeoutError" || err?.name === "AbortError") {
        throw new Error(`LLM provider request timed out after ${this.timeoutMs}ms`);
      }
      throw new Error(`LLM provider connection failed: ${err?.message || "unknown error"}`);
    }

    if (!response.ok) {
      throw new Error(`LLM provider request failed with status ${response.status}`);
    }

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = data.choices?.[0]?.message?.content?.trim();
    if (!rawContent) {
      throw new Error("LLM provider returned empty content");
    }

    let parsed: LlmChatOutput;
    try {
      parsed = JSON.parse(rawContent) as LlmChatOutput;
    } catch {
      throw new Error("LLM provider returned invalid JSON");
    }
    const toolCall =
      parsed.toolCall && typeof parsed.toolCall.tool === "string"
        ? { tool: parsed.toolCall.tool, parameters: parsed.toolCall.parameters ?? {} }
        : undefined;
    const rawAction = parsed.proposedAction?.action;
    const proposedAction =
      rawAction && ALLOWED_ACTIONS.has(rawAction)
        ? {
            action: rawAction,
            ...(typeof parsed.proposedAction?.serviceId === "string"
              ? { serviceId: parsed.proposedAction.serviceId }
              : {}),
          }
        : undefined;

    return {
      ...(toolCall ? { toolCall } : {}),
      ...(parsed.diagnosis ? { diagnosis: parsed.diagnosis } : {}),
      ...(proposedAction ? { proposedAction } : {}),
    };
  }
}
