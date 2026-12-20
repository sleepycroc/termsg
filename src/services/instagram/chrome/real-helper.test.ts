import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { helperClient, type HelperClient } from "./client.ts";
import { STREAM_CREDIT } from "./engine.ts";
import {
  encodeFrame,
  frameReader,
  FROM_HELPER,
  jsonPayload,
  TO_HELPER,
  u32Payload,
} from "./ipc.ts";
import { localH2, realLibrary, type LocalH2 } from "./local-h2.test-support.ts";
import { REAL_CLOCK, spawnHelper } from "./net.ts";
import { chromeFetch } from "./web-fetch.ts";

const library = await realLibrary();
const ZSTD_TEXT = "a zstd body that curl decodes ".repeat(200);
const BIG = Buffer.alloc(3 * 1024 * 1024, 7);

const document = (origin: string, path = "/direct/inbox/", cookie = "a=1") =>
  new Request(`${origin}${path}`, {
    redirect: "manual",
    headers: {
      "user-agent": "Mozilla/5.0 Chrome/159.0.0.0",
      cookie,
      accept: "text/html",
      "sec-fetch-dest": "document",
      "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none",
    },
  });
const graphql = (origin: string) =>
  new Request(`${origin}/api/graphql`, {
    method: "POST",
    redirect: "manual",
    body: "doc_id=1",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-csrftoken": "t",
      "sec-fetch-mode": "cors",
      "sec-fetch-dest": "empty",
    },
  });

describe.skipIf(library === undefined)("the real helper against a local HTTP/2 server", () => {
  let server: LocalH2;
  let client: HelperClient;
  let fetcher: (request: Request) => Promise<Response>;

  beforeAll(async () => {
    server = await localH2((request, response) => {
      if (request.url === "/zstd") {
        response.writeHead(200, { "content-encoding": "zstd", "content-type": "text/plain" });
        response.end(Bun.zstdCompressSync(ZSTD_TEXT));
      } else if (request.url === "/cookies") {
        response.writeHead(200, { "set-cookie": ["a=1; Path=/", "b=2; Path=/; Secure"] });
        response.end("ok");
      } else if (request.url === "/big") {
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(BIG);
      } else if (request.url === "/moved") {
        response.writeHead(302, { location: "/elsewhere/" });
        response.end();
      } else {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(`${request.method} ${request.url}`);
      }
    });
    const log = join(server.dir, "helper.log");
    client = helperClient({
      spawn: () => spawnHelper(library ?? "", log, server.caFile),
      clock: REAL_CLOCK,
    });
    fetcher = chromeFetch(client, "chrome154");
  });

  afterAll(async () => {
    await client.close();
    await server.stop();
  });

  test("a document and a GraphQL request share one HTTP/2 connection, in template order", async () => {
    const [page, api] = await Promise.all([
      fetcher(document(server.origin, "/direct/inbox/", "a=1; b=2")),
      fetcher(graphql(server.origin)),
    ]);

    expect([await page.text(), await api.text()]).toEqual([
      "GET /direct/inbox/",
      "POST /api/graphql",
    ]);
    expect(server.sessions()).toBe(1);
    expect(server.seen.map((r) => r.httpVersion)).toEqual(["2.0", "2.0"]);
    const nav = server.seen.find((r) => r.method === "GET");
    const cors = server.seen.find((r) => r.method === "POST");
    expect(nav?.names).toEqual([
      ":method",
      ":authority",
      ":scheme",
      ":path",
      "user-agent",
      "accept",
      "sec-fetch-site",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "accept-encoding",
      "cookie",
      "cookie",
      "priority",
    ]);
    expect(cors?.names.slice(4)).toEqual([
      "content-length",
      "content-type",
      "x-csrftoken",
      "sec-fetch-mode",
      "sec-fetch-dest",
      "accept-encoding",
      "priority",
    ]);
    expect(cors?.body).toBe("doc_id=1");
  });

  test("a zstd body arrives decoded, without its encoding headers", async () => {
    const response = await fetcher(document(server.origin, "/zstd"));

    expect(await response.text()).toBe(ZSTD_TEXT);
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
  });

  test("a body three times the stream credit arrives whole: the transfer pauses and resumes", async () => {
    const response = await fetcher(document(server.origin, "/big"));

    expect(Buffer.from(await response.arrayBuffer()).equals(BIG)).toBe(true);
  });

  test("every Set-Cookie of an answer survives", async () => {
    const response = await fetcher(document(server.origin, "/cookies"));

    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/; Secure"]);
  });

  test("a redirect comes back as the 3xx; redirect: follow is refused", async () => {
    const moved = new Request(`${server.origin}/moved`, {
      redirect: "manual",
      headers: { "sec-fetch-mode": "navigate" },
    });
    const response = await fetcher(moved);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/elsewhere/");

    const follow = new Request(`${server.origin}/moved`, {
      headers: { "sec-fetch-mode": "navigate" },
    });
    expect(fetcher(follow)).rejects.toThrow('the Chrome network needs redirect: "manual"');
  });

  test("a request body over 1 MiB is refused before it is sent", async () => {
    const before = server.seen.length;
    const big = new Request(`${server.origin}/api/graphql`, {
      method: "POST",
      redirect: "manual",
      body: new Uint8Array(1024 * 1024 + 1),
      headers: { "sec-fetch-mode": "cors" },
    });

    expect(fetcher(big)).rejects.toThrow("over 1 MiB");
    expect(server.seen.length).toBe(before);
  });
});

describe.skipIf(library === undefined)("the real helper process", () => {
  test("stops sending at its 1 MiB credit and goes on only after CREDIT", async () => {
    const server = await localH2((_request, response) => response.end(BIG));
    const helper = spawnHelper(library ?? "", join(server.dir, "helper.log"), server.caFile);
    const head = {
      method: "GET",
      url: `${server.origin}/big`,
      headers: [["sec-fetch-mode", "navigate"]],
      target: "chrome154",
      bodyLength: 0,
    };
    helper.write(encodeFrame(TO_HELPER.req, 1, jsonPayload(head)));
    const read = frameReader();
    const ping = () => helper.write(encodeFrame(TO_HELPER.ping, 0));
    let received = 0;
    let pongs = 0;
    let phase: "fill" | "probe" | "drain" = "fill";
    let ended = false;
    let held = { received: 0, ended: false };
    for await (const chunk of helper.output) {
      for (const frame of read(chunk)) {
        if (frame.type === FROM_HELPER.resChunk) received += frame.payload.length;
        if (frame.type === FROM_HELPER.resEnd) ended = true;
        if (frame.type !== FROM_HELPER.pong || phase !== "probe") continue;
        // Each PING is answered between two steps of the loop: ten answers span ten steps.
        pongs += 1;
        if (pongs < 10) ping();
        else {
          held = { received, ended };
          phase = "drain";
          helper.write(encodeFrame(TO_HELPER.credit, 1, u32Payload(BIG.length)));
        }
      }
      if (phase === "fill" && received >= STREAM_CREDIT) {
        phase = "probe";
        ping();
      }
      if (phase === "drain" && ended) break;
    }
    helper.end();
    await helper.exited;
    await server.stop();

    // Nothing was credited before, so the helper stayed past its credit by one write at most.
    expect(held.ended).toBe(false);
    expect(held.received).toBeLessThanOrEqual(STREAM_CREDIT + 64 * 1024);
    expect(received).toBe(BIG.length);
  });

  test("exits on stdin EOF", async () => {
    const helper = spawnHelper(library ?? "", "/dev/null");
    helper.end();

    expect(await helper.exited).toBe(0);
  });
});
