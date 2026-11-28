import type { FastifyInstance } from "fastify";
import type { ControlCenterEvent } from "../interfaces/events.ts";
import type { EventBus } from "../services/eventBus.ts";

export function formatSseEvent(event: ControlCenterEvent): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function registerEventsRoutes(
  app: FastifyInstance,
  options: { eventBus: EventBus; heartbeatMs?: number }
) {
  const { eventBus, heartbeatMs = 25000 } = options;
  const activeClosers = new Set<() => void>();

  app.addHook("preClose", async () => {
    for (const close of Array.from(activeClosers)) {
      close();
    }
  });

  app.get("/api/health", async () => {
    return {
      status: "ok",
      timestamp: new Date().toISOString(),
      sseClients: eventBus.getSubscriberCount(),
    };
  });

  app.get<{ Querystring: { serviceId?: string } }>(
    "/api/events",
    async (request, reply) => {
      const serviceId = request.query?.serviceId;

      reply.hijack();
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });

      const initialEvent: ControlCenterEvent = {
        id: "0",
        type: "connected",
        timestamp: new Date().toISOString(),
        data: { serviceId: serviceId ?? null },
      };
      reply.raw.write(formatSseEvent(initialEvent));

      const unsubscribe = eventBus.subscribe((event) => {
        if (serviceId && event.data.serviceId !== serviceId) {
          return;
        }
        if (!reply.raw.writableEnded) {
          reply.raw.write(formatSseEvent(event));
        }
      });

      const heartbeat = setInterval(() => {
        if (!reply.raw.writableEnded) {
          reply.raw.write(": heartbeat\n\n");
        }
      }, heartbeatMs);
      heartbeat.unref?.();

      let closed = false;
      let closer: (() => void) | undefined;

      const cleanup = (endStream: boolean) => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        if (closer) {
          activeClosers.delete(closer);
        }
        if (endStream && !reply.raw.writableEnded) {
          reply.raw.end();
        }
      };

      closer = () => cleanup(true);
      activeClosers.add(closer);
      request.raw.on("close", () => cleanup(false));
    }
  );
}
