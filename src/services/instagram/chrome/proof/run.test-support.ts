import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { sessionCell } from "../../api.ts";
import { cookieHeader, deviceOf, type IgSession } from "../../profile.ts";
import { upgradeHeaders } from "../../realtime/connection.ts";
import type { SocketFactory } from "../../realtime/socket.ts";
import { acceptLanguageOf, browserHeaders, documentHeaders } from "../../web/browser-headers.ts";
import { loadDocument } from "../../web/document-request.ts";
import { graphqlClient } from "../../web/graphql.ts";
import { INBOX_QUERY, inboxVariables } from "../../web/protocol.ts";
import { OWNER } from "../../web/slide-mock.test-support.ts";
import { storedFixture } from "../../web/slide-fixtures.test-support.ts";
import { chromeNet, REAL_CLOCK, spawnHelper, webClient, type ChromeWebFetch } from "../net.ts";
import type { Answer, Front } from "./front.ts";
import { PROOF_PATH, ZSTD_TEXT } from "./record.ts";

/** The host Aside loads, mapped to 127.0.0.1; termsg's runs name `localhost` (both send an SNI). */
export const PROOF_HOST = "fp.termsg.test";

/** The same answer to every client: no response depends on who asks. */
export function proofRoute(method: string, path: string): Answer {
  if (path === PROOF_PATH.start) {
    return {
      status: 200,
      headers: {
        "content-type": "text/html",
        "set-cookie": Object.entries(JAR).map(
          ([name, value]) => `${name}=${value}; Path=/; Secure`,
        ),
        "accept-ch": "dpr, viewport-width, sec-ch-prefers-color-scheme",
      },
      body: "<!doctype html><title>start</title>",
    };
  }
  if (path === PROOF_PATH.zstd) {
    return {
      status: 200,
      headers: { "content-type": "text/plain", "content-encoding": "zstd" },
      body: Bun.zstdCompressSync(ZSTD_TEXT),
    };
  }
  if (method === "POST") {
    return { status: 200, headers: { "content-type": "application/json" }, body: '{"data":{}}' };
  }
  return { status: 200, headers: { "content-type": "text/html" }, body: "<!doctype html>" };
}

export interface ProofCert {
  readonly dir: string;
  readonly key: string;
  readonly cert: string;
  readonly certFile: string;
  remove(): Promise<void>;
}

/** A throwaway self-signed certificate for the proof host, `localhost` and 127.0.0.1. */
export async function proofCert(parent: string): Promise<ProofCert> {
  const dir = await mkdtemp(join(parent, "termsg-fp-"));
  const keyFile = join(dir, "key.pem");
  const certFile = join(dir, "cert.pem");
  const ssl = Bun.spawn(
    ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"]
      .concat(["-nodes", "-keyout", keyFile, "-out", certFile, "-days", "1"])
      .concat(["-subj", `/CN=${PROOF_HOST}`])
      .concat(["-addext", `subjectAltName=DNS:${PROOF_HOST},DNS:localhost,IP:127.0.0.1`]),
    { env: process.env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );
  if ((await ssl.exited) !== 0) throw new Error("openssl could not make the proof certificate");
  return {
    dir,
    key: await readFile(keyFile, "utf8"),
    cert: await readFile(certFile, "utf8"),
    certFile,
    remove: () => rm(dir, { recursive: true, force: true }),
  };
}

/** The cookies of termsg's session, which the start page also sets in Aside: the same four fields. */
const JAR = { csrftoken: "c", mid: "m", sessionid: "s", ds_user_id: OWNER.id };

export const PROOF_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

const SESSION: IgSession = {
  sessionid: "s",
  csrftoken: "c",
  dsUserId: OWNER.id,
  device: deviceOf(JAR),
  jar: JAR,
  userAgent: PROOF_UA,
  hints: {
    brands: [
      { brand: "Google Chrome", version: "159" },
      { brand: "Chromium", version: "159" },
      { brand: "Not_A Brand", version: "24" },
    ],
    platform: "macOS",
    mobile: false,
  },
  values: undefined,
  profile: "web",
};

/** Opens the realtime socket as a web session does, and closes it once the upgrade answered. */
function openSocket(socket: SocketFactory, url: string, session: IgSession): Promise<void> {
  const opened = Promise.withResolvers<void>();
  const ws = socket(
    url,
    upgradeHeaders({
      cookie: cookieHeader(session),
      userAgent: session.userAgent,
      acceptLanguage: acceptLanguageOf(session),
    }),
    {
      open() {
        ws.close(1000);
        opened.resolve();
      },
      message: () => undefined,
      error: () => undefined,
      close: (code, reason) =>
        opened.reject(new Error(`the proof socket closed: ${code} ${reason}`)),
    },
  );
  return opened.promise;
}

/**
 * One termsg run against `front`, with the switch on through Deps: a fresh helper (so a fresh
 * ClientHello), the inbox page load and the inbox GraphQL query exactly as a web session sends
 * them, a zstd body, the realtime WebSocket on a connection of its own, then a dropped connection
 * and a page `fetch` (as Aside's) that may resume it. Returns whether the zstd body decoded.
 */
export async function termsgRun(
  front: Front,
  setup: { readonly library: string; readonly caFile: string; readonly log: string },
): Promise<boolean> {
  const net = chromeNet({
    install: async () => setup.library,
    spawn: (path) => spawnHelper(path, setup.log, setup.caFile),
    clock: REAL_CLOCK,
  });
  const web: ChromeWebFetch = { kind: "chrome", open: () => net };
  const { fetch, socket } = webClient(web, undefined, PROOF_UA);
  const origin = `https://localhost:${front.port}`;
  const cell = sessionCell(SESSION);
  const page = storedFixture({ dtsg: "d", lsd: "l" }, 0);
  try {
    await loadDocument(`${origin}${PROOF_PATH.document}`, cell, fetch, Date.now, () => "s");
    const graphql = graphqlClient({
      url: `${origin}${PROOF_PATH.graphql}`,
      cell,
      pages: { current: async () => page, reload: async () => page },
      fetch,
      transport: "curl/proof",
    });
    await graphql.run(
      INBOX_QUERY,
      (p) => inboxVariables(p.deviceId),
      () => true,
    );
    const zstd = await fetch(
      new Request(`${origin}${PROOF_PATH.zstd}`, {
        redirect: "manual",
        headers: documentHeaders(cell.get()),
      }),
    );
    const decoded = (await zstd.text()) === ZSTD_TEXT;
    await openSocket(socket, `wss://localhost:${front.port}${PROOF_PATH.socket}`, cell.get());
    front.drop();
    const again = await fetch(
      new Request(`${origin}${PROOF_PATH.resume}`, {
        redirect: "manual",
        headers: {
          ...browserHeaders(cell.get()),
          "sec-fetch-dest": "empty",
          "sec-fetch-mode": "cors",
          "sec-fetch-site": "same-origin",
        },
      }),
    );
    await again.body?.cancel();
    return decoded;
  } finally {
    await net.close();
  }
}
