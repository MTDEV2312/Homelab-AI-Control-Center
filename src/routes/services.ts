import type { FastifyInstance } from "fastify";
import type { ServiceManager } from "../services/serviceManager.ts";
import type { LogFilterOptions, LogLevel } from "../interfaces/service.ts";
import type { OperationAction } from "../interfaces/operation.ts";

export interface ServicesRouteOptions {
  serviceManager: ServiceManager;
  heartbeatMs?: number;
}

export async function registerServicesRoutes(
  app: FastifyInstance,
  options: ServicesRouteOptions
) {
  const { serviceManager, heartbeatMs = 25000 } = options;
  const activeLogClosers = new Set<() => void>();

  app.addHook("preClose", async () => {
    for (const close of Array.from(activeLogClosers)) {
      close();
    }
  });

  app.post<{
    Body: { name: string; externalId: string; integration: string; allowedActions?: OperationAction[] };
  }>("/api/services", async (request, reply) => {
    const created = await serviceManager.register(request.body);
    return reply.status(201).send(created);
  });

  app.get("/api/services", async () => {
    return serviceManager.list();
  });

  app.get<{ Params: { id: string } }>("/api/services/:id", async (request, reply) => {
    const result = await serviceManager.getById(request.params.id);
    if (!result) {
      return reply.status(404).send({ message: "Service not found" });
    }
    return result;
  });

  app.patch<{
    Params: { id: string };
    Body: { name?: unknown; externalId?: unknown };
  }>("/api/services/:id", async (request, reply) => {
    const body = request.body ?? {};
    if (body.name === undefined && body.externalId === undefined) {
      return reply.status(400).send({ error: "At least one of name or externalId is required" });
    }

    const patch: { name?: string; externalId?: string } = {};
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || body.name.trim().length === 0) {
        return reply.status(400).send({ error: "Service name cannot be empty" });
      }
      patch.name = body.name.trim();
    }
    if (body.externalId !== undefined) {
      if (typeof body.externalId !== "string" || body.externalId.trim().length === 0) {
        return reply.status(400).send({ error: "Container ID / Name cannot be empty" });
      }
      patch.externalId = body.externalId.trim();
    }

    const updated = await serviceManager.update(request.params.id, patch);
    if (!updated) {
      return reply.status(404).send({ message: "Service not found" });
    }
    return updated;
  });

  app.delete<{ Params: { id: string } }>("/api/services/:id", async (request, reply) => {
    const deleted = await serviceManager.delete(request.params.id);
    if (!deleted) {
      return reply.status(404).send({ message: "Service not found" });
    }
    return { deleted: true, id: deleted.id };
  });

  app.get<{ Params: { id: string }; Querystring: LogFilterOptions }>(
    "/api/services/:id/logs",
    async (request, reply) => {
      const result = await serviceManager.getLogs(request.params.id, request.query);
      if (!result) {
        return reply.status(404).send({ message: "Service not found" });
      }
      return result;
    }
  );

  app.get<{
    Params: { id: string };
    Querystring: { query?: string; level?: LogLevel; since?: string; tail?: string };
  }>("/api/services/:id/logs/stream", async (request, reply) => {
    const { id } = request.params;
    if (!serviceManager.hasService(id)) {
      return reply.status(404).send({ message: "Service not found" });
    }

    const parsedTail = Number(request.query?.tail);
    const tail =
      !Number.isNaN(parsedTail) && parsedTail > 0 ? Math.min(parsedTail, 500) : 100;

    reply.hijack();
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ serviceId: id })}\n\n`);

    let closed = false;
    let stopUpstream: (() => void) | null = null;
    let closer: (() => void) | undefined;

    const heartbeat = setInterval(() => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(": heartbeat\n\n");
      }
    }, heartbeatMs);
    heartbeat.unref?.();

    const cleanup = (endStream: boolean) => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      stopUpstream?.();
      if (closer) {
        activeLogClosers.delete(closer);
      }
      if (endStream && !reply.raw.writableEnded) {
        reply.raw.end();
      }
    };

    closer = () => cleanup(true);
    activeLogClosers.add(closer);
    request.raw.on("close", () => cleanup(false));

    stopUpstream = serviceManager.streamLogs(
      id,
      (entry) => {
        if (!closed && !reply.raw.writableEnded) {
          reply.raw.write(`event: log\ndata: ${JSON.stringify(entry)}\n\n`);
        }
      },
      {
        query: request.query?.query,
        level: request.query?.level,
        since: request.query?.since,
        tail,
        onEnd: () => {
          if (!closed && !reply.raw.writableEnded) {
            reply.raw.write(
              `event: stream.ended\ndata: ${JSON.stringify({
                serviceId: id,
                reason: "container_stream_ended",
              })}\n\n`
            );
          }
          cleanup(true);
        },
        onError: (err) => {
          if (!closed && !reply.raw.writableEnded) {
            reply.raw.write(
              `event: stream.error\ndata: ${JSON.stringify({
                serviceId: id,
                message: err.message,
              })}\n\n`
            );
          }
          cleanup(true);
        },
      }
    );
  });

  app.post<{ Params: { id: string } }>(
    "/api/services/:id/health-check",
    async (request, reply) => {
      const result = await serviceManager.runHealthCheck(request.params.id);
      if (!result) {
        return reply.status(404).send({ message: "Service not found" });
      }
      return result;
    }
  );

  app.get<{ Params: { id: string } }>(
    "/api/services/:id/health-checks",
    async (request, reply) => {
      const result = await serviceManager.getHealthCheckHistory(request.params.id);
      if (!result) {
        return reply.status(404).send({ message: "Service not found" });
      }
      return result;
    }
  );
}
