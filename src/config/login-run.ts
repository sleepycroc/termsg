import { openInBrowser } from "../auth/open-url.ts";
import type {
  ChooseOption,
  ChoosePrompt,
  LoginContext,
  LoginMethod,
  OAuthConfig,
  OAuthProvider,
  ServiceDefinition,
} from "../core/adapter.ts";
import { parseNumber } from "../core/matching.ts";
import { textsOf, type AccountsEnv } from "./accounts-env.ts";
import { askField, mergeInto, untilAborted, type AskSetup, type Typed } from "./ask.ts";
import { PROVIDERS } from "./oauth.ts";

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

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

/**
 * The ids an answer picks: an empty answer picks option 1; a number or a label picks one; with
 * `multiple`, comma-separated numbers or labels, or `all`, pick several. `undefined` when any part
 * names no option.
 */
export function pickedIds(
  answer: string,
  options: readonly ChooseOption[],
  multiple: boolean,
  all: string,
): readonly string[] | undefined {
  const typed = answer.trim();
  if (typed === "") return options.slice(0, 1).map((option) => option.id);
  if (multiple && typed === all) return options.map((option) => option.id);
  const parts = multiple ? typed.split(",").map((part) => part.trim()) : [typed];
  const picked = parts.map((part) => {
    const number = parseNumber(part);
    return number === undefined
      ? options.find((option) => option.label === part)
      : options[number - 1];
  });
  if (picked.some((option) => option === undefined)) return undefined;
  return [...new Set(picked.flatMap((option) => (option === undefined ? [] : [option.id])))];
}

/** Shows the options numbered and asks until the answer picks one (or, with `multiple`, some). */
async function choose(prompt: ChoosePrompt, env: AccountsEnv): Promise<readonly string[]> {
  if (prompt.options.length === 0) throw new Error(`"${prompt.label}" offers no options`);
  const texts = textsOf(env);
  const multiple = prompt.multiple === true;
  const labels = prompt.options.map((option) => option.label);
  const choices = multiple ? [...labels, texts.allChoice] : labels;
  env.out([prompt.label, ...labels.map((label, index) => `${index + 1}. ${label}`)].join("\n"));
  const question = texts.question({ key: "choice", label: prompt.label, secret: false, help: "" });
  for (;;) {
    const answer = await env.prompter.ask(question, { secret: false, choices });
    const ids = pickedIds(answer, prompt.options, multiple, texts.allChoice);
    if (ids !== undefined) return ids;
    env.err(texts.chooseOneOf(choices));
  }
}

/** The `LoginContext` of `method`: its steps go through `env`, and every one ends with the signal. */
function loginContext(
  def: ServiceDefinition,
  answers: Record<string, string>,
  oauth: OAuthConfig,
  setup: AskSetup,
  env: AccountsEnv,
): LoginContext {
  const texts = textsOf(env);
  const { signal } = setup;
  const open = (url: string) => env.openUrl?.(url) ?? openInBrowser(url);
  return {
    credentials: { ...answers },
    stateDir: setup.stateDir,
    log: setup.log,
    network: setup.network,
    signal,
    oauth,
    browserPath: setup.browserPath,
    userAgent: setup.userAgent,
    ...(setup.previous === undefined ? {} : { previous: setup.previous }),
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
    ask: (prompt) => {
      const field = { key: "code", label: prompt.label, help: prompt.help ?? "" };
      return untilAborted(askField({ ...field, secret: prompt.secret === true }, env), signal);
    },
    choose: (prompt) => untilAborted(choose(prompt, env), signal),
    show(step) {
      if (!signal.aborted) env.show?.(step);
    },
  };
}

/** Runs `method` and merges what it filled into `answers`; the shown step ends with it. */
export async function runLogin(
  def: ServiceDefinition,
  method: LoginMethod,
  answers: Record<string, string>,
  setup: AskSetup,
  env: AccountsEnv,
): Promise<Pick<Typed, "oauth" | "client">> {
  const client = await askClient(method.provider(answers), setup.oauth, env);
  const oauth =
    client === undefined
      ? setup.oauth
      : {
          ...setup.oauth,
          [client.provider]: { ...setup.oauth[client.provider], ...client.client },
        };
  const ctx = loginContext(def, answers, oauth, setup, env);
  env.working?.("login");
  try {
    const filled = await untilAborted(method.run(ctx), env.signal);
    const unknown = Object.keys(filled).filter((key) => !method.fills.includes(key));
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
    env.show?.(undefined);
    env.working?.(undefined);
  }
  return { oauth, client };
}
