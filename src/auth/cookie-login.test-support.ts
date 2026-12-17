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
  /** What each `Storage.getCookies` answers, call by call; the last answer repeats. */
  readonly cookies?: readonly (readonly FakeCookie[])[];
  /** `false`: the browser never writes `DevToolsActivePort`. */
  readonly writesPort?: boolean;
  readonly exitsAtLaunch?: boolean;
  /** The browser ignores `Browser.close`, so only a kill ends it. */
  readonly ignoresClose?: boolean;
  /** The browser starts on its own onboarding page; the login page opens on `openLoginPage`. */
  readonly onboarding?: boolean;
}

const LOGIN_PAGE = "https://www.instagram.com/accounts/login/";
const ONBOARDING_PAGE = "chrome-extension://aside/main.html#/onboarding/splash";

const created = (targetId: string, type: string, url: string) =>
  JSON.stringify({
    method: "Target.targetCreated",
    params: { targetInfo: { targetId, type, url } },
  });
const destroyed = (targetId: string) =>
  JSON.stringify({ method: "Target.targetDestroyed", params: { targetId } });

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A stand-in for a Chromium browser: `launch` writes `DevToolsActivePort` into the profile the
 * command names, and a CDP websocket on 127.0.0.1 answers the browser-target methods the login
 * uses, with one page target.
 */
export function fakeBrowser(script: FakeBrowserScript = {}) {
  const methods: string[] = [];
  const commands: (readonly string[])[] = [];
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
        const { id, method } = message;
        methods.push(String(method));
        const reply = (result: Readonly<Record<string, unknown>>) =>
          ws.send(JSON.stringify({ id, result }));
        if (method === "Target.setDiscoverTargets") {
          reply({});
          ws.send(created("worker-1", "service_worker", "chrome-extension://aside/bg.js"));
          ws.send(
            script.onboarding === true
              ? created("onboarding-1", "page", ONBOARDING_PAGE)
              : created("page-1", "page", LOGIN_PAGE),
          );
        } else if (method === "Storage.getCookies") {
          cookieCalls += 1;
          reply({ cookies: answers[Math.min(cookieCalls, answers.length) - 1] ?? [] });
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
    kills,
    profile: () => profile,
    cookieCalls: () => cookieCalls,
    closePage: () => socket?.send(destroyed("page-1")),
    closeOnboarding: () => socket?.send(destroyed("onboarding-1")),
    openLoginPage: () => socket?.send(created("page-1", "page", LOGIN_PAGE)),
    quit: () => exit.resolve(0),
    stop: () => server.stop(true),
  };
}

export type FakeBrowser = ReturnType<typeof fakeBrowser>;
