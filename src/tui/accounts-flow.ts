import type { AccountsEnv } from "../config/accounts-env.ts";
import { connect, disconnect, findService } from "../config/accounts.ts";
import { loadService, type LoadedServices, type LoadEnv } from "../config/load.ts";
import { InputClosedError } from "../config/prompt.ts";
import { stepSummary } from "../config/steps.ts";
import type { Adapter, LoginStep, ServiceDefinition } from "../core/adapter.ts";
import { isCancel, type AccountCommand } from "../core/input.ts";
import { parseNumber, pickByNumber } from "../core/matching.ts";
import type { ServiceId } from "../core/types.ts";
import {
  CONNECT_CANCELLED,
  DEMO_REFUSAL,
  DISCONNECT_CANCELLED,
  MASK,
  PICK_PROMPT,
  statusLines,
  TUI_TEXTS,
  YES_NO,
} from "./account-texts.ts";
import type { LineText, Tone } from "./lines.ts";
import { tuiPrompter, type TuiPrompter } from "./prompter.ts";
import { stepView, type StepView } from "./step-view.ts";
import type { ServiceStatus } from "./suggest.ts";

/** What a running flow waits for when no question is waiting. */
export type FlowWork = "login" | "verifying" | "disconnecting";

/** How the editor looks while `/연결` or `/연결해제` runs, or `/연결` waits for a pick. */
export interface FlowView {
  readonly prompt: string;
  readonly secret: boolean;
  readonly choices: readonly string[] | undefined;
  /** Set while the flow waits on something other than the owner; input is locked but for cancel. */
  readonly working: FlowWork | undefined;
  /** What the login shows above the editor, replaced on every `show`, never wrapped. */
  readonly step?: StepView;
}

export interface AccountsHost {
  print(lines: readonly LineText[]): void;
  user(text: string): void;
  changed(): void;
  attach(service: ServiceId, adapter: Adapter): void;
  detach(service: ServiceId): Promise<void>;
  connected(service: ServiceId): void;
  disconnected(service: ServiceId): void;
  /** The columns a live-region line may take, from the layout. */
  width(): number;
}

export interface AccountsSetup {
  readonly loaded: LoadedServices;
  /** What connecting and disconnecting use; `undefined` in demo mode, which refuses both. */
  readonly config: LoadEnv | undefined;
}

export interface Accounts {
  statuses(): readonly ServiceStatus[];
  view(): FlowView | undefined;
  open(command: AccountCommand): void;
  /** Takes a submitted line while a flow runs; `false` leaves it to the navigator. */
  submit(text: string): boolean;
  /** Esc: leaves pick mode or cancels the flow; `false` when none runs. */
  cancel(): boolean;
}

interface AskFlow {
  readonly kind: "ask";
  readonly title: string;
  /** A connect switches to `login` while a browser login runs. */
  work: FlowWork;
  readonly prompter: TuiPrompter;
  /** Every secret typed in this flow; each is masked in whatever the flow prints. */
  readonly secrets: string[];
  /** What the running login shows; its summary goes to the transcript once the login ends. */
  step: LoginStep | undefined;
}

type Flow = { readonly kind: "pick" } | AskFlow;

const line = (tone: Tone, text: string): LineText => ({ tone, text });
const nameOf = (service: ServiceId): string => TUI_TEXTS.name(service);
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createAccounts(setup: AccountsSetup, host: AccountsHost): Accounts {
  const { config } = setup;
  const accounts = new Map(setup.loaded.accounts);
  const failures = new Map(setup.loaded.failures);
  const ids: readonly ServiceId[] =
    config === undefined ? [...setup.loaded.adapters.keys()] : config.services.map((d) => d.id);
  let flow: Flow | undefined;

  const statuses = (): readonly ServiceStatus[] =>
    ids.map((service): ServiceStatus => {
      const failure = failures.get(service);
      const account = accounts.get(service);
      if (failure !== undefined) return { service, state: { kind: "error", errorKind: failure } };
      return account === undefined
        ? { service, state: { kind: "disconnected" } }
        : { service, state: { kind: "connected", account } };
    });

  const notice = (text: string) => host.print([line("dim", text)]);

  const mask = (current: AskFlow, text: string): string =>
    current.secrets.reduce((masked, secret) => masked.replaceAll(secret, MASK), text);
  const say = (current: AskFlow, text: string, tone: Tone = "dim") =>
    host.print([line(tone, mask(current, text))]);

  const accountsEnv = (current: AskFlow, env: LoadEnv): AccountsEnv => ({
    services: env.services,
    store: env.store,
    configDir: env.configDir,
    prompter: current.prompter,
    out: (text) => say(current, text),
    err: (text) => say(current, text, "error"),
    texts: TUI_TEXTS,
    signal: current.prompter.signal,
    secret: (value) => current.secrets.push(value),
    working(work) {
      current.work = work ?? "verifying";
      host.changed();
    },
    show(step) {
      if (step === undefined && current.step !== undefined) say(current, stepSummary(current.step));
      current.step = step;
      host.changed();
    },
  });

  const run = (
    title: string,
    work: FlowWork,
    cancelled: string,
    body: (f: AskFlow) => Promise<void>,
  ) => {
    const current: AskFlow = {
      kind: "ask",
      title,
      work,
      prompter: tuiPrompter(() => host.changed()),
      secrets: [],
      step: undefined,
    };
    flow = current;
    host.changed();
    void body(current)
      .catch((error: unknown) => {
        if (error instanceof InputClosedError || current.prompter.signal.aborted) {
          say(current, cancelled);
        } else {
          say(current, `오류: ${messageOf(error)}`, "error");
        }
      })
      .finally(() => {
        if (flow === current) flow = undefined;
        host.changed();
      });
  };

  const startConnect = (def: ServiceDefinition, env: LoadEnv) =>
    run(`${nameOf(def.id)} 연결`, "verifying", CONNECT_CANCELLED, async (current) => {
      if ((await connect(def, accountsEnv(current, env))) !== 0) return;
      const loaded = await loadService(def, env);
      if (loaded === undefined) return;
      accounts.set(def.id, loaded.account);
      if (loaded.failure === undefined) failures.delete(def.id);
      else failures.set(def.id, loaded.failure);
      host.attach(def.id, loaded.adapter);
      host.connected(def.id);
    });

  const startDisconnect = (def: ServiceDefinition, env: LoadEnv) => {
    const name = nameOf(def.id);
    run(`${name} 연결 해제`, "disconnecting", DISCONNECT_CANCELLED, async (current) => {
      say(current, `${name} 연결을 해제할까요? ${YES_NO.join("/")}`, "plain");
      const question = YES_NO.join("/");
      const answer = await current.prompter.ask(question, { secret: false, choices: YES_NO });
      if (!TUI_TEXTS.confirmWords.includes(answer.trim())) {
        say(current, `${name} 연결을 그대로 둘게요`);
        return;
      }
      await host.detach(def.id);
      await disconnect(def, accountsEnv(current, env));
      accounts.delete(def.id);
      failures.delete(def.id);
      host.disconnected(def.id);
    });
  };

  const pick = (text: string, env: LoadEnv) => {
    const typed = text.trim();
    if (typed === "") return;
    const number = parseNumber(typed);
    const id =
      number === undefined ? findService(env.services, typed)?.id : pickByNumber(ids, number);
    const def = env.services.find((candidate) => candidate.id === id);
    if (def === undefined) {
      notice(`'${typed}'와 맞는 서비스가 없어요. 번호나 이름으로 골라 주세요.`);
      return;
    }
    flow = undefined;
    startConnect(def, env);
  };

  const cancel = (): boolean => {
    if (flow === undefined) return false;
    if (flow.kind === "pick") {
      flow = undefined;
      notice(CONNECT_CANCELLED);
      return true;
    }
    // Past the confirmation a disconnect only removes local data, so it runs to the end.
    if (flow.work === "disconnecting" && flow.prompter.pending() === undefined) return true;
    flow.prompter.cancel();
    return true;
  };

  return {
    statuses,
    view() {
      if (flow === undefined) return undefined;
      if (flow.kind === "pick") {
        const choices = statuses().map((s) => nameOf(s.service));
        return { prompt: PICK_PROMPT, secret: false, choices, working: undefined };
      }
      const pending = flow.prompter.pending();
      return {
        prompt:
          pending === undefined ? `[${flow.title}] >` : `[${flow.title}: ${pending.question}] >`,
        secret: pending?.options.secret === true,
        choices: pending?.options.choices,
        working: pending === undefined ? flow.work : undefined,
        ...(flow.step === undefined ? {} : { step: stepView(flow.step, host.width()) }),
      };
    },
    open(command) {
      const { service } = command;
      if (service === undefined) {
        host.print(statusLines(statuses(), config === undefined));
        if (config !== undefined && ids.length > 0) {
          flow = { kind: "pick" };
          host.changed();
        }
        return;
      }
      if (config === undefined) return notice(DEMO_REFUSAL);
      const def = config.services.find((candidate) => candidate.id === service);
      if (def === undefined) return notice(`${nameOf(service)}: 이 기기에서는 연결할 수 없어요`);
      if (command.name === "connect") return startConnect(def, config);
      if (accounts.has(service)) return startDisconnect(def, config);
      return notice(TUI_TEXTS.notConnected(nameOf(service)));
    },
    submit(text) {
      if (flow === undefined) return false;
      if (isCancel(text)) {
        host.user(text.trim());
        cancel();
        return true;
      }
      if (flow.kind === "pick") {
        host.user(text);
        if (config !== undefined) pick(text, config);
        return true;
      }
      const pending = flow.prompter.pending();
      if (pending === undefined) return true;
      const secret = pending.options.secret && text !== "";
      if (secret) flow.secrets.push(text);
      host.user(secret ? MASK : text);
      flow.prompter.answer(text);
      return true;
    },
    cancel,
  };
}
