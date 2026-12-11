export type ControlCenterEventType =
  | "connected"
  | "service.registered"
  | "service.updated"
  | "service.deleted"
  | "health.checked"
  | "operation.requested"
  | "operation.confirmed"
  | "audit.recorded"
  | "incident.created"
  | "incident.updated"
  | "monitor.linked"
  | "n8n.execution.reviewed";

export interface ControlCenterEvent {
  id: string;
  type: ControlCenterEventType;
  timestamp: string;
  data: Record<string, unknown>;
}

export type EventListener = (event: ControlCenterEvent) => void;
