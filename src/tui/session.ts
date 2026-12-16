import { runEffect, type AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { promptLabel } from "../core/labels.ts";
import type { Effect, NavigatorInput, Step } from "../core/navigation.ts";
import { reduce, start } from "../core/navigator.ts";
import type { AdapterEvent } from "../core/types.ts";
import { applyOutputs, initialScreen, submitted, withStatus, type Screen } from "./screen.ts";

/** What the pending effects are doing; a send outranks a load. */
export type Busy = "sending" | "loading" | "idle";

export interface Snapshot {
  readonly screen: Screen;
  readonly prompt: string;
  readonly busy: Busy;
  readonly quit: boolean;
}

export interface Session {
  snapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  submit(line: string): void;
  /** Unsubscribes from and closes every adapter; later effect results are dropped. */
  close(): Promise<void>;
}

/**
 * Drives the navigator against an adapter set: runs each effect, feeds its result back and
 * turns adapter events into navigator input. One adapter failing only sets the status line.
 */
export function createSession(adapters: AdapterMap): Session {
  const listeners = new Set<() => void>();
  let state = start().state;
  const pending = { sends: 0, loads: 0 };
  let closed = false;
  let snapshot: Snapshot = {
    screen: initialScreen,
    prompt: promptLabel(state.view),
    busy: "idle",
    quit: false,
  };

  const busy = (): Busy => {
    if (pending.sends > 0) return "sending";
    return pending.loads > 0 ? "loading" : "idle";
  };

  const publish = (screen: Screen, quit = snapshot.quit) => {
    snapshot = { screen, prompt: promptLabel(state.view), busy: busy(), quit };
    for (const listener of listeners) listener();
  };

  const track = (effect: Effect, delta: number) => {
    if (effect.kind === "send") pending.sends += delta;
    else pending.loads += delta;
  };

  const run = (effect: Effect) => {
    const settle = (finish: () => void) => {
      track(effect, -1);
      if (!closed) finish();
    };
    runEffect(effect, adapters).then(
      (input) => settle(() => dispatch(input)),
      (error: unknown) => settle(() => publish(withStatus(snapshot.screen, unexpected(error)))),
    );
  };

  const apply = (next: Step, screen: Screen) => {
    state = next.state;
    for (const effect of next.effects) track(effect, 1);
    publish(applyOutputs(screen, next.output), next.quit || snapshot.quit);
    for (const effect of next.effects) run(effect);
  };

  const dispatch = (input: NavigatorInput) => apply(reduce(state, input), snapshot.screen);

  apply(start(), snapshot.screen);

  const unsubscribers = [...adapters].flatMap(([service, adapter]) => {
    const listen = (event: AdapterEvent) => {
      if (!closed) dispatch({ kind: "incoming", service, event });
    };
    try {
      return [adapter.subscribe(listen)];
    } catch (error) {
      if (error instanceof AdapterError) {
        dispatch({ kind: "incoming", service, event: { type: "error", error } });
      } else {
        publish(withStatus(snapshot.screen, unexpected(error)));
      }
      return [];
    }
  });

  return {
    snapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    submit(line) {
      if (closed) return;
      apply(reduce(state, { kind: "line", line }), submitted(snapshot.screen));
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const unsubscribe of unsubscribers) unsubscribe();
      await Promise.all([...adapters.values()].map((adapter) => adapter.close()));
    },
  };
}

/** An adapter broke its contract by throwing a non-`AdapterError`; show it and keep running. */
function unexpected(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return `오류: ${message}`;
}
