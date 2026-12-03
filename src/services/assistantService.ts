import type { ToolService } from "./toolService.ts";
import type { OperationService } from "./operationService.ts";
import { redactLogMessage } from "./serviceManager.ts";
import { actorNameFromPrincipal, canRequestRiskLevel } from "./authz.ts";
import type {
  LlmProvider,
  DiagnosticRequest,
  DiagnosticResponse,
  ToolCallTrace,
  StructuredDiagnosis,
} from "../interfaces/assistant.ts";
import type { PendingOperation, RiskLevel } from "../interfaces/operation.ts";

export interface AssistantServiceOptions {
  toolService: ToolService;
  operationService?: OperationService;
  llmProvider?: LlmProvider;
  maxIterations?: number;
}

function redactDiagnosis(diagnosis: StructuredDiagnosis): StructuredDiagnosis {
  return {
    facts: (diagnosis.facts || []).map(redactLogMessage),
    hypotheses: (diagnosis.hypotheses || []).map(redactLogMessage),
    evidence: (diagnosis.evidence || []).map(redactLogMessage),
    recommendations: (diagnosis.recommendations || []).map(redactLogMessage),
  };
}

export class AssistantService {
  private toolService: ToolService;
  private operationService?: OperationService;
  private llmProvider?: LlmProvider;
  private maxIterations: number;

  constructor(options: AssistantServiceOptions) {
    this.toolService = options.toolService;
    this.operationService = options.operationService;
    this.llmProvider = options.llmProvider;
    this.maxIterations = options.maxIterations ?? 5;
  }

  async diagnose(request: DiagnosticRequest): Promise<DiagnosticResponse> {
    if (!this.llmProvider) {
      throw new Error("LLM provider is not configured or unavailable");
    }

    const availableTools = this.toolService.getTools();
    const toolTraces: ToolCallTrace[] = [];
    let finalDiagnosis: StructuredDiagnosis | null = null;
    let proposedOperation: PendingOperation | undefined;
    let proposalRejectionReason: string | undefined;

    for (let step = 0; step < this.maxIterations; step++) {
      const output = await this.llmProvider.chat({
        query: request.query,
        serviceId: request.serviceId,
        step,
        availableTools,
        toolResults: toolTraces,
      });

      if (output.toolCall) {
        const toolName = output.toolCall.tool.toLowerCase();
        const isWriteTool =
          toolName === "restart_service" ||
          toolName === "stop_service" ||
          toolName === "start_service" ||
          toolName === "execute_operation" ||
          toolName.startsWith("restart") ||
          toolName.startsWith("stop") ||
          (toolName.startsWith("start") && !toolName.includes("status"));

        if (isWriteTool) {
          toolTraces.push({
            tool: output.toolCall.tool,
            parameters: output.toolCall.parameters,
            error:
              "Write operations cannot be executed directly via tool calls. Autonomous write operations are prohibited; propose a pending recovery action instead.",
          });

          if (this.operationService) {
            const targetServiceId =
              output.toolCall.parameters?.service_id ||
              output.toolCall.parameters?.serviceId ||
              request.serviceId ||
              "unknown";
            const action = toolName.includes("stop")
              ? "stop"
              : toolName.includes("start") && !toolName.includes("restart")
              ? "start"
              : "restart";
            const riskLevel = action === "stop" ? "L3" : "L2";

            this.operationService.recordAudit({
              actor: "assistant",
              action,
              riskLevel,
              serviceId: targetServiceId,
              outcome: "rejected",
              details: "Autonomous write tool execution blocked",
            });
          }
        } else {
          try {
            const result = await this.toolService.execute(
              output.toolCall.tool,
              output.toolCall.parameters
            );
            toolTraces.push({
              tool: output.toolCall.tool,
              parameters: output.toolCall.parameters,
              result,
            });
          } catch (err: any) {
            toolTraces.push({
              tool: output.toolCall.tool,
              parameters: output.toolCall.parameters,
              error: err?.message || "Tool execution failed",
            });
          }
        }
      }

      if (output.proposedAction && this.operationService) {
        const targetServiceId = output.proposedAction.serviceId || request.serviceId;
        if (targetServiceId) {
          const action = output.proposedAction.action;
          const riskLevel: RiskLevel = action === "stop" ? "L3" : "L2";
          if (request.principal && !canRequestRiskLevel(request.principal, riskLevel)) {
            const actorRoleOrScope =
              request.principal.kind === "user"
                ? request.principal.role
                : request.principal.scope;
            proposalRejectionReason = `Role ${actorRoleOrScope} is not permitted to request ${riskLevel} action ${action}`;
            this.operationService.recordAudit({
              actor: actorNameFromPrincipal(request.principal, "assistant"),
              action,
              riskLevel,
              serviceId: targetServiceId,
              outcome: "rejected",
              details: proposalRejectionReason,
            });
          } else {
            const res = await this.operationService.requestOperation({
              serviceId: targetServiceId,
              action,
              actor: "assistant",
            });
            if ("operation" in res) {
              proposedOperation = res.operation;
            } else {
              proposalRejectionReason = res.error;
            }
          }
        }
      }

      if (output.diagnosis) {
        finalDiagnosis = output.diagnosis;
        break;
      }
    }

    if (!finalDiagnosis) {
      finalDiagnosis = {
        facts: ["Reached maximum investigation iterations without conclusive model output"],
        hypotheses: [],
        evidence: [],
        recommendations: ["Retry the inquiry or narrow the requested scope"],
      };
    }

    return {
      query: request.query,
      toolTraces,
      diagnosis: redactDiagnosis(finalDiagnosis),
      proposedOperation,
      proposalRejectionReason,
    };
  }
}
