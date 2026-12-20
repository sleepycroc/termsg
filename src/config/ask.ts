import type {
  CredentialField,
  Credentials,
  LoginMethod,
  NetworkSetup,
  OAuthClient,
  OAuthConfig,
  OAuthProvider,
  ServiceDefinition,
} from "../core/adapter.ts";
import { parseNumber } from "../core/matching.ts";
import { textsOf, type AccountsEnv } from "./accounts-env.ts";
import { runLogin } from "./login-run.ts";

/** What a connect has in hand once every field is answered. */
export interface Typed {
  readonly credentials: Record<string, string>;
  /** The OAuth apps the login and the verify see, including one typed in this connect. */
  readonly oauth: OAuthConfig;
  /** A Client ID (and secret) typed in this connect, saved only with the connect. */
  readonly client: { readonly provider: OAuthProvider; readonly client: OAuthClient } | undefined;
  /** The chosen method's notice was confirmed, so the definition's notice is not asked again. */
  readonly noticeConfirmed: boolean;
}

/** Where the asked fields and a login run. */
export interface AskSetup {
  readonly oauth: OAuthConfig;
  readonly browserPath: unknown;
  readonly userAgent: string;
  /** The stored credentials of a service already connected. */
  readonly previous: Credentials | undefined;
  readonly stateDir: string;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  readonly network: NetworkSetup;
}

/** `promise`, or a rejection with the abort reason as soon as `signal` aborts. */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function askField(field: CredentialField, env: AccountsEnv): Promise<string> {
  const texts = textsOf(env);
  const notice = texts.fieldNotice(field);
  if (notice !== undefined) env.out(notice);
  const choices = field.choices === undefined ? {} : { choices: field.choices };
  for (;;) {
    const typed = await env.prompter.ask(texts.question(field), {
      secret: field.secret,
      ...choices,
    });
    const answer = field.secret ? typed : typed.trim();
    if (answer === "") {
      if (field.optional === true) return "";
      env.err(texts.required(field));
    } else if (field.choices !== undefined && !field.choices.includes(answer)) {
      env.err(texts.chooseOneOf(field.choices));
    } else {
      return answer;
    }
  }
}

/** Asks the confirmation of a notice already shown; `true` only for a confirm word. */
export async function confirmed(env: AccountsEnv): Promise<boolean> {
  const texts = textsOf(env);
  const choices = texts.confirmChoices === undefined ? {} : { choices: texts.confirmChoices };
  const answer = await env.prompter.ask(texts.confirmQuestion, { secret: false, ...choices });
  return texts.confirmWords.includes(answer.trim());
}

/** The index among `choices` (the methods, then manual) an answer picks; -1 for none. */
function methodIndex(answer: string, methods: readonly LoginMethod[], choices: readonly string[]) {
  if (answer === "") return 0;
  const number = parseNumber(answer);
  if (number !== undefined) return number - 1;
  // The ASCII id lets the command line answer `browser` without typing the Korean label.
  const byId = methods.findIndex((method) => method.id === answer);
  return byId >= 0 ? byId : choices.indexOf(answer);
}

/** The method picked by label, id or number (an empty answer picks the first); `undefined` is manual. */
async function askMethod(
  methods: readonly LoginMethod[],
  env: AccountsEnv,
): Promise<LoginMethod | undefined> {
  const texts = textsOf(env);
  const choices = [...methods.map((method) => method.label), texts.manualChoice];
  const notice = texts.loginNotice(choices);
  if (notice !== undefined) env.out(notice);
  for (;;) {
    const answer = await env.prompter.ask(texts.loginQuestion, { secret: false, choices });
    const index = methodIndex(answer.trim(), methods, choices);
    if (index >= 0 && index < choices.length) return methods[index];
    env.err(texts.chooseOneOf(choices));
  }
}

interface Chosen {
  readonly method: LoginMethod;
  readonly noticed: boolean;
}

/** Asks the method until one is picked whose notice (if any) is confirmed, or manual entry. */
async function pickMethod(
  methods: readonly LoginMethod[],
  env: AccountsEnv,
): Promise<Chosen | undefined> {
  for (;;) {
    const method = await askMethod(methods, env);
    if (method === undefined) return undefined;
    const notice = method.notice?.();
    if (notice === undefined) return { method, noticed: false };
    env.out(notice);
    if (await confirmed(env)) return { method, noticed: true };
  }
}

/**
 * Asks the visible fields in order. The login method question comes right before the first
 * visible field any method fills or skips (else the first visible field, else after the last),
 * offering the methods available for the answers so far. The chosen method's fills and skips are
 * not asked; manual entry asks every visible field.
 */
export async function askCredentials(
  def: ServiceDefinition,
  env: AccountsEnv,
  setup: AskSetup,
): Promise<Typed> {
  const credentials: Record<string, string> = {};
  const methods = def.logins ?? [];
  const covered = new Set(methods.flatMap((method) => [...method.fills, ...method.skips]));
  const visible = def.credentials.filter((field) => field.hidden !== true);
  const offerBefore = visible.find((field) => covered.has(field.key)) ?? visible[0];
  let chosen: Chosen | undefined;
  let login: Pick<Typed, "oauth" | "client"> | undefined;
  const offer = async () => {
    const available = methods.filter((method) => method.available(credentials));
    if (available.length === 0) return;
    chosen = await pickMethod(available, env);
    if (chosen !== undefined) login = await runLogin(def, chosen.method, credentials, setup, env);
  };
  for (const field of visible) {
    if (field === offerBefore) await offer();
    const done = chosen === undefined ? [] : [...chosen.method.fills, ...chosen.method.skips];
    if (done.includes(field.key)) continue;
    const answer = await askField(field, env);
    if (answer !== "") credentials[field.key] = answer;
  }
  if (offerBefore === undefined) await offer();
  return {
    credentials,
    oauth: login?.oauth ?? setup.oauth,
    client: login?.client,
    noticeConfirmed: chosen?.noticed === true,
  };
}

/** A `saveCredentials` that merges the fields `def` declares into `credentials`, which connect saves. */
export function mergeInto(def: ServiceDefinition, credentials: Record<string, string>) {
  const keys = new Set(def.credentials.map((field) => field.key));
  return async (update: Credentials): Promise<void> => {
    for (const [key, value] of Object.entries(update)) if (keys.has(key)) credentials[key] = value;
  };
}
