import { runEffect, type AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { promptLabel } from "../core/labels.ts";
import type { Effect, NavigatorInput, Output, Step, View } from "../core/navigation.ts";
import { reduce, start } from "../core/navigator.ts";
import { applyMarks } from "../core/read-marks.ts";
import type { AdapterEvent, ServiceId } from "../core/types.ts";
import { createKnownChats } from "./known-chats.ts";
import type { ChatsView } from "./suggest.ts";
import {
  appendEntry,
  introEntry,
  stepBody,
  trackUnread,
  unreadTotal,
  type EntryBody,
  type TranscriptEntry,
  type Unread,
} from "./transcript.ts";
import { LINE_BREAK } from "./wrap.ts";

/** Services report line breaks their own way; an echo matches whatever its breaks are. */
const sameText = (a: string, b: string): boolean =>
  a.replace(LINE_BREAK, "\n") === b.replace(LINE_BREAK, "\n");

/** What the pending effects are doing; a send outranks a load. */
export type Busy = "sending" | "loading" | "idle";

export interface Snapshot {
  readonly entries: readonly TranscriptEntry[];
  readonly view: View;
  readonly prompt: string;
  readonly busy: Busy;
  readonly unread: number;
  readonly quit: boolean;
}

export interface Session {
  snapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  submit(line: string): void;
  /** The latest chat list seen of a service, with the unread counts read here subtracted. */
  knownChats(service: ServiceId): ChatsView;
  /** Loads a service's list in the background, once, without transcript output. */
  requestChats(service: ServiceId): void;
  /** Unsubscribes from and closes every adapter; later effect results are dropped. */
  close(): Promise<void>;
}

/**
 * Drives the navigator against an adapter set: runs each effect, feeds its result back and
 * turns adapter events into navigator input. Every submitted line and every step's output is
 * appended to the transcript; one adapter failing only appends its error.
 */
export function createSession(adapters: AdapterMap): Session {
  const listeners = new Set<() => void>();
  let state = start().state;
  let unread: Unread = new Map();
  const pending = { sends: 0, loads: 0 };
  /** Sends not yet settled; the service may report one back as an incoming message first. */
  const sending = new Set<Extract<Effect, { kind: "send" }>>();
  let closed = false;
  let snapshot: Snapshot = {
    entries: [introEntry],
    view: state.view,
    prompt: promptLabel(state.view),
    busy: "idle",
    unread: 0,
    quit: false,
  };

  const busy = (): Busy => {
    if (pending.sends > 0) return "sending";
    return pending.loads > 0 ? "loading" : "idle";
  };

  const publish = (body: EntryBody | undefined, quit = snapshot.quit) => {
    snapshot = {
      entries: body === undefined ? snapshot.entries : appendEntry(snapshot.entries, body),
      view: state.view,
      prompt: promptLabel(state.view),
      busy: busy(),
      unread: unreadTotal(unread),
      quit,
    };
    for (const listener of listeners) listener();
  };

  const track = (effect: Effect, delta: number) => {
    if (effect.kind === "send") pending.sends += delta;
    else pending.loads += delta;
  };

  const run = (effect: Effect) => {
    if (effect.kind === "send") sending.add(effect);
    const settle = (finish: () => void) => {
      track(effect, -1);
      if (effect.kind === "send") sending.delete(effect);
      if (!closed) finish();
    };
    runEffect(effect, adapters).then(
      (input) => settle(() => dispatch(input)),
      (error: unknown) => settle(() => publish(unexpected(error))),
    );
  };

  const apply = (next: Step, shown: readonly Output[] = next.output) => {
    state = next.state;
    unread = next.output.reduce(trackUnread, unread);
    for (const effect of next.effects) track(effect, 1);
    publish(stepBody(shown), next.quit || snapshot.quit);
    for (const effect of next.effects) run(effect);
  };

  /** Claims the pending send an incoming message of the owner echoes, if any. */
  const echoOf = (input: NavigatorInput): boolean => {
    if (input.kind !== "incoming" || input.event.type !== "message") return false;
    const { message } = input.event;
    const echoed = [...sending].find(
      (send) =>
        message.fromMe &&
        send.service === message.service &&
        send.chatId === message.chatId &&
        sameText(send.text, message.text),
    );
    if (echoed === undefined) return false;
    sending.delete(echoed);
    return true;
  };

  const known = createKnownChats(
    [...adapters.keys()],
    (service) => runEffect({ kind: "loadChats", service }, adapters),
    () => {
      if (!closed) publish(undefined);
    },
  );

  const dispatch = (input: NavigatorInput) => {
    known.observe(input);
    const next = reduce(state, input);
    // The user block of the submitted line already shows what was sent, so its echo is dropped.
    const echo = input.kind === "sent" || echoOf(input);
    apply(next, echo ? next.output.filter((output) => output.kind !== "message") : undefined);
  };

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
        publish(unexpected(error));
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
    /** One submit is one input, possibly with line breaks: one user block, one navigator step. */
    submit(line) {
      if (closed) return;
      if (line.trim() !== "")
        snapshot = {
          ...snapshot,
          entries: appendEntry(snapshot.entries, { kind: "user", text: line }),
        };
      dispatch({ kind: "line", line });
    },
    knownChats(service) {
      const view = known.view(service);
      return view.state === "ready"
        ? { state: "ready", chats: applyMarks(state.read, view.chats).chats }
        : view;
    },
    requestChats: (service) => known.request(service),
    async close() {
      if (closed) return;
      closed = true;
      for (const unsubscribe of unsubscribers) unsubscribe();
      await Promise.all([...adapters.values()].map((adapter) => adapter.close()));
    },
  };
}

/** An adapter broke its contract by throwing a non-`AdapterError`; show it and keep running. */
function unexpected(error: unknown): EntryBody {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "output", lines: [{ tone: "error", text: `오류: ${message}` }] };
}
