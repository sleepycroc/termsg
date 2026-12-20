import { watch } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Cdp, isRecord, openSocket, type CdpSession } from "../../src/auth/cdp.ts";
import type { Front } from "../../src/services/instagram/chrome/proof/front.ts";
import { PROOF_PATH, ZSTD_TEXT } from "../../src/services/instagram/chrome/proof/record.ts";
import {
  PROOF_HOST,
  type BrowserCapture,
} from "../../src/services/instagram/chrome/proof/run.test-support.ts";
import { browserHeaderValues } from "../../src/services/instagram/login-headers.ts";
import { liveUserAgent, readClientHints } from "../../src/services/instagram/login-page.ts";

import { launchContainedAside } from "./launch.ts";

const STEP_MS = 20_000;

async function within<T>(ms: number, work: Promise<T>, late: () => T | Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => void Promise.resolve().then(late).then(resolve, reject), ms);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const step = <T>(what: string, work: Promise<T>): Promise<T> =>
  within(STEP_MS, work, () => {
    throw new Error(`Aside: ${what} took over 20 s`);
  });

/**
 * This browser's DevTools URL, from `DevToolsActivePort` in its own profile, read when the profile
 * changes. Aside's stderr also names a second DevTools port that is not this browser's.
 */
async function devtoolsUrl(profile: string): Promise<string> {
  let changes = 0;
  let wake: (() => void) | undefined;
  const watcher = watch(profile, () => {
    changes += 1;
    wake?.();
  });
  try {
    for (;;) {
      const seen = changes;
      const text = await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "");
      const [port, path] = text.split("\n");
      if (port !== undefined && path !== undefined && path !== "") {
        return `ws://127.0.0.1:${port}${path}`;
      }
      if (changes === seen) await new Promise<void>((resolve) => (wake = resolve));
    }
  } finally {
    watcher.close();
  }
}

const GRAPHQL_HEADERS = {
  "x-asbd-id": "1",
  accept: "*/*",
  "content-type": "application/x-www-form-urlencoded",
  "x-csrftoken": "1",
  "x-fb-lsd": "1",
  "x-fb-friendly-name": "1",
  "x-ig-app-id": "1",
  "x-ig-www-claim": "0",
  "x-mid": "1",
  "x-ig-max-touch-points": "0",
};

/** The login page's session, every call bounded: a browser that stops answering fails the run. */
const bounded = (session: CdpSession): CdpSession => ({
  call: (method, params) => step(method, session.call(method, params)),
  on: (method, listener) => session.on(method, listener),
});

const stringOf = (result: unknown, key: string): string =>
  isRecord(result) && typeof result[key] === "string" ? result[key] : "";

/** What the browser and the production capture gave in one run (#97 R5). */
export interface AsideOutcome {
  readonly product: string;
  readonly zstd: boolean;
  readonly capture: BrowserCapture;
  /** `sec-ch-prefers-color-scheme` as the navigation sent it: R3's reading must equal it (R7). */
  readonly sentColorScheme: string | undefined;
}

/**
 * One run of headless Aside against `front` on a fresh temporary profile, its page session driven
 * by the login's own CDP client and read by the login's own capture code (#97 R5): the start page
 * (it sets the cookies and asks for the client hints), where the client hints are read as a login
 * reads them (R3), then the inbox navigation (`Page.navigate`, browser-initiated, R4), whose
 * document sends a GraphQL-style POST and fetches a zstd body, a WebSocket, then a dropped
 * connection and a request that may resume. The R2 listener records the navigation's and the POST's
 * values. Only the PID spawned here is ever killed.
 */
export async function asideRun(front: Front, tmp: string): Promise<AsideOutcome> {
  const profile = await mkdtemp(join(tmp, "fp-aside-"));
  const proc = launchContainedAside(profile);
  const stderr = new Response(proc.stderr).text();
  const exitedEarly = proc.exited.then(async (code): Promise<string> => {
    throw new Error(`sandboxed Aside exited ${code}: ${(await stderr).slice(-2000)}`);
  });
  exitedEarly.catch(() => undefined);
  const origin = `https://${PROOF_HOST}:${front.port}`;
  let browser: Cdp | undefined;
  try {
    const url = await step("DevTools", Promise.race([devtoolsUrl(profile), exitedEarly]));
    const b = new Cdp(await step("the DevTools socket", openSocket(url)), () => undefined);
    browser = b;
    const version = await step("Browser.getVersion", b.call("Browser.getVersion"));
    const target = await step("a page", b.call("Target.createTarget", { url: "about:blank" }));
    const attached = await step(
      "attaching",
      b.call("Target.attachToTarget", { targetId: stringOf(target, "targetId"), flatten: true }),
    );
    const session = bounded(b.session(stringOf(attached, "sessionId")));
    /** Runs `expression` in the page and awaits its promise's value. */
    const run = async (what: string, expression: string): Promise<unknown> => {
      const out = await step(
        what,
        session.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      );
      return isRecord(out) && isRecord(out["result"]) ? out["result"]["value"] : undefined;
    };
    const navigate = async (path: string): Promise<string> => {
      const loaded = Promise.withResolvers<void>();
      const stop = session.on("Page.loadEventFired", () => loaded.resolve());
      try {
        const out = await session.call("Page.navigate", { url: `${origin}${path}` });
        await step(`loading ${path}`, loaded.promise);
        return stringOf(out, "loaderId");
      } finally {
        stop();
      }
    };
    await session.call("Page.enable");
    const sent = browserHeaderValues(session, new URL(`${origin}${PROOF_PATH.graphql}`));
    await session.call("Network.enable");
    await navigate(PROOF_PATH.start);
    const userAgent = await liveUserAgent(session);
    const hints = await readClientHints(session);
    const loaderId = await navigate(PROOF_PATH.document);
    const zstd = await run(
      "the page's requests",
      `(async () => {
        await fetch(${JSON.stringify(PROOF_PATH.graphql)}, { method: "POST", body: "a=1",
          headers: ${JSON.stringify(GRAPHQL_HEADERS)} });
        return (await (await fetch(${JSON.stringify(PROOF_PATH.zstd)})).text()) === ${JSON.stringify(ZSTD_TEXT)};
      })()`,
    );
    await run(
      "the WebSocket",
      `new Promise((done) => {
        const ws = new WebSocket(${JSON.stringify(`wss://${PROOF_HOST}:${front.port}${PROOF_PATH.socket}`)});
        ws.onopen = () => done(true); ws.onerror = () => done(false);
      })`,
    );
    front.drop();
    await run(
      "the resumed request",
      `fetch(${JSON.stringify(PROOF_PATH.resume)}).then(() => true)`,
    );
    const recorded = sent.of(loaderId);
    sent.stop();
    if (userAgent === undefined || hints === undefined || recorded === undefined) {
      throw new Error("the login's capture read nothing on the proof page");
    }
    return {
      product: stringOf(version, "product"),
      zstd: zstd === true,
      capture: { userAgent, hints, values: recorded.values },
      sentColorScheme: recorded.colorScheme,
    };
  } finally {
    browser?.close();
    proc.kill("SIGTERM");
    await within(5_000, proc.exited, () => {
      proc.kill("SIGKILL");
      return proc.exited;
    });
    await endLeftovers(profile);
    await rm(profile, { recursive: true, force: true });
  }
}

/** Ends the browser's crashpad handlers, which can outlive it: each PID naming this temp profile. */
async function endLeftovers(profile: string): Promise<void> {
  const listed = Bun.spawn(["pgrep", "-f", profile], { stdout: "pipe", stderr: "ignore" });
  for (const pid of (await new Response(listed.stdout).text()).split("\n").filter(Boolean)) {
    const ps = Bun.spawn(["ps", "-o", "command=", "-p", pid], { stdout: "pipe" });
    if (!(await new Response(ps.stdout).text()).includes(profile)) continue;
    try {
      process.kill(Number(pid));
    } catch (error) {
      // It may have exited on its own since `ps` saw it.
      if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
    }
  }
}
