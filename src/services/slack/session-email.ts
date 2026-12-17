import type { Credentials, LoginContext } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { SlackOptions } from "./config.ts";
import { tokenInText, type SessionBrowser } from "./session-browser.ts";
import { loginHttp, okBody, type LoginHttp } from "./session-http.ts";
import { isRecord, stringField, type JsonObject } from "./wire.ts";

export const CAPTCHA_TEXT = "슬랙이 로봇 확인(CAPTCHA)을 요청해서 브라우저로 로그인할게요";
export const SSO_TEXT = (name: string) => `${name}은(는) SSO 로그인이라 브라우저로 로그인할게요`;

/** `auth.loginMagic` answers these when the workspace still needs its 2FA code. */
const TWO_FACTOR_CODES: ReadonlySet<string> = new Set([
  "two_factor_required",
  "missing_pin",
  "missing_pin_app",
  "missing_pin_sms",
  "missing_pin_app_sms",
  "missing_pin_sms_app",
  "missing_pin_sms_sms",
]);

export interface FoundWorkspace {
  readonly id: string;
  readonly name: string;
  readonly domain?: string;
  readonly url?: string;
  readonly magicUrl?: string;
  readonly magicCode?: string;
  readonly sso: boolean;
  readonly twoFactor: boolean;
}

const records = (value: unknown): JsonObject[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

function workspace(raw: JsonObject): FoundWorkspace | undefined {
  const id = stringField(raw, "id");
  if (id === undefined) return undefined;
  const optional = {
    domain: "domain",
    url: "url",
    magicUrl: "magic_login_url",
    magicCode: "magic_login_code",
  };
  const fields = Object.entries(optional).flatMap(([key, wire]) => {
    const text = stringField(raw, wire);
    return text === undefined ? [] : [[key, text] as const];
  });
  return {
    id,
    name: stringField(raw, "name") ?? stringField(raw, "domain") ?? id,
    ...Object.fromEntries(fields),
    sso: raw["sso_required"] === true,
    twoFactor: raw["two_factor_required"] === true,
  };
}

/** Every team of `current_teams[].teams` and `current_orgs[].org`/`.teams`, once each, in order. */
export function foundWorkspaces(body: JsonObject): readonly FoundWorkspace[] {
  const raw = [
    ...records(body["current_teams"]).flatMap((group) => records(group["teams"])),
    ...records(body["current_orgs"]).flatMap((org) => [
      ...(isRecord(org["org"]) ? [org["org"]] : []),
      ...records(org["teams"]),
    ]),
  ];
  const seen = new Set<string>();
  return raw.flatMap((entry) => {
    const found = workspace(entry);
    if (found === undefined || seen.has(found.id)) return [];
    seen.add(found.id);
    return [found];
  });
}

const label = (team: FoundWorkspace) =>
  team.domain === undefined || team.domain === team.name
    ? team.name
    : `${team.name} (${team.domain})`;

/** The token of `auth.loginMagicBulk` for `code`; `undefined` when Slack wants a browser step. */
async function bulkToken(
  http: LoginHttp,
  appBaseUrl: string,
  code: string,
): Promise<string | undefined> {
  const url = new URL("api/auth.loginMagicBulk", appBaseUrl);
  url.searchParams.set("magic_tokens", code);
  url.searchParams.set("ssb", "1");
  const body: unknown = JSON.parse(await http.get(url.href));
  const answer = okBody("auth.loginMagicBulk", isRecord(body) ? body : {});
  const results = isRecord(answer["token_results"]) ? answer["token_results"] : {};
  const result = results[code];
  if (!isRecord(result))
    throw new AdapterError("auth", "Slack auth.loginMagicBulk returned no token");
  if (stringField(result, "auth_redir") !== undefined) return undefined;
  return tokenInText(okBody("auth.loginMagicBulk", result)["token"]);
}

/** Logs in with `code` through `auth.loginMagic`, asking the 2FA code once Slack wants it. */
async function twoFactorToken(
  http: LoginHttp,
  ctx: LoginContext,
  team: FoundWorkspace,
  code: string,
) {
  const fields = { magic_token: code, two_factor_native_supported: "1", two_factor_is_backup: "0" };
  const first = await http.post("auth.loginMagic", fields);
  const error = stringField(first, "error") ?? "";
  if (first["ok"] !== true && !TWO_FACTOR_CODES.has(error)) okBody("auth.loginMagic", first);
  const plain = first["ok"] === true ? tokenInText(first["token"]) : undefined;
  if (plain !== undefined) return plain;
  const pin = await ctx.ask({
    label: "2단계 인증 코드",
    help: `${team.name}의 2단계 인증 앱이나 문자로 받은 코드를 입력해 주세요`,
    secret: true,
  });
  const second = okBody(
    "auth.loginMagic",
    await http.post("auth.loginMagic", { ...fields, two_factor_pin: pin.trim() }),
  );
  return tokenInText(second["token"]);
}

/**
 * The email code login (the web client's sign-in, as public bridges document it): the code Slack
 * emails confirms the address, then the chosen workspace's magic login gives the `xoxc-` token and
 * its magic link sets the `d` cookie. Every request shares one cookie jar and `ctx.userAgent`.
 * A CAPTCHA moves the whole login, and an SSO workspace that workspace, to `browser`.
 */
export function emailLogin(options: SlackOptions, browser: SessionBrowser) {
  return async (ctx: LoginContext): Promise<Credentials> => {
    const http = loginHttp({ api: options.baseUrl, userAgent: ctx.userAgent, signal: ctx.signal });
    const email = (
      await ctx.ask({ label: "이메일", help: "슬랙에 로그인하는 이메일 주소" })
    ).trim();
    const check = await http.post("signup.checkEmail", { email, get_info: "undefined" });
    if (check["challenge_response"] === true) {
      ctx.show({ kind: "text", text: CAPTCHA_TEXT });
      return browser(ctx);
    }
    okBody("signup.checkEmail", check);
    const confirm = { email, locale: "en-US", entry_point: "signin" };
    okBody("signup.confirmEmail", await http.post("signup.confirmEmail", confirm));
    const code = await ctx.ask({
      label: "이메일 인증 코드",
      help: `슬랙이 ${email}(으)로 보낸 인증 코드를 입력해 주세요`,
      secret: true,
    });
    okBody(
      "signin.confirmCode",
      await http.post("signin.confirmCode", { email, code: code.trim() }),
    );
    const found = foundWorkspaces(
      okBody(
        "signin.findWorkspaces",
        await http.post("signin.findWorkspaces", {}, "get_started_workspaces"),
      ),
    );
    if (found.length === 0) {
      throw new AdapterError("auth", "이 이메일로 들어갈 수 있는 슬랙 워크스페이스가 없어요");
    }
    const [picked] = await ctx.choose({
      label: "워크스페이스",
      options: found.map((team) => ({ id: team.id, label: label(team) })),
    });
    const team = found.find((entry) => entry.id === picked) ?? found[0];
    if (team === undefined) throw new AdapterError("auth", "슬랙 워크스페이스를 고르지 못했어요");
    const viaBrowser = () => {
      ctx.show({ kind: "text", text: SSO_TEXT(team.name) });
      return browser(ctx, { url: team.url ?? options.signinUrl, teamId: team.id });
    };
    if (team.sso || team.magicCode === undefined) return viaBrowser();
    const token = team.twoFactor
      ? await twoFactorToken(http, ctx, team, team.magicCode)
      : await bulkToken(http, options.appBaseUrl, team.magicCode);
    if (token === undefined) return viaBrowser();
    if (team.magicUrl !== undefined && (!team.twoFactor || http.cookie("d") === undefined)) {
      await http.get(team.magicUrl);
    }
    const d = http.cookie("d");
    if (d === undefined) throw new AdapterError("auth", "슬랙이 로그인 쿠키(d)를 주지 않았어요");
    return {
      sessionToken: token,
      sessionCookie: d,
      userAgent: ctx.userAgent,
      ...(team.domain === undefined ? {} : { teamDomain: team.domain }),
    };
  };
}
