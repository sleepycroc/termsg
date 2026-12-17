#!/usr/bin/env bun
/**
 * PR evidence for #51: the real TUI with a test-only Slack definition whose browser login runs
 * `oauthLoopback` against a mock authorization server on 127.0.0.1, a memory credential store
 * and a temporary config directory (never the keychain or a real account). The mock server
 * redirects straight back with a code, so whatever `TERMSG_BROWSER` GETs the URL completes the
 * login (`scripts/qa/browser-login-open.ts`). After the TUI exits it prints which items were
 * saved (keys only) and whether the callback port can be bound again.
 *
 *   TERMSG_BROWSER="bun scripts/qa/browser-login-open.ts" bun scripts/qa/browser-login.ts
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oauthLoopback } from "../../src/auth/oauth-loopback.ts";
import { configPath } from "../../src/config/file.ts";
import { loadAdapters, type LoadEnv } from "../../src/config/load.ts";
import { memoryStore } from "../../src/config/store.ts";
import type { ServiceDefinition } from "../../src/core/adapter.ts";
import { AdapterError } from "../../src/core/errors.ts";
import { createDemoAdapter } from "../../src/services/demo/adapter.ts";
import { DEMO_SEED } from "../../src/services/demo/data.ts";
import { startTui } from "../../src/tui/start.tsx";

const ISSUED = `xoxp-qa-${crypto.randomUUID()}`;

const auth = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/token") return Response.json({ ok: true, access_token: ISSUED });
    const back = new URL(url.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", crypto.randomUUID());
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    return Response.redirect(back.href, 302);
  },
});

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = probe;
  await probe.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}

const callbackPort = await freePort();

const qaSlack: ServiceDefinition = {
  id: "slack",
  credentials: [
    { key: "workspace", label: "Workspace", secret: false, help: "QA 워크스페이스 이름" },
    { key: "token", label: "Token", secret: true, help: "" },
  ],
  logins: [
    {
      id: "browser",
      label: "브라우저",
      fills: ["token"],
      skips: [],
      provider: () => "slack",
      available: () => true,
      async run(ctx) {
        const json = await oauthLoopback({
          authorizeUrl: new URL("/authorize", auth.url).href,
          tokenUrl: new URL("/token", auth.url).href,
          clientId: ctx.oauth.slack?.clientId ?? "",
          params: { user_scope: "im:history" },
          redirect: { host: "127.0.0.1", port: callbackPort, path: "/callback" },
          signal: ctx.signal,
          waiting: (url) => ctx.waiting(url),
          openUrl: (url) => ctx.openUrl(url),
          fetch: (input, init) => fetch(input, init),
        });
        return { token: String(json["access_token"]) };
      },
    },
  ],
  create: () => createDemoAdapter("slack", DEMO_SEED.slack, () => new Date()),
  async verify({ credentials }) {
    if (!(credentials["token"] ?? "").startsWith("xoxp-qa-")) {
      throw new AdapterError("auth", "token rejected");
    }
    return { account: `${credentials["workspace"] ?? "?"}-owner` };
  },
};

const root = await mkdtemp(join(tmpdir(), "termsg-qa-login-"));
const store = memoryStore();
const config: LoadEnv = {
  services: [qaSlack],
  store,
  configDir: join(root, "termsg"),
  log: () => {},
};
let code = 1;
try {
  code = await startTui({ loaded: await loadAdapters(config), config }, {}, { mode: "regular" });
  const probe = Bun.serve({
    hostname: "127.0.0.1",
    port: callbackPort,
    fetch: () => new Response(),
  });
  console.log(`callback port ${callbackPort} binds again: ${probe.port === callbackPort}`);
  await probe.stop(true);
  console.log(`saved store items: ${JSON.stringify([...store.entries().keys()])}`);
  const file = await readFile(configPath(config.configDir), "utf8").catch(() => "(none)");
  console.log(`config.json: ${file.trim().replaceAll(/\s+/g, " ")}`);
  console.log(`issued token in config.json: ${file.includes(ISSUED)}`);
} finally {
  await auth.stop(true);
  await rm(root, { recursive: true, force: true });
}
process.exit(code);
