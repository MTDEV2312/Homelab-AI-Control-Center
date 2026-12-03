import type { ToolDefinition } from "./tool.ts";
import type { OperationAction, PendingOperation } from "./operation.ts";
import type { AuthPrincipal } from "./auth.ts";

export interface ToolCallProposal {
  tool: string;
  parameters: Record<string, any>;
}

export interface ToolCallTrace {
  tool: string;
  parameters: Record<string, any>;
  result?: any;
  error?: string;
}

export interface StructuredDiagnosis {
  facts: string[];
  hypotheses: string[];
  evidence: string[];
  recommendations: string[];
}

export interface LlmChatInput {
  query: string;
  serviceId?: string;
  step: number;
  availableTools: ToolDefinition[];
  toolResults: ToolCallTrace[];
}

export interface LlmChatOutput {
  toolCall?: ToolCallProposal;
  diagnosis?: StructuredDiagnosis;
  proposedAction?: {
    action: OperationAction;
    serviceId?: string;
  };
}

export interface LlmProvider {
  chat(input: LlmChatInput): Promise<LlmChatOutput>;
}

export interface DiagnosticRequest {
  query: string;
  serviceId?: string;
  principal?: AuthPrincipal | null;
}

export interface DiagnosticResponse {
  query: string;
  toolTraces: ToolCallTrace[];
  diagnosis: StructuredDiagnosis;
  proposedOperation?: PendingOperation;
  proposalRejectionReason?: string;
}
