import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:tls";
import expected from "../expected-client.json";
import { realLibrary } from "../real-library.test-support.ts";
import { startFront, type Front } from "./front.ts";
import { runRecord, summarize, valueDifferences, type RunRecord } from "./record.ts";
import {
  PROOF_HOST,
  proofCert,
  proofRoute,
  storedCapture,
  termsgRun,
  type ProofCert,
} from "./run.test-support.ts";

const library = await realLibrary();
const RUNS = 20;
/**
 * The JA4s the committed record names for Chrome's target: a fresh and a resumed hello, and the
 * WebSocket's fresh HTTP/1.1 hello without ALPS.
 */
const chromeJa4 = new Set([
  ...expected.client["document.ja4"],
  ...expected.client["resumed.ja4"],
  ...expected.client["websocket.ja4"],
]);

describe.skipIf(library === undefined)("termsg's web client against the fingerprint front", () => {
  let cert: ProofCert;
  const runs: RunRecord[] = [];
  const rejected: string[] = [];

  beforeAll(async () => {
    cert = await proofCert(tmpdir());
    for (let run = 0; run < RUNS; run += 1) {
      const front = await startFront({
        key: cert.key,
        cert: cert.cert,
        route: proofRoute,
        accept: (hello) => chromeJa4.has(hello.ja4),
      });
      try {
        const zstd = await termsgRun(
          front,
          { library: library ?? "", caFile: cert.certFile, log: join(cert.dir, "helper.log") },
          storedCapture(expected.browser),
        );
        runs.push(runRecord(front, zstd));
        rejected.push(...front.rejected.map((hello) => hello.ja4));
      } finally {
        await front.stop();
      }
    }
  }, 120_000);

  afterAll(async () => {
    await cert.remove();
  });

  test("passes the Chrome-only front and equals the committed expected-client record", () => {
    const { client } = expected;
    const summary = summarize(runs);
    const stable = (record: Readonly<Record<string, readonly string[]>>) =>
      Object.fromEntries(Object.entries(record).filter(([key]) => !key.endsWith("extensionOrder")));

    expect(rejected).toEqual([]);
    expect(stable(summary)).toEqual(stable(client));
  });

  test("sends Aside's header values per request kind, driven by what the login's capture read in Aside", () => {
    expect(valueDifferences(expected.aside, summarize(runs))).toEqual([]);
  });

  test(`shuffles its extension order over ${RUNS} fresh connections`, () => {
    expect(Number(summarize(runs)["document.extensionOrder"]?.[0])).toBeGreaterThan(1);
  });
});

describe("the value comparison", () => {
  const kind = (values: Record<string, string>) => [JSON.stringify(values)];
  const aside = {
    "document.values": kind({ accept: "a", "accept-language": "ko" }),
    "graphql.values": kind({ accept: "*/*" }),
  };
  const known = { document: ["viewport-width"], graphql: [] };

  test("names every value that differs, or that only one client sent, outside the known list", () => {
    const termsg = {
      "document.values": kind({ accept: "b", "accept-language": "ko", "viewport-width": "1" }),
      "graphql.values": kind({}),
    };
    expect(valueDifferences(aside, termsg, known)).toEqual([
      "document accept: Aside a / termsg b",
      "graphql accept: Aside */* / termsg (none)",
    ]);
  });

  test("finds nothing when every value is equal, and fails a kind one client never recorded", () => {
    expect(valueDifferences(aside, aside, known)).toEqual([]);
    expect(valueDifferences(aside, { "document.values": aside["document.values"] }, known)).toEqual(
      ["graphql: not recorded for both clients"],
    );
  });
});

describe("the fingerprint front's TLS mock", () => {
  let cert: ProofCert;
  let front: Front;

  beforeAll(async () => {
    cert = await proofCert(tmpdir());
    front = await startFront({
      key: cert.key,
      cert: cert.cert,
      route: proofRoute,
      accept: (hello) => chromeJa4.has(hello.ja4),
    });
  });

  afterAll(async () => {
    await front.stop();
    await cert.remove();
  });

  test("closes a non-Chrome ClientHello before any TLS answer", async () => {
    const outcome = Promise.withResolvers<string>();
    const socket = connect({
      host: "127.0.0.1",
      port: front.port,
      servername: PROOF_HOST,
      ALPNProtocols: ["h2", "http/1.1"],
      rejectUnauthorized: false,
    });
    socket.on("secureConnect", () => outcome.resolve("handshake"));
    socket.on("error", () => outcome.resolve("refused"));
    socket.on("close", () => outcome.resolve("refused"));

    expect(await outcome.promise).toBe("refused");
    expect(front.rejected.length).toBe(1);
    expect(chromeJa4.has(front.rejected[0]?.ja4 ?? "")).toBe(false);
    expect(front.connections).toEqual([]);
  });
});
