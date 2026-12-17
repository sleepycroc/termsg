import type { Adapter } from "../core/adapter.ts";
import type { AdapterMap } from "../core/effects.ts";
import type { AdapterEvent, ServiceId } from "../core/types.ts";

/** The session's adapters; a service connected or disconnected in the TUI joins or leaves them. */
export interface LiveAdapters {
  /** The current adapters; effects read it when they run. */
  readonly current: AdapterMap;
  /** Subscribes the adapters it started with. */
  listen(): void;
  /** Adds and subscribes `adapter`, closing the one it replaces. */
  attach(service: ServiceId, adapter: Adapter): void;
  /** Unsubscribes, removes and closes the adapter of `service`, if there is one. */
  detach(service: ServiceId): Promise<void>;
  close(): Promise<void>;
}

export interface AdapterEvents {
  event(service: ServiceId, event: AdapterEvent): void;
  /** `subscribe` threw, or closing a replaced or detached adapter failed. */
  failed(service: ServiceId, error: unknown): void;
}

export function liveAdapters(initial: AdapterMap, events: AdapterEvents): LiveAdapters {
  const adapters = new Map<ServiceId, Adapter>(initial);
  const unsubscribers = new Map<ServiceId, () => void>();

  const unsubscribe = (service: ServiceId) => {
    unsubscribers.get(service)?.();
    unsubscribers.delete(service);
  };

  const close = (service: ServiceId, adapter: Adapter) =>
    adapter.close().catch((error: unknown) => events.failed(service, error));

  const listen = (service: ServiceId, adapter: Adapter) => {
    try {
      unsubscribers.set(
        service,
        adapter.subscribe((event) => events.event(service, event)),
      );
    } catch (error) {
      events.failed(service, error);
    }
  };

  return {
    current: adapters,
    listen() {
      for (const [service, adapter] of initial) listen(service, adapter);
    },
    attach(service, adapter) {
      const replaced = adapters.get(service);
      unsubscribe(service);
      adapters.set(service, adapter);
      listen(service, adapter);
      if (replaced !== undefined && replaced !== adapter) void close(service, replaced);
    },
    async detach(service) {
      const adapter = adapters.get(service);
      unsubscribe(service);
      adapters.delete(service);
      if (adapter !== undefined) await close(service, adapter);
    },
    async close() {
      for (const service of [...unsubscribers.keys()]) unsubscribe(service);
      await Promise.all([...adapters.values()].map((adapter) => adapter.close()));
    },
  };
}
