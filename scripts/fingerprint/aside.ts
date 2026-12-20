import { watch } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Front } from "../../src/services/instagram/chrome/proof/front.ts";
import { PROOF_PATH, ZSTD_TEXT } from "../../src/services/instagram/chrome/proof/record.ts";
import { PROOF_HOST } from "../../src/services/instagram/chrome/proof/run.test-support.ts";

export const ASIDE = "/Applications/Aside.app/Contents/MacOS/Aside";
const STEP_MS = 20_000;

/** The owner's launch rules for any headless browser (#88 D13): never visible, never his profile. */
export const launchArgs = (profile: string): string[] => [
  "--headless=new",
  `--user-data-dir=${profile}`,
  "--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost",
  "--disable-background-networking",
  "--ignore-certificate-errors",
  "--no-first-run",
  "--no-default-browser-check",
  "--remote-debugging-port=0",
  "about:blank",
];

interface Cdp {
  call(method: string, params?: object, sessionId?: string): Promise<Record<string, unknown>>;
  once(method: string): Promise<void>;
  close(): void;
}

async function cdp(url: string): Promise<Cdp> {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let next = 1;
  const calls = new Map<number, (message: Record<string, unknown>) => void>();
  const events = new Map<string, () => void>();
  ws.onmessage = (event) => {
    const message: unknown = JSON.parse(String(event.data));
    if (typeof message !== "object" || message === null) return;
    const record = Object.fromEntries(Object.entries(message));
    if (typeof record["id"] === "number") calls.get(record["id"])?.(record);
    if (typeof record["method"] === "string") events.get(record["method"])?.();
  };
  return {
    call: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = next++;
        calls.set(id, (record) => {
          const result = record["result"];
          if (typeof result === "object" && result !== null) {
            resolve(Object.fromEntries(Object.entries(result)));
          } else reject(new Error(`${method}: ${JSON.stringify(record["error"])}`));
        });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      }),
    once: (method) => new Promise((resolve) => events.set(method, () => resolve())),
    close: () => ws.close(),
  };
}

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

/**
 * One run of headless Aside against `front` on a fresh temporary profile: the start page (it sets
 * two cookies and asks for the client hints), the page's GraphQL-style POST and a zstd body, the
 * inbox navigation, a WebSocket, then a dropped connection and a request that may resume. Only the
 * PID spawned here is ever killed. Returns the browser's product and whether zstd decoded.
 */
export async function asideRun(
  front: Front,
  tmp: string,
): Promise<{ readonly product: string; readonly zstd: boolean }> {
  const profile = await mkdtemp(join(tmp, "fp-aside-"));
  const proc = Bun.spawn([ASIDE, ...launchArgs(profile)], {
    // Crashpad's database in this profile, not the owner's, and no uploads from an unattended run.
    env: {
      ...process.env,
      CHROME_HEADLESS: "1",
      BREAKPAD_DUMP_LOCATION: join(profile, "crashpad"),
    },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  const origin = `https://${PROOF_HOST}:${front.port}`;
  let browser: Cdp | undefined;
  try {
    browser = await cdp(await step("DevTools", devtoolsUrl(profile)));
    const b = browser;
    const version = await b.call("Browser.getVersion");
    const { targetId } = await b.call("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await b.call("Target.attachToTarget", { targetId, flatten: true });
    const session = typeof sessionId === "string" ? sessionId : "";
    const evaluate = async (expression: string) => {
      const out = await b.call("Runtime.evaluate", { expression, awaitPromise: true }, session);
      const result = out["result"];
      return typeof result === "object" && result !== null && "value" in result
        ? result.value
        : undefined;
    };
    const navigate = async (path: string) => {
      const loaded = b.once("Page.loadEventFired");
      await b.call("Page.navigate", { url: `${origin}${path}` }, session);
      await step(`loading ${path}`, loaded);
    };
    await b.call("Page.enable", {}, session);
    await navigate(PROOF_PATH.start);
    const zstd = await step(
      "the page's requests",
      evaluate(`(async () => {
        await fetch(${JSON.stringify(PROOF_PATH.graphql)}, { method: "POST", body: "a=1",
          headers: ${JSON.stringify(GRAPHQL_HEADERS)} });
        return (await (await fetch(${JSON.stringify(PROOF_PATH.zstd)})).text()) === ${JSON.stringify(ZSTD_TEXT)};
      })()`),
    );
    await navigate(PROOF_PATH.document);
    await step(
      "the WebSocket",
      evaluate(`new Promise((done) => {
        const ws = new WebSocket(${JSON.stringify(`wss://${PROOF_HOST}:${front.port}${PROOF_PATH.socket}`)});
        ws.onopen = () => done(true); ws.onerror = () => done(false);
      })`),
    );
    front.drop();
    await step(
      "the resumed request",
      evaluate(`fetch(${JSON.stringify(PROOF_PATH.resume)}).then(() => true)`),
    );
    return { product: String(version["product"]), zstd: zstd === true };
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
