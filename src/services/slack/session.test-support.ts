import type { AskPrompt, ChoosePrompt, LoginContext, LoginStep } from "../../core/adapter.ts";
import { context, type SlackMock } from "./mock.test-support.ts";

export const EMAIL = "owner@example.com";
export const EMAIL_CODE = "ABC-123";
export const TWO_FACTOR_PIN = "246810";
export const D_COOKIE = "xoxd-mock%2Fsession%3D";
export const LOGIN_UA = "Mozilla/5.0 (termsg test) Chrome/159.0.0.0";
export const sessionTokenOf = (teamId: string) => `xoxc-1-2-3-${teamId.toLowerCase()}`;

export interface MockTeam {
  readonly id: string;
  readonly name: string;
  readonly sso?: boolean;
  readonly twoFactor?: boolean;
}

export const TWO_TEAMS: readonly MockTeam[] = [
  { id: "T1", name: "Acme" },
  { id: "T2", name: "Side project" },
];

export interface SignInScript {
  readonly teams?: readonly MockTeam[];
  /** `signup.checkEmail` answers `challenge_response: true`. */
  readonly captcha?: boolean;
}

const setCookie = (body: unknown, cookie: string, status = 200, location?: string) =>
  new Response(status === 200 ? JSON.stringify(body) : null, {
    status,
    headers: {
      "content-type": "application/json",
      "set-cookie": cookie,
      ...(location === undefined ? {} : { location }),
    },
  });

/**
 * The web client's sign-in on the mock, in the order the login follows: `signup.checkEmail`
 * (setting a `b` cookie the later calls must send back), `signup.confirmEmail`,
 * `signin.confirmCode`, `signin.findWorkspaces`, then `auth.loginMagicBulk` or the 2FA
 * `auth.loginMagic`, and each team's magic link `/magic/<id>`, which redirects and sets `d`.
 * `/signin` is a page for a real browser: it sets `d` and `localConfig_v2` for the first team.
 */
export function serveSignIn(mock: SlackMock, script: SignInScript = {}): void {
  const teams = script.teams ?? TWO_TEAMS;
  const magicCode = (id: string) => `magic-${id}`;
  mock.handle("signup.checkEmail", () =>
    script.captcha === true
      ? { ok: true, challenge_response: true }
      : setCookie({ ok: true }, "b=browser-1; Path=/"),
  );
  mock.handle("signup.confirmEmail", () => ({ ok: true }));
  mock.handle("signin.confirmCode", ({ code }) =>
    code === EMAIL_CODE ? { ok: true } : { ok: false, error: "invalid_code" },
  );
  mock.handle("signin.findWorkspaces", () => ({
    ok: true,
    current_teams: [
      {
        email: EMAIL,
        teams: teams.map((team) => ({
          id: team.id,
          name: team.name,
          domain: team.name.toLowerCase().replaceAll(" ", "-"),
          url: new URL(`/ws/${team.id}`, mock.root).href,
          magic_login_url: new URL(`/magic/${team.id}`, mock.root).href,
          magic_login_code: magicCode(team.id),
          sso_required: team.sso === true,
          two_factor_required: team.twoFactor === true,
        })),
      },
    ],
  }));
  mock.handle("auth.loginMagicBulk", ({ magic_tokens: code = "" }) => {
    const team = teams.find((entry) => magicCode(entry.id) === code);
    if (team === undefined) return { ok: false, error: "invalid_magic_token" };
    return { ok: true, token_results: { [code]: { ok: true, token: sessionTokenOf(team.id) } } };
  });
  mock.handle("auth.loginMagic", ({ magic_token: code, two_factor_pin: pin }) => {
    const team = teams.find((entry) => magicCode(entry.id) === code);
    if (team === undefined) return { ok: false, error: "invalid_magic_token" };
    if (pin === undefined) return { ok: false, error: "two_factor_required" };
    if (pin !== TWO_FACTOR_PIN) return { ok: false, error: "invalid_pin" };
    return setCookie({ ok: true, token: sessionTokenOf(team.id) }, `d=${D_COOKIE}; Path=/`);
  });
  for (const team of teams) {
    mock.route(`/magic/${team.id}`, () =>
      setCookie(undefined, `d=${D_COOKIE}; Path=/; HttpOnly`, 302, `/ws/${team.id}`),
    );
    mock.route(`/ws/${team.id}`, () => new Response("<html>signed in</html>"));
  }
  const first = teams[0];
  const localConfig = JSON.stringify({
    teams:
      first === undefined
        ? {}
        : { [first.id]: { token: sessionTokenOf(first.id), domain: "acme" } },
  });
  mock.route(
    "/signin",
    () =>
      new Response(
        `<html><body>signed in<script>localStorage.setItem("localConfig_v2", ${JSON.stringify(localConfig)})</script></body></html>`,
        {
          headers: { "content-type": "text/html", "set-cookie": `d=${D_COOKIE}; Path=/; HttpOnly` },
        },
      ),
  );
}

/** A `LoginContext` whose `ask` answers in order and whose `choose` picks `chosen` (else the first). */
export function scriptedLogin(answers: readonly string[], chosen?: string) {
  const queue = [...answers];
  const asked: AskPrompt[] = [];
  const choices: ChoosePrompt[] = [];
  const shown: LoginStep[] = [];
  const ctx: LoginContext = {
    ...context({}),
    signal: new AbortController().signal,
    browserPath: undefined,
    userAgent: LOGIN_UA,
    openUrl: async () => {},
    waiting: () => {},
    async ask(prompt) {
      asked.push(prompt);
      const answer = queue.shift();
      if (answer === undefined) throw new Error(`nothing scripted for ${prompt.label}`);
      return answer;
    },
    async choose(prompt) {
      choices.push(prompt);
      return [chosen ?? prompt.options[0]?.id ?? ""];
    },
    show: (step) => shown.push(step),
  };
  return { ctx, asked, choices, shown };
}
