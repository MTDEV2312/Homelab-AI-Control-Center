import type { FastifyInstance } from "fastify";
import type { OperationService } from "../services/operationService.ts";
import type { OperationAction, RiskLevel } from "../interfaces/operation.ts";
import {
  actorNameFromPrincipal,
  canConfirmRiskLevel,
  canRequestRiskLevel,
} from "../services/authz.ts";

export function registerOperationsRoutes(
  app: FastifyInstance,
  options: { operationService: OperationService }
) {
  const { operationService } = options;

  app.post<{
    Body: {
      serviceId: string;
      action: OperationAction;
    };
  }>("/api/operations/request", async (request, reply) => {
    const { serviceId, action } = request.body || {};
    if (!serviceId || !action) {
      return reply.status(400).send({ error: "Missing required fields: serviceId and action" });
    }

    const principal = request.authPrincipal;
    const actor = actorNameFromPrincipal(principal, "admin");
    if (principal && ["start", "stop", "restart"].includes(action)) {
      const riskLevel: RiskLevel = action === "stop" ? "L3" : "L2";
      if (!canRequestRiskLevel(principal, riskLevel)) {
        const message = `Insufficient permissions for ${riskLevel} action ${action}`;
        operationService.recordAudit({
          actor,
          action,
          riskLevel,
          serviceId,
          outcome: "rejected",
          details: message,
        });
        return reply.status(403).send({ error: message });
      }
    }

    const result = await operationService.requestOperation({ serviceId, action, actor });
    if ("error" in result) {
      return reply.status(result.code).send({ error: result.error });
    }

    return reply.status(201).send(result);
  });

  app.post<{
    Params: {
      id: string;
    };
    Body: {
      confirmationToken: string;
    };
  }>("/api/operations/:id/confirm", async (request, reply) => {
    const { id } = request.params;
    const { confirmationToken } = request.body || {};

    if (!confirmationToken) {
      return reply.status(400).send({ error: "Missing confirmationToken" });
    }

    const principal = request.authPrincipal;
    const actor = actorNameFromPrincipal(principal, "admin");
    if (principal) {
      if (principal.kind === "token") {
        return reply
          .status(403)
          .send({ error: "API tokens cannot confirm operations; human confirmation is required" });
      }
      const pending = operationService.getPendingOperation(id);
      if (pending && !canConfirmRiskLevel(principal, pending.riskLevel)) {
        const message = `Role ${principal.role} is not permitted to confirm ${pending.riskLevel} operations`;
        operationService.recordAudit({
          actor,
          action: pending.action,
          riskLevel: pending.riskLevel,
          serviceId: pending.serviceId,
          outcome: "rejected",
          details: message,
        });
        return reply.status(403).send({ error: message });
      }
    }

    const result = await operationService.confirmOperation(id, confirmationToken, actor);
    if ("error" in result) {
      return reply.status(result.code).send({ error: result.error });
    }

    return reply.status(200).send(result);
  });

  app.get<{
    Querystring: {
      serviceId?: string;
    };
  }>("/api/operations/pending", async (request) => {
    return operationService.listPendingOperations(request.query);
  });

  app.get<{
    Querystring: {
      serviceId?: string;
    };
  }>("/api/audit", async (request) => {
    return operationService.getAuditLog(request.query);
  });
}
