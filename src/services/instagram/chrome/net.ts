import { closeSync, openSync } from "node:fs";
import { join } from "node:path";
import type { NetworkSetup } from "../../../core/adapter.ts";
import type { Fetch } from "../api.ts";
import { helperClient, type HelperClient, type HelperClock, type HelperProcess } from "./client.ts";
import { installedLibrary } from "./install.ts";
import { CURL_IMPERSONATE } from "./pins.ts";
import { detectTriple } from "./platform.ts";
import { chromeTarget } from "./target.ts";
import { helperError } from "./texts.ts";
import { chromeFetch } from "./web-fetch.ts";

/** The Chrome network of one termsg process: one library, one helper, shared by every web session. */
export interface ChromeNet {
  /** The `Fetch` and F4 label for a browser's UA; throws the D2 error when no target fits it. */
  client(userAgent: string): { readonly fetch: Fetch; readonly transport: string };
  /** The login preflight: the library installed and verified, the helper started, the shim built. */
  ready(): Promise<void>;
  close(): Promise<void>;
}

export interface ChromeNetDeps {
  readonly install: () => Promise<string>;
  readonly spawn: (libraryPath: string) => HelperProcess;
  readonly clock: HelperClock;
}

export function chromeNet(deps: ChromeNetDeps): ChromeNet {
  let started: Promise<HelperClient> | undefined;
  const helper = () => {
    started ??= deps
      .install()
      .then((path) => helperClient({ spawn: () => deps.spawn(path), clock: deps.clock }));
    started.catch(() => {
      started = undefined;
    });
    return started;
  };
  return netOver({
    request: async (head, body, signal) => (await helper()).request(head, body, signal),
    ready: async () => (await helper()).ready(),
    close: async () => (started === undefined ? undefined : (await started).close()),
  });
}

/** The Chrome network over one helper client: a target per UA, the web `Fetch` for it. */
export function netOver(helper: HelperClient): ChromeNet {
  return {
    client(userAgent) {
      const target = chromeTarget(userAgent);
      return { fetch: chromeFetch(helper, target), transport: `curl/${target}` };
    },
    ready: () => helper.ready(),
    close: () => helper.close(),
  };
}

export const REAL_CLOCK: HelperClock = {
  every(ms, tick) {
    const timer = setInterval(tick, ms);
    return () => clearInterval(timer);
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Starts `helper-main.ts` with the same Bun, its stderr appended to `logPath` (never the TTY, which
 * Ink owns). `caFile` is for tests only: their local TLS server's certificate.
 */
export function spawnHelper(libraryPath: string, logPath: string, caFile?: string): HelperProcess {
  const log = openSync(logPath, "a", 0o600);
  try {
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, "helper-main.ts"), libraryPath].concat(
        caFile === undefined ? [] : [caFile],
      ),
      { env: process.env, stdin: "pipe", stdout: "pipe", stderr: log },
    );
    return {
      pid: proc.pid,
      write: (bytes) => {
        void proc.stdin.write(bytes);
        void proc.stdin.flush();
      },
      end: () => void proc.stdin.end(),
      output: proc.stdout,
      exited: proc.exited,
      kill: (signal) => proc.kill(signal),
    };
  } finally {
    closeSync(log);
  }
}

export interface ChromeWebFetch {
  readonly kind: "chrome";
  open(network: NetworkSetup | undefined): ChromeNet;
}

/** How a browser login's web traffic goes out: Bun `fetch` (PR-A's default) or the Chrome helper. */
export type WebFetch = { readonly kind: "bun"; readonly fetch: Fetch } | ChromeWebFetch;

export const BUN_WEB_FETCH: WebFetch = { kind: "bun", fetch: (request) => fetch(request) };

let shared: ChromeNet | undefined;

/** The switch's `on` position: one Chrome network per termsg process, from the config's setup. */
export const CHROME_WEB_FETCH: ChromeWebFetch = {
  kind: "chrome",
  open(network) {
    if (network === undefined) throw helperError("no config directory");
    shared ??= chromeNet({
      install: async () =>
        installedLibrary({
          configDir: network.configDir,
          pins: CURL_IMPERSONATE,
          triple: await detectTriple(),
          userLibrary: network.curlImpersonateLibrary,
        }),
      spawn: (path) => spawnHelper(path, join(network.configDir, "termsg.log")),
      clock: REAL_CLOCK,
    });
    return shared;
  },
};

/** The `Fetch` and F4 transport label of a web session's UA under `web`. */
export function webClient(
  web: WebFetch,
  network: NetworkSetup | undefined,
  userAgent: string,
): { readonly fetch: Fetch; readonly transport: string } {
  return web.kind === "bun"
    ? { fetch: web.fetch, transport: "bun" }
    : web.open(network).client(userAgent);
}
