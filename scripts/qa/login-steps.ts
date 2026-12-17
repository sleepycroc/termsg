#!/usr/bin/env bun
/**
 * PR evidence for #63: the real TUI with a test-only Slack definition offering two logins, a
 * memory credential store and a temporary config directory (never the keychain or an account).
 * `이메일 코드` asks a code, then which workspaces; `QR` shows a QR for a mock remote-auth server
 * on 127.0.0.1 and polls it, and the mock approves after `QA_QR_POLLS` polls (default 4). After
 * the TUI exits it prints the saved items (keys only) and how often the mock was polled.
 *
 *   bun scripts/qa/login-steps.ts
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAdapters, type LoadEnv } from "../../src/config/load.ts";
import { memoryStore } from "../../src/config/store.ts";
import type { LoginMethod, ServiceDefinition } from "../../src/core/adapter.ts";
import { AdapterError } from "../../src/core/errors.ts";
import { createDemoAdapter } from "../../src/services/demo/adapter.ts";
import { DEMO_SEED } from "../../src/services/demo/data.ts";
import { startTui } from "../../src/tui/start.tsx";

const APPROVE_AFTER = Number(process.env["QA_QR_POLLS"] ?? "4");
const ISSUED = `qa-token-${crypto.randomUUID()}`;
let polls = 0;

const remoteAuth = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    if (new URL(request.url).pathname !== "/poll") return new Response(null, { status: 404 });
    polls += 1;
    return Response.json(polls >= APPROVE_AFTER ? { token: ISSUED } : { pending: true });
  },
});

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), reject(signal.reason)), {
      once: true,
    });
  });
}

const base = {
  fills: ["token"],
  skips: [],
  provider: () => undefined,
  available: () => true,
} as const;

const email: LoginMethod = {
  ...base,
  id: "email",
  label: "이메일 코드",
  async run(ctx) {
    await ctx.ask({ label: "이메일 코드", help: "메일로 받은 6자리 코드", secret: true });
    await ctx.choose({
      label: "워크스페이스",
      options: [
        { id: "T1", label: "Acme" },
        { id: "T2", label: "Side project" },
        { id: "T3", label: "Friends" },
      ],
      multiple: true,
    });
    return { token: ISSUED };
  },
};

const qr: LoginMethod = {
  ...base,
  id: "qr",
  label: "QR",
  async run(ctx) {
    const data = `${remoteAuth.url.href}ra/${crypto.randomUUID()}`;
    const caption = "휴대폰 앱에서 QR을 찍어 로그인하세요";
    ctx.show({ kind: "qr", data, caption, expiresAt: Date.now() + 120_000 });
    for (;;) {
      await pause(1_000, ctx.signal);
      const answer: unknown = await (await fetch(new URL("/poll", remoteAuth.url))).json();
      if (typeof answer === "object" && answer !== null && "token" in answer) {
        return { token: String(answer.token) };
      }
    }
  },
};

const qaSlack: ServiceDefinition = {
  id: "slack",
  credentials: [
    { key: "workspace", label: "Workspace", secret: false, help: "QA 워크스페이스 이름" },
    { key: "token", label: "Token", secret: true, help: "" },
  ],
  logins: [email, qr],
  create: () => createDemoAdapter("slack", DEMO_SEED.slack, () => new Date()),
  async verify({ credentials }) {
    if (credentials["token"] !== ISSUED) throw new AdapterError("auth", "token rejected");
    return { account: `${credentials["workspace"] ?? "?"}-owner` };
  },
};

const root = await mkdtemp(join(tmpdir(), "termsg-qa-steps-"));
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
  console.log(`saved store items: ${JSON.stringify([...store.entries().keys()])}`);
  console.log(`remote-auth polls: ${polls}`);
} finally {
  await remoteAuth.stop(true);
  await rm(root, { recursive: true, force: true });
}
process.exit(code);
