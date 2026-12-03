import type { ToolDefinition } from "../interfaces/tool.ts";
import type { JsonRpcRequest, JsonRpcResponse } from "../interfaces/mcp.ts";
import type { AuthPrincipal } from "../interfaces/auth.ts";
import type { RiskLevel } from "../interfaces/operation.ts";
import {
  actorNameFromPrincipal,
  canProposeViaMcp,
  canRequestRiskLevel,
} from "./authz.ts";
import type { ToolService } from "./toolService.ts";
import type { IncidentService } from "./incidentService.ts";
import type { OperationService } from "./operationService.ts";

const MCP_EXTRA_TOOLS: ToolDefinition[] = [
  {
    name: "list_incidents",
    description: "List recorded service incidents with optional service_id and status filters",
    readOnly: true,
    inputSchema: {
      type: "object",
      properties: {
        service_id: {
          type: "string",
          description: "Filter incidents by service ID",
        },
        status: {
          type: "string",
          description: "Filter incidents by lifecycle status",
          enum: ["open", "investigating", "mitigated", "resolved"],
        },
      },
    },
  },
  {
    name: "request_service_operation",
    description:
      "Request a controlled container operation (start, stop, restart). Creates a pending operation (L2/L3) requiring human confirmation.",
    readOnly: false,
    inputSchema: {
      type: "object",
      properties: {
        service_id: {
          type: "string",
          description: "ID of the target service",
        },
        action: {
          type: "string",
          description: "Operation action to request",
          enum: ["start", "stop", "restart"],
        },
      },
      required: ["service_id", "action"],
    },
  },
];

export class McpService {
  private toolService: ToolService;
  private incidentService: IncidentService;
  private operationService: OperationService;

  constructor(options: {
    toolService: ToolService;
    incidentService: IncidentService;
    operationService: OperationService;
  }) {
    this.toolService = options.toolService;
    this.incidentService = options.incidentService;
    this.operationService = options.operationService;
  }

  getMcpTools(principal?: AuthPrincipal | null): ToolDefinition[] {
    const allTools = [...this.toolService.getTools(), ...MCP_EXTRA_TOOLS];
    if (principal && !canProposeViaMcp(principal)) {
      return allTools.filter((tool) => tool.readOnly);
    }
    return allTools;
  }

  async handleRpc(
    request: JsonRpcRequest,
    principal?: AuthPrincipal | null
  ): Promise<JsonRpcResponse> {
    const id = request.id ?? null;

    if (request.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          serverInfo: {
            name: "homelab-ai-control-center-mcp",
            version: "0.1.0",
          },
          capabilities: {
            tools: {},
          },
        },
      };
    }

    if (request.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: this.getMcpTools(principal),
        },
      };
    }

    if (request.method === "tools/call") {
      const toolName = request.params?.name;
      const args = (request.params?.arguments || {}) as Record<string, any>;

      if (!toolName) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: "Missing tool name",
          },
        };
      }

      try {
        let data: any;
        if (
          toolName === "list_services" ||
          toolName === "get_service_status" ||
          toolName === "search_logs"
        ) {
          data = await this.toolService.execute(toolName, args);
        } else if (toolName === "list_incidents") {
          const allowedStatuses = ["open", "investigating", "mitigated", "resolved"];
          if (args.status && !allowedStatuses.includes(args.status)) {
            throw new Error(
              `Invalid incident status: ${args.status}. Must be one of: ${allowedStatuses.join(", ")}`
            );
          }
          const incidents = this.incidentService.list({
            serviceId: args.service_id,
            status: args.status,
          });
          data = { incidents };
        } else if (toolName === "request_service_operation") {
          if (!args.service_id || !args.action) {
            throw new Error("Missing required parameters: service_id and action");
          }

          const actor = actorNameFromPrincipal(principal, "mcp");
          if (principal) {
            const action = String(args.action);
            const isValidAction = action === "start" || action === "stop" || action === "restart";
            const riskLevel: RiskLevel = action === "stop" ? "L3" : "L2";
            const allowed =
              canProposeViaMcp(principal) &&
              (principal.kind !== "user" || canRequestRiskLevel(principal, riskLevel));

            if (!allowed) {
              if (isValidAction) {
                this.operationService.recordAudit({
                  actor,
                  action,
                  riskLevel,
                  serviceId: String(args.service_id),
                  outcome: "rejected",
                  details: "Forbidden: insufficient scope or role to request operation",
                });
              }
              return {
                jsonrpc: "2.0",
                id,
                error: {
                  code: -32003,
                  message: "Forbidden: insufficient scope or role to request operation",
                },
              };
            }
          }

          const opResult = await this.operationService.requestOperation({
            serviceId: args.service_id,
            action: args.action,
            actor,
          });
          if ("error" in opResult) {
            throw new Error(opResult.error);
          }
          data = opResult;
        } else {
          return {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32601,
              message: `Unknown tool: ${toolName}`,
            },
          };
        }

        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(data) }],
            data,
            isError: false,
          },
        };
      } catch (err: any) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32602,
            message: err?.message || "Tool execution failed",
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${request.method}`,
      },
    };
  }
}
