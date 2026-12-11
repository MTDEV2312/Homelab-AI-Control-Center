import type { FastifyInstance } from "fastify";
import type { N8nService } from "../services/n8nService.ts";
import type { N8nExecutionFilter, N8nFailedExecutionFilter } from "../interfaces/n8n.ts";
import { actorNameFromPrincipal } from "../services/authz.ts";

export function registerN8nRoutes(
  app: FastifyInstance,
  options: { n8nService: N8nService }
) {
  const { n8nService } = options;

  app.get("/api/n8n/workflows", async () => {
    return n8nService.listWorkflows();
  });

  app.get<{ Querystring: Omit<N8nExecutionFilter, "unreviewedOnly"> & { unreviewedOnly?: boolean | string } }>(
    "/api/n8n/executions",
    async (request) => {
      const { unreviewedOnly, ...rest } = request.query;
      return n8nService.listExecutions({
        ...rest,
        unreviewedOnly: unreviewedOnly === true || unreviewedOnly === "true",
      });
    }
  );

  app.get<{ Querystring: N8nFailedExecutionFilter }>(
    "/api/n8n/executions/failed",
    async (request) => {
      return n8nService.listFailedExecutions(request.query);
    }
  );

  app.post<{ Params: { id: string }; Body: { notes?: unknown } }>(
    "/api/n8n/executions/:id/review",
    async (request, reply) => {
      const body = request.body ?? {};
      let notes: string | undefined;
      if (body.notes !== undefined) {
        if (typeof body.notes !== "string") {
          return reply.status(400).send({ error: "Review notes must be a string" });
        }
        const trimmed = body.notes.trim();
        if (trimmed.length > 500) {
          return reply.status(400).send({ error: "Review notes must be 500 characters or fewer" });
        }
        if (trimmed) {
          notes = trimmed;
        }
      }

      const executionId = request.params.id.trim();
      if (!executionId) {
        return reply.status(400).send({ error: "Execution ID is required" });
      }

      const review = n8nService.reviewExecution(executionId, {
        reviewedBy: actorNameFromPrincipal(request.authPrincipal),
        notes,
      });
      return reply.status(200).send({ review });
    }
  );

  app.delete<{ Params: { id: string } }>(
    "/api/n8n/executions/:id/review",
    async (request, reply) => {
      const executionId = request.params.id.trim();
      if (!executionId) {
        return reply.status(400).send({ error: "Execution ID is required" });
      }

      const reopened = n8nService.reopenExecution(executionId);
      return reply.status(200).send({ executionId, reopened });
    }
  );
}
