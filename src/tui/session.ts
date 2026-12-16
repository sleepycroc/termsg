import { runEffect, type AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { promptLabel } from "../core/labels.ts";
import type { Effect, NavigatorInput, Step } from "../core/navigation.ts";
import { reduce, start } from "../core/navigator.ts";
import type { AdapterEvent } from "../core/types.ts";
import { linesOf, type LineText } from "./lines.ts";

export interface Line extends LineText {
  readonly id: number;
}

export interface Snapshot {
  /** Append-only, so `<Static>` prints each line exactly once. */
  readonly lines: readonly Line[];
  readonly prompt: string;
  readonly loading: boolean;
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
 * turns adapter events into navigator input. One adapter failing only adds an error line.
 */
export function createSession(adapters: AdapterMap): Session {
  const listeners = new Set<() => void>();
  let state = start().state;
  let pending = 0;
  let closed = false;
  let nextId = 0;
  let snapshot: Snapshot = {
    lines: [],
    prompt: promptLabel(state.view),
    loading: false,
    quit: false,
  };

  const publish = (added: readonly LineText[], quit = snapshot.quit) => {
    snapshot = {
      lines: [...snapshot.lines, ...added.map((line) => ({ ...line, id: nextId++ }))],
      prompt: promptLabel(state.view),
      loading: pending > 0,
      quit,
    };
    for (const listener of listeners) listener();
  };

  const settle = (finish: () => void) => {
    pending -= 1;
    if (closed) return;
    finish();
  };

  const run = (effect: Effect) => {
    runEffect(effect, adapters).then(
      (input) => settle(() => dispatch(input)),
      (error: unknown) => settle(() => publish([unexpected(error)])),
    );
  };

  const apply = (next: Step, echo: readonly LineText[] = []) => {
    state = next.state;
    pending += next.effects.length;
    publish([...echo, ...next.output.flatMap(linesOf)], next.quit || snapshot.quit);
    for (const effect of next.effects) run(effect);
  };

  const dispatch = (input: NavigatorInput) => apply(reduce(state, input));

  apply(start());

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
        publish([unexpected(error)]);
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
      const trimmed = line.trim();
      const echo: LineText[] =
        trimmed === "" ? [] : [{ tone: "input", text: `${snapshot.prompt} ${trimmed}` }];
      apply(reduce(state, { kind: "line", line }), echo);
    },
    async close() {
      if (closed) return;
      closed = true;
      for (const unsubscribe of unsubscribers) unsubscribe();
      await Promise.all([...adapters.values()].map((adapter) => adapter.close()));
    },
  };
}

/** An adapter broke its contract by throwing a non-`AdapterError`; print it and keep running. */
function unexpected(error: unknown): LineText {
  const message = error instanceof Error ? error.message : String(error);
  return { tone: "dim", text: `오류: ${message}` };
}
