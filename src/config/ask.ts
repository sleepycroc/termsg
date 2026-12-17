import { openInBrowser } from "../auth/open-url.ts";
import type {
  BrowserLogin,
  CredentialField,
  Credentials,
  LoginContext,
  OAuthClient,
  OAuthConfig,
  OAuthProvider,
  ServiceDefinition,
} from "../core/adapter.ts";
import { textsOf, type AccountsEnv } from "./accounts-env.ts";
import { PROVIDERS } from "./oauth.ts";

/** What a connect has in hand once every field is answered. */
export interface Typed {
  readonly credentials: Record<string, string>;
  /** The OAuth apps the login and the verify see, including one typed in this connect. */
  readonly oauth: OAuthConfig;
  /** A Client ID (and secret) typed in this connect, saved only with the connect. */
  readonly client: { readonly provider: OAuthProvider; readonly client: OAuthClient } | undefined;
}

/** Where the asked fields and a browser login run. */
export interface AskSetup {
  readonly oauth: OAuthConfig;
  readonly browserPath: unknown;
  readonly stateDir: string;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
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

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

/** `true` for the browser, which an empty answer also picks. */
async function askBrowser(env: AccountsEnv): Promise<boolean> {
  const texts = textsOf(env);
  const [browser, manual] = texts.loginChoices;
  if (texts.loginNotice !== undefined) env.out(texts.loginNotice);
  for (;;) {
    const answer = await env.prompter.ask(texts.loginQuestion, {
      secret: false,
      choices: texts.loginChoices,
    });
    const picked = answer.trim();
    if (picked === "" || picked === browser) return true;
    if (picked === manual) return false;
    env.err(texts.chooseOneOf(texts.loginChoices));
  }
}

/** Asks the provider's Client ID (and secret, if it takes one) when the config has none. */
async function askClient(
  provider: OAuthProvider | undefined,
  oauth: OAuthConfig,
  env: AccountsEnv,
): Promise<Typed["client"]> {
  if (provider === undefined || oauth[provider]?.clientId !== undefined) return undefined;
  const texts = textsOf(env);
  const { name, needsSecret, doc } = PROVIDERS[provider];
  const label = texts.clientIdLabel(name);
  const clientId = await askField(
    { key: "clientId", label, secret: false, help: texts.clientIdHelp(name, doc) },
    env,
  );
  if (!needsSecret || oauth[provider]?.clientSecret !== undefined) {
    return { provider, client: { clientId } };
  }
  const clientSecret = await askField(
    {
      key: "clientSecret",
      label: texts.clientSecretLabel(name),
      secret: false,
      help: "",
      optional: true,
    },
    env,
  );
  return { provider, client: clientSecret === "" ? { clientId } : { clientId, clientSecret } };
}

async function runLogin(
  def: ServiceDefinition,
  login: BrowserLogin,
  answers: Record<string, string>,
  setup: AskSetup,
  env: AccountsEnv,
): Promise<Pick<Typed, "oauth" | "client">> {
  const texts = textsOf(env);
  const provider = login.provider(answers);
  const client = await askClient(provider, setup.oauth, env);
  const oauth =
    client === undefined
      ? setup.oauth
      : {
          ...setup.oauth,
          [client.provider]: { ...setup.oauth[client.provider], ...client.client },
        };
  const open = (url: string) => env.openUrl?.(url) ?? openInBrowser(url);
  const ctx: LoginContext = {
    credentials: { ...answers },
    stateDir: setup.stateDir,
    log: setup.log,
    signal: setup.signal,
    oauth,
    browserPath: setup.browserPath,
    saveCredentials: mergeInto(def, answers),
    openUrl: (url) =>
      open(url).catch((error: unknown) => env.err(texts.browserNotOpened(messageOf(error)))),
    waiting(url) {
      env.out(
        url === undefined
          ? texts.loginWaiting
          : `${texts.loginWaiting} ${texts.loginUrlHint}\n${url}`,
      );
    },
  };
  env.working?.("login");
  try {
    const filled = await untilAborted(login.run(ctx), env.signal);
    const unknown = Object.keys(filled).filter((key) => !login.fills.includes(key));
    if (unknown.length > 0) {
      throw new Error(
        `the ${def.id} login returned fields it does not fill: ${unknown.join(", ")}`,
      );
    }
    for (const field of def.credentials) {
      const value = filled[field.key];
      if (field.secret && value !== undefined && value !== "") env.secret?.(value);
    }
    Object.assign(answers, filled);
  } finally {
    env.working?.(undefined);
  }
  return { oauth, client };
}

/**
 * Asks the fields in order. Right before the first visible field a browser login fills or skips,
 * a service whose login is available asks for the login method; a browser login then fills its
 * fields, and the fields it fills or skips are not asked. Hidden fields are never asked.
 */
export async function askCredentials(
  def: ServiceDefinition,
  env: AccountsEnv,
  setup: AskSetup,
): Promise<Typed> {
  const credentials: Record<string, string> = {};
  const { login } = def;
  const covered = new Set([...(login?.fills ?? []), ...(login?.skips ?? [])]);
  let offered = false;
  let browser: Pick<Typed, "oauth" | "client"> | undefined;
  for (const field of def.credentials) {
    if (field.hidden === true) continue;
    if (login !== undefined && covered.has(field.key)) {
      if (!offered) {
        offered = true;
        if (login.available(credentials) && (await askBrowser(env))) {
          browser = await runLogin(def, login, credentials, setup, env);
        }
      }
      if (browser !== undefined) continue;
    }
    const answer = await askField(field, env);
    if (answer !== "") credentials[field.key] = answer;
  }
  return { credentials, oauth: browser?.oauth ?? setup.oauth, client: browser?.client };
}

/** A `saveCredentials` that merges the fields `def` declares into `credentials`, which connect saves. */
export function mergeInto(def: ServiceDefinition, credentials: Record<string, string>) {
  const keys = new Set(def.credentials.map((field) => field.key));
  return async (update: Credentials): Promise<void> => {
    for (const [key, value] of Object.entries(update)) if (keys.has(key)) credentials[key] = value;
  };
}
