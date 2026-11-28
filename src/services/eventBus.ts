import type {
  ControlCenterEvent,
  ControlCenterEventType,
  EventListener,
} from "../interfaces/events.ts";

export class EventBus {
  private listeners: Set<EventListener> = new Set();
  private seq = 0;

  publish(
    type: ControlCenterEventType,
    data: Record<string, unknown> = {}
  ): ControlCenterEvent {
    this.seq += 1;
    const event: ControlCenterEvent = {
      id: String(this.seq),
      type,
      timestamp: new Date().toISOString(),
      data,
    };

    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event);
      } catch {
        // Isolate failing subscribers so other SSE streams stay active.
      }
    }

    return event;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.listeners.delete(listener);
    };
  }

  getSubscriberCount(): number {
    return this.listeners.size;
  }
}
