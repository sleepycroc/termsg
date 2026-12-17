import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { oauthLoopback } from "../auth/oauth-loopback.ts";
import type { LoginContext, OAuthConfig, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import { runCli } from "../main.ts";
import { CLI_TEXTS } from "./accounts-env.ts";
import { configPath, readConfig } from "./file.ts";
import {
  GOOD_TOKEN,
  harness,
  loginService,
  rejectionOf,
  type Harness,
} from "./fixtures.test-support.ts";

let current: Harness | undefined;

async function setup(answers: readonly string[], services: readonly ServiceDefinition[]) {
  current = await harness({ services, answers });
  return current;
}

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const writeRawConfig = async (configDir: string, body: unknown) => {
  await mkdir(configDir, { recursive: true });
  await writeFile(configPath(configDir), JSON.stringify(body));
};

const questions = (h: Harness) => h.prompter.asked.map((ask) => ask.question);

describe("termsg connect with a browser login", () => {
  test("asks the method before the token; Enter logs in, asks the Client ID once and saves both", async () => {
    let seen: LoginContext | undefined;
    const slack = loginService("slack", {
      run: async (ctx) => {
        seen = ctx;
        ctx.waiting("http://127.0.0.1:1/authorize?state=s");
        return { token: GOOD_TOKEN };
      },
    });
    const h = await setup(["team-a", "", "client-1", ""], [slack]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);

    expect(questions(h)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      "Slack app Client ID: ",
      "Mode [a/b] (optional): ",
    ]);
    expect(h.prompter.asked[1]?.options).toEqual({ secret: false, choices: ["browser", "manual"] });
    expect(seen?.credentials).toEqual({ workspace: "team-a" });
    expect(seen?.oauth).toEqual({ slack: { clientId: "client-1" } });
    expect(h.out).toContain(
      `${CLI_TEXTS.loginWaiting} ${CLI_TEXTS.loginUrlHint}\nhttp://127.0.0.1:1/authorize?state=s`,
    );
    expect([...h.store.entries()]).toEqual([["slack:token", GOOD_TOKEN]]);
    expect(JSON.parse(await readFile(configPath(h.configDir), "utf8")).oauth).toEqual({
      slack: { clientId: "client-1" },
    });

    // The Client ID is in the config now, so the next connect does not ask it.
    const again = await setup(["team-a", "browser", ""], [slack]);
    await writeRawConfig(
      again.configDir,
      JSON.parse(await readFile(configPath(h.configDir), "utf8")),
    );
    expect(await runCli(["connect", "slack"], again.deps)).toBe(0);
    expect(questions(again)).not.toContain("Slack app Client ID: ");
    await h.cleanup();
  });

  test("manual asks the token by hand, and an unavailable login asks no method", async () => {
    const manual = await setup(["team-a", "manual", GOOD_TOKEN, ""], [loginService("slack")]);
    expect(await runCli(["connect", "slack"], manual.deps)).toBe(0);
    expect(questions(manual)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      "Token: ",
      "Mode [a/b] (optional): ",
    ]);
    await manual.cleanup();

    const unavailable = loginService("slack", {
      available: (answers) => answers["workspace"] !== "team-a",
    });
    const h = await setup(["team-a", GOOD_TOKEN, ""], [unavailable]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(questions(h)).toEqual(["Workspace: ", "Token: ", "Mode [a/b] (optional): "]);
  });

  test("a rejected login saves nothing, not even the typed Client ID", async () => {
    const slack = loginService("slack", {
      run: () => Promise.reject(new AdapterError("auth", "로그인을 취소했어요")),
    });
    const h = await setup(["team-a", "", "client-1"], [slack]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(1);
    expect(h.err).toContain("termsg: could not connect 슬랙 (slack): auth: 로그인을 취소했어요");
    expect(h.store.entries().size).toBe(0);
    expect(await readConfig(h.configDir)).toEqual({ services: new Map() });
  });

  test("reports each secret the login returned, and rejects a key it does not fill", async () => {
    const secrets: string[] = [];
    const h = await setup(["team-a", "", "client-1", ""], [loginService("slack")]);
    expect(
      await runCli(["connect", "slack"], { ...h.deps, secret: (value) => secrets.push(value) }),
    ).toBe(0);
    expect(secrets).toEqual([GOOD_TOKEN]);
    await h.cleanup();

    const sneaky = loginService("slack", {
      run: async () => ({ token: GOOD_TOKEN, workspace: "x" }),
    });
    const bad = await setup(["team-a", "", "client-1"], [sneaky]);
    expect(await rejectionOf(runCli(["connect", "slack"], bad.deps))).toMatchObject({
      message: "the slack login returned fields it does not fill: workspace",
    });
    expect(bad.store.entries().size).toBe(0);
  });

  test("Google asks an optional Client Secret, and a hidden field is never asked", async () => {
    let oauth: OAuthConfig | undefined;
    const base = loginService("mail", {
      provider: () => "google",
      run: async (ctx) => {
        oauth = ctx.oauth;
        return { token: GOOD_TOKEN };
      },
    });
    const mail: ServiceDefinition = {
      ...base,
      credentials: [
        ...base.credentials,
        { key: "refresh", label: "Refresh", secret: true, help: "", hidden: true },
      ],
    };
    const h = await setup(
      ["team-a", "manual", GOOD_TOKEN, "", "team-a", "", "gid", "gsecret", ""],
      [mail],
    );
    expect(await runCli(["connect", "mail"], h.deps)).toBe(0);
    expect(questions(h)).not.toContain("Refresh: ");
    const firstRun = h.prompter.asked.length;
    expect(await runCli(["connect", "mail"], h.deps)).toBe(0);
    expect(questions(h).slice(firstRun)).toEqual([
      "Workspace: ",
      CLI_TEXTS.loginQuestion,
      "Google app Client ID: ",
      "Google app Client Secret (optional): ",
      "Mode [a/b] (optional): ",
    ]);
    expect(oauth).toEqual({ google: { clientId: "gid", clientSecret: "gsecret" } });
  });
});

describe("OAuth apps in the config", () => {
  test("verify and create see the configured Client ID, and other oauth keys survive a save", async () => {
    const seen: (string | undefined)[] = [];
    const base = loginService("slack");
    const slack: ServiceDefinition = {
      ...base,
      verify: (ctx) => {
        seen.push(`verify ${ctx.oauth.slack?.clientId}`);
        return base.verify(ctx);
      },
      create: (ctx) => {
        seen.push(`create ${ctx.oauth.slack?.clientId}`);
        return base.create(ctx);
      },
    };
    const h = await setup(["team-a", "", ""], [slack]);
    await writeRawConfig(h.configDir, {
      services: {},
      oauth: { slack: { clientId: "configured", note: "keep" }, other: 1 },
      browserPath: "/Applications/X.app",
    });
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(await runCli([], h.deps)).toBe(0);
    expect(seen).toEqual(["verify configured", "create configured"]);
    const saved = JSON.parse(await readFile(configPath(h.configDir), "utf8"));
    expect(saved.oauth).toEqual({ slack: { clientId: "configured", note: "keep" }, other: 1 });
    expect(saved.browserPath).toBe("/Applications/X.app");
  });

  test("verify sees a Client ID typed in the same connect", async () => {
    const seen: (string | undefined)[] = [];
    const base = loginService("slack");
    const slack: ServiceDefinition = {
      ...base,
      verify: (ctx) => {
        seen.push(ctx.oauth.slack?.clientId);
        return base.verify(ctx);
      },
    };
    const h = await setup(["team-a", "", "typed-id", ""], [slack]);
    expect(await runCli(["connect", "slack"], h.deps)).toBe(0);
    expect(seen).toEqual(["typed-id"]);
  });
});

describe("Ctrl+C during a browser login", () => {
  test("cancels like Ctrl+C at a prompt, frees the port and saves nothing", async () => {
    const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = probe.port ?? 0;
    await probe.stop(true);
    let login: Promise<unknown> | undefined;
    const slack = loginService("slack", {
      run: (ctx) => {
        login = oauthLoopback({
          authorizeUrl: "http://127.0.0.1:9/authorize",
          tokenUrl: "http://127.0.0.1:9/token",
          clientId: ctx.oauth.slack?.clientId ?? "",
          params: {},
          redirect: { host: "127.0.0.1", port, path: "/callback" },
          signal: ctx.signal,
          waiting: (url) => ctx.waiting(url),
          openUrl: (url) => ctx.openUrl(url),
          fetch: (input, init) => fetch(input, init),
        });
        return login.then(() => ({ token: GOOD_TOKEN }));
      },
    });
    const h = await setup(["team-a", "", "client-1"], [slack]);
    const listeners = new Set<() => void>();
    const deps = {
      ...h.deps,
      onInterrupt: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      // The browser "opens" while the login waits: that is when the owner presses Ctrl+C.
      openUrl: async () => {
        for (const listener of listeners) listener();
      },
    };
    expect(await runCli(["connect", "slack"], deps)).toBe(1);
    expect(h.err).toContain("termsg: cancelled");
    expect(listeners.size).toBe(0);
    expect(await rejectionOf(login)).toMatchObject({ message: "cancelled" });
    const again = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response() });
    expect(again.port).toBe(port);
    await again.stop(true);
    expect(h.store.entries().size).toBe(0);
    expect((await readConfig(h.configDir)).services.size).toBe(0);
  });
});
