import type { LoadedServices } from "../config/load.ts";
import { runEffect, type AdapterMap } from "../core/effects.ts";
import { AdapterError } from "../core/errors.ts";
import { isPageCount } from "../core/input.ts";
import { promptLabel } from "../core/labels.ts";
import {
  DEFAULT_PAGE_SIZE,
  type Effect,
  type NavigatorInput,
  type Output,
  type Step,
  type View,
} from "../core/navigation.ts";
import { reduce, start } from "../core/navigator.ts";
import { applyMarks } from "../core/read-marks.ts";
import { goHome } from "../core/transitions.ts";
import type { ServiceId } from "../core/types.ts";
import { BAD_PAGE_SIZE, DEMO_ACCOUNT, NO_SERVICES } from "./account-texts.ts";
import { createAccounts, type AccountsSetup, type FlowView } from "./accounts-flow.ts";
import { createKnownChats } from "./known-chats.ts";
import { liveAdapters } from "./live-adapters.ts";
import type { ChatsView, ServiceStatus } from "./suggest.ts";
import {
  appendEntry,
  forgetUnread,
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

/** What the session is waiting for; a running flow outranks a send, and a send a load. */
export type Busy = "verifying" | "disconnecting" | "sending" | "loading" | "idle";

export interface Snapshot {
  readonly entries: readonly TranscriptEntry[];
  readonly view: View;
  readonly prompt: string;
  readonly busy: Busy;
  readonly unread: number;
  readonly quit: boolean;
  /** Every service `/연결` lists, with its status. */
  readonly services: readonly ServiceStatus[];
  /** The services with an adapter, in the order they joined; the footer lists them. */
  readonly connected: readonly ServiceId[];
  /** The running `/연결` or `/연결해제` flow, or `/연결` pick mode. */
  readonly flow: FlowView | undefined;
}

export interface Session {
  snapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  submit(line: string): void;
  /** The latest chat list seen of a service, with the unread counts read here subtracted. */
  knownChats(service: ServiceId): ChatsView;
  /** Loads a service's list in the background, once, without transcript output. */
  requestChats(service: ServiceId): void;
  /** Esc with no list open: leaves pick mode or cancels the flow; `false` when none runs. */
  cancel(): boolean;
  /** Unsubscribes from and closes every adapter; later effect results are dropped. */
  close(): Promise<void>;
}

export type SessionServices = AccountsSetup;

export interface SessionOptions {
  /** The config's `chatPageSize` as written; absent means the default. */
  readonly chatPageSize?: unknown;
}

/** Demo adapters, every one connected to the demo account; connecting is refused. */
export function demoServices(adapters: AdapterMap): SessionServices {
  const accounts = new Map([...adapters.keys()].map((service) => [service, DEMO_ACCOUNT]));
  const loaded: LoadedServices = { adapters, accounts, failures: new Map() };
  return { loaded, config: undefined };
}

const belongsTo = (view: View, service: ServiceId): boolean =>
  view.kind === "results"
    ? view.scope === service
    : view.kind !== "home" && view.service === service;

/**
 * Drives the navigator against the live adapters: runs each effect, feeds its result back and
 * turns adapter events into navigator input, while `/연결` flows add and remove adapters. Every
 * submitted line and every step's output is appended to the transcript; one adapter failing
 * only appends its error.
 */
export function createSession(services: SessionServices, options: SessionOptions = {}): Session {
  const { chatPageSize } = options;
  const badPageSize = chatPageSize !== undefined && !isPageCount(chatPageSize);
  const pageSize = isPageCount(chatPageSize) ? chatPageSize : DEFAULT_PAGE_SIZE;
  const listeners = new Set<() => void>();
  let state = start({ pageSize }).state;
  let unread: Unread = new Map();
  const pending = { sends: 0, loads: 0 };
  /** Sends not yet settled; the service may report one back as an incoming message first. */
  const sending = new Set<Extract<Effect, { kind: "send" }>>();
  let closed = false;
  let entries: readonly TranscriptEntry[] = [introEntry];

  const adapters = liveAdapters(services.loaded.adapters, {
    event: (service, event) => {
      if (!closed) dispatch({ kind: "incoming", service, event });
    },
    failed: (service, error) => {
      if (closed) return;
      if (error instanceof AdapterError) {
        dispatch({ kind: "incoming", service, event: { type: "error", error } });
      } else {
        publish(unexpected(error));
      }
    },
  });

  const accounts = createAccounts(services, {
    print: (lines) => publish({ kind: "output", lines }),
    user: (text) => publish(text.trim() === "" ? undefined : { kind: "user", text }),
    changed: () => publish(undefined),
    attach: (service, adapter) => adapters.attach(service, adapter),
    detach: (service) => adapters.detach(service),
    connected: (service) => {
      known.forget(service);
      if (state.view.kind === "home") apply(goHome(state));
    },
    disconnected: (service) => {
      known.forget(service);
      unread = forgetUnread(unread, service);
      if (belongsTo(state.view, service)) apply(goHome(state));
      else publish(undefined);
    },
  });

  const busy = (flow: FlowView | undefined): Busy => {
    if (flow?.working !== undefined) return flow.working;
    if (pending.sends > 0) return "sending";
    return pending.loads > 0 ? "loading" : "idle";
  };

  const makeSnapshot = (quit: boolean): Snapshot => {
    const flow = accounts.view();
    return {
      entries,
      view: state.view,
      prompt: flow?.prompt ?? promptLabel(state.view),
      busy: busy(flow),
      unread: unreadTotal(unread),
      quit,
      services: accounts.statuses(),
      connected: [...adapters.current.keys()],
      flow,
    };
  };

  let snapshot = makeSnapshot(false);

  const publish = (body: EntryBody | undefined, quit = snapshot.quit) => {
    if (body !== undefined) entries = appendEntry(entries, body);
    snapshot = makeSnapshot(quit);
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
    runEffect(effect, adapters.current).then(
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
    if (next.account !== undefined) accounts.open(next.account);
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
    () => [...adapters.current.keys()],
    (service) => runEffect({ kind: "loadChats", service }, adapters.current),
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

  if (services.config !== undefined && services.loaded.adapters.size === 0) {
    publish({ kind: "output", lines: [{ tone: "dim", text: NO_SERVICES }] });
  }
  if (badPageSize) publish({ kind: "output", lines: [{ tone: "dim", text: BAD_PAGE_SIZE }] });
  apply(start({ pageSize }));
  adapters.listen();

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
      if (closed || accounts.submit(line)) return;
      if (line.trim() !== "") entries = appendEntry(entries, { kind: "user", text: line });
      dispatch({ kind: "line", line });
    },
    knownChats(service) {
      const view = known.view(service);
      return view.state === "ready"
        ? { state: "ready", chats: applyMarks(state.read, view.chats).chats }
        : view;
    },
    requestChats: (service) => known.request(service),
    cancel: () => !closed && accounts.cancel(),
    async close() {
      if (closed) return;
      closed = true;
      await adapters.close();
    },
  };
}

/** An adapter broke its contract by throwing a non-`AdapterError`; show it and keep running. */
function unexpected(error: unknown): EntryBody {
  const message = error instanceof Error ? error.message : String(error);
  return { kind: "output", lines: [{ tone: "error", text: `오류: ${message}` }] };
}
