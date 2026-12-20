import type { ServerWebSocket } from "bun";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserProcess } from "./cookie-login.ts";

export interface FakeCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
}

export interface FakeBrowserScript {
  /**
   * What each `Storage.getCookies` answers, call by call, once `Target.createTarget` opened a page;
   * before that every call answers no cookies. The last answer repeats.
   */
  readonly cookies?: readonly (readonly FakeCookie[])[];
  /** `false`: the browser never writes `DevToolsActivePort`. */
  readonly writesPort?: boolean;
  readonly exitsAtLaunch?: boolean;
  /** The browser ignores `Browser.close`, so only a kill ends it. */
  readonly ignoresClose?: boolean;
  /** `Storage.getCookies` answers with a CDP error. */
  readonly cookieError?: boolean;
  /**
   * The browser starts on an onboarding window only. Like Aside, `finishOnboarding` closes it with
   * any page opened meanwhile and opens its own window on `chrome://newtab/`.
   */
  readonly onboarding?: boolean;
  /** What `Browser.getVersion` reports; `FAKE_USER_AGENT` by default. */
  readonly userAgent?: string;
}

const ONBOARDING_PAGE = "chrome-extension://aside/main.html#/onboarding/splash";
export const FAKE_USER_AGENT = "Mozilla/5.0 (Fake) FakeBrowser/1.0";
const SESSION = "session-1";

const created = (targetId: string, type: string, url: string) =>
  JSON.stringify({
    method: "Target.targetCreated",
    params: { targetInfo: { targetId, type, url } },
  });
const destroyed = (targetId: string) =>
  JSON.stringify({ method: "Target.targetDestroyed", params: { targetId } });
const changed = (targetId: string, url: string) =>
  JSON.stringify({
    method: "Target.targetInfoChanged",
    params: { targetInfo: { targetId, type: "page", url } },
  });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A stand-in for a Chromium browser: `launch` writes `DevToolsActivePort` into the profile the
 * command names, and a CDP websocket on 127.0.0.1 answers the browser-target methods the login
 * uses. It starts on one page of its own; `Target.createTarget` opens `page-1`, which
 * `Target.attachToTarget` attaches as `session-1` (only as a flat session, like the session routing
 * expects), and its `Page.navigate` opens the login URL.
 */
export function fakeBrowser(script: FakeBrowserScript = {}) {
  const methods: string[] = [];
  const commands: (readonly string[])[] = [];
  const opened: string[] = [];
  const scripts: string[] = [];
  const preloaded: unknown[] = [];
  const attached: unknown[] = [];
  let onboarding = script.onboarding === true;
  let openedDuringOnboarding = false;
  let ownPage = onboarding ? "onboarding-1" : "blank-1";
  const kills: { readonly signal: string; readonly profileExisted: boolean }[] = [];
  const exit = Promise.withResolvers<number>();
  let socket: ServerWebSocket | undefined;
  let cookieCalls = 0;
  let profile = "";
  const answers = script.cookies ?? [[]];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, srv) =>
      srv.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      open(ws) {
        socket = ws;
      },
      message(ws, data) {
        const message: unknown = JSON.parse(String(data));
        if (!isRecord(message)) return;
        const { id, method, sessionId } = message;
        methods.push(String(method));
        const params = isRecord(message["params"]) ? message["params"] : {};
        const reply = (result: Readonly<Record<string, unknown>>) =>
          ws.send(
            JSON.stringify({ id, result, ...(sessionId === undefined ? {} : { sessionId }) }),
          );
        if (sessionId === SESSION) {
          if (method === "Page.addScriptToEvaluateOnNewDocument")
            scripts.push(String(params["source"]));
          if (method === "Page.navigate") {
            opened.push(String(params["url"]));
            ws.send(changed("page-1", String(params["url"])));
          }
          reply({});
        } else if (method === "Browser.getVersion") {
          reply({ product: "Fake/1.0", userAgent: script.userAgent ?? FAKE_USER_AGENT });
        } else if (method === "Storage.setCookies") {
          preloaded.push(...(Array.isArray(params["cookies"]) ? params["cookies"] : []));
          reply({});
        } else if (method === "Target.attachToTarget") {
          attached.push(params);
          if (params["flatten"] === true) reply({ sessionId: SESSION });
          else
            ws.send(JSON.stringify({ id, error: { code: -32602, message: "flatten required" } }));
        } else if (method === "Target.setDiscoverTargets") {
          ws.send(created("worker-1", "service_worker", "chrome-extension://aside/bg.js"));
          ws.send(
            onboarding
              ? created("onboarding-1", "page", ONBOARDING_PAGE)
              : created("blank-1", "page", "about:blank"),
          );
          reply({});
        } else if (method === "Target.createTarget") {
          const url = String(params["url"]);
          openedDuringOnboarding = onboarding;
          reply({ targetId: "page-1" });
          ws.send(created("page-1", "page", url));
        } else if (method === "Storage.getCookies" && script.cookieError === true) {
          ws.send(JSON.stringify({ id, error: { code: -32000, message: "Browser context gone" } }));
        } else if (method === "Storage.getCookies") {
          cookieCalls += 1;
          const answer = answers[Math.min(cookieCalls, answers.length) - 1] ?? [];
          reply({ cookies: opened.length === 0 ? [] : answer });
        } else if (method === "Browser.close" && script.ignoresClose !== true) {
          reply({});
          exit.resolve(0);
        }
      },
    },
  });

  const launch = (command: readonly string[]): BrowserProcess => {
    commands.push(command);
    profile = command.find((arg) => arg.startsWith("--user-data-dir="))?.slice(16) ?? "";
    if (script.exitsAtLaunch === true) exit.resolve(1);
    else if (script.writesPort !== false) {
      writeFileSync(
        join(profile, "DevToolsActivePort"),
        `${server.port}\n/devtools/browser/fake\n`,
      );
    }
    return {
      exited: exit.promise,
      kill(signal) {
        kills.push({ signal, profileExisted: existsSync(profile) });
        exit.resolve(signal === "SIGKILL" ? 137 : 143);
      },
    };
  };

  return {
    launch,
    methods,
    commands,
    opened,
    scripts,
    preloaded,
    attached,
    kills,
    /** Sends an event of the login page's session (or of another `sessionId`), as a page would. */
    pageEvent: (method: string, params: Readonly<Record<string, unknown>>, sessionId = SESSION) =>
      socket?.send(JSON.stringify({ method, params, sessionId })),
    profile: () => profile,
    /** The login page's target now shows `url` (`Target.targetInfoChanged`), as after a navigation. */
    targetUrl: (url: string) => socket?.send(changed("page-1", url)),
    cookieCalls: () => cookieCalls,
    closePage: () => socket?.send(destroyed("page-1")),
    /** The browser closes a page of its own (its blank start page, or the new tab after onboarding). */
    closeOwnPage: () => socket?.send(destroyed(ownPage)),
    finishOnboarding() {
      onboarding = false;
      socket?.send(destroyed("onboarding-1"));
      if (openedDuringOnboarding) socket?.send(destroyed("page-1"));
      socket?.send(created("newtab-1", "page", "chrome://newtab/"));
      ownPage = "newtab-1";
    },
    quit: () => exit.resolve(0),
    stop: () => server.stop(true),
  };
}

export type FakeBrowser = ReturnType<typeof fakeBrowser>;
