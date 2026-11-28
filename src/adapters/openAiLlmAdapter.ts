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

  constructor(options: OpenAiLlmAdapterOptions) {
    const cleanBase = options.baseUrl.trim().replace(/\/+$/, "");
    this.endpointUrl = cleanBase.endsWith("/v1")
      ? `${cleanBase}/chat/completions`
      : `${cleanBase}/v1/chat/completions`;
    this.model = options.model.trim();
    this.apiKey = options.apiKey?.trim() || undefined;
  }

  async chat(input: LlmChatInput): Promise<LlmChatOutput> {
    const response = await fetch(this.endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {}),
      },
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

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const parsed = JSON.parse(data.choices?.[0]?.message?.content ?? "{}") as LlmChatOutput;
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
