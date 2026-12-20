import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { upgradeHeaders } from "../realtime/connection.ts";
import type { SocketEvents } from "../realtime/socket.ts";
import { helperClient, type HelperClient } from "./client.ts";
import { realLibrary } from "./local-h2.test-support.ts";
import { localWss, OP, type LocalWss } from "./local-wss.test-support.ts";
import { REAL_CLOCK, spawnHelper } from "./net.ts";
import { upgradeOrder, WEBSOCKET_TEMPLATE } from "./templates.ts";

const library = await realLibrary();
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/159.0.0.0 Safari/537.36";
const text = (value: string) => new TextEncoder().encode(value);

function recorder() {
  const messages: Uint8Array[] = [];
  const waiting: { index: number; resolve(message: Uint8Array): void }[] = [];
  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  const events: SocketEvents = {
    open: () => opened.resolve(),
    message(data) {
      messages.push(new Uint8Array(data));
      for (const due of waiting.filter((entry) => entry.index < messages.length)) {
        waiting.splice(waiting.indexOf(due), 1);
        due.resolve(messages[due.index] ?? new Uint8Array());
      }
    },
    error: () => undefined,
    close: (code, reason) => closed.resolve({ code, reason }),
  };
  const message = (index: number) =>
    index < messages.length
      ? Promise.resolve(messages[index] ?? new Uint8Array())
      : new Promise<Uint8Array>((resolve) => waiting.push({ index, resolve }));
  return { events, messages, message, opened: opened.promise, closed: closed.promise };
}

const headFor = (url: string) => {
  const setup = {
    url,
    cookie: "a=1; b=2",
    userAgent: UA,
    acceptLanguage: "en-US,en;q=0.9",
    page: { appId: "1", viewerFbid: "2", deviceId: "3" },
    seqId: 0n,
    seqAtMs: 0,
    retries: 0,
  };
  return { url, ...upgradeOrder(upgradeHeaders(setup)), target: "chrome154" };
};

/** Runs the probe; the server pushes one binary message once it accepted the probe's socket. */
async function probe(server: LocalWss, mode: "remove" | "keep") {
  const at = server.accepted();
  const args = [library ?? "", `${server.url}/probe`, server.caFile, mode];
  const proc = Bun.spawn(
    [process.execPath, join(import.meta.dir, "ws-probe.test-support.ts"), ...args],
    {
      env: process.env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  (await server.connection(at)).frame(OP.binary, text("hi"));
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`the probe exited with ${code}: ${err}`);
  return JSON.parse(out);
}

/** Opens a socket through the helper and waits for both ends: the upgrade and the accept. */
async function open(client: HelperClient, server: LocalWss, path: string) {
  const r = recorder();
  const at = server.accepted();
  const socket = client.socket(headFor(`${server.url}${path}`), r.events);
  await r.opened;
  return { r, socket, connection: await server.connection(at) };
}

describe.skipIf(library === undefined)("the real helper's WebSocket against a local server", () => {
  let server: LocalWss;
  let client: HelperClient;

  beforeAll(async () => {
    server = await localWss();
    client = helperClient({
      spawn: () =>
        spawnHelper(library ?? "", join(server.caFile, "..", "helper.log"), server.caFile),
      clock: REAL_CLOCK,
    });
  });
  afterAll(async () => {
    await client.close();
    await server.stop();
  });
  test("the upgrade goes out over HTTP/1.1 in Chrome's order and casing, offering permessage-deflate last", async () => {
    const { socket } = await open(client, server, "/order?x=1");
    socket.close(1000);

    expect(server.upgrades.filter((u) => u.path === "/order?x=1")).toEqual([
      { path: "/order?x=1", alpn: "http/1.1", names: [...WEBSOCKET_TEMPLATE] },
    ]);
  });

  test("after the upgrade the handle stays live: a push arrives unasked, and a send reaches the server", async () => {
    const { r, socket, connection } = await open(client, server, "/live");
    connection.frame(OP.binary, text("pushed"));
    expect(new TextDecoder().decode(await r.message(0))).toBe("pushed");

    socket.send(text("from termsg"));
    expect(new TextDecoder().decode(await connection.message(0))).toBe("from termsg");
    socket.close(1000);
  });

  test("with permessage-deflate agreed, a large compressed message arrives whole and termsg's send goes out compressed", async () => {
    const { r, socket, connection } = await open(client, server, "/deflate");
    const big = Buffer.from(Array.from({ length: 1024 * 1024 }, (_, i) => (i * 7919) % 251));
    connection.frame(OP.binary, big);
    connection.frame(OP.binary, text("after"));

    expect(new TextDecoder().decode(await r.message(1))).toBe("after");
    expect(connection.deflate).toBe(true);
    expect(r.messages).toHaveLength(2);
    expect(Buffer.from(r.messages[0] ?? new Uint8Array()).equals(big)).toBe(true);
    socket.send(text("from termsg, compressed"));
    expect(new TextDecoder().decode(await connection.message(0))).toBe("from termsg, compressed");
    expect(connection.compressed()).toBe(1);
    socket.close(1000);
  });

  test("a server that declines permessage-deflate gets plain frames both ways", async () => {
    const { r, socket, connection } = await open(client, server, "/plain");
    connection.frame(OP.binary, text("plain"));
    expect(new TextDecoder().decode(await r.message(0))).toBe("plain");
    socket.send(text("plain back"));

    expect(new TextDecoder().decode(await connection.message(0))).toBe("plain back");
    expect([connection.deflate, connection.compressed()]).toEqual([false, 0]);
    socket.close(1000);
  });

  test("fragments are reassembled around a ping, a large message spans reads, and text is dropped", async () => {
    const { r, socket, connection } = await open(client, server, "/frames");
    const big = Buffer.from(Array.from({ length: 300_000 }, (_, i) => i % 253));
    connection.frame(OP.text, text("dropped"));
    connection.frame(OP.binary, text("ab"), false);
    connection.frame(OP.ping, text("p"));
    connection.frame(OP.cont, text("cd"), false);
    connection.frame(OP.cont, text("ef"));
    connection.frame(OP.binary, big);
    connection.frame(OP.binary, text("end"));

    expect(new TextDecoder().decode(await r.message(2))).toBe("end");
    expect(new TextDecoder().decode(r.messages[0])).toBe("abcdef");
    expect(Buffer.from(r.messages[1] ?? new Uint8Array()).equals(big)).toBe(true);
    expect(r.messages).toHaveLength(3);
    socket.close(1000);
  });

  test("a send larger than one write reaches the server whole", async () => {
    const { socket, connection } = await open(client, server, "/big-send");
    const big = new Uint8Array(Array.from({ length: 3 * 1024 * 1024 }, (_, i) => (i * 7) % 256));
    socket.send(big);

    expect(Buffer.from(await connection.message(0)).equals(Buffer.from(big))).toBe(true);
    socket.close(1000);
  });

  test("close codes round-trip: the server's 4003 arrives with its reason, and termsg's code reaches the server", async () => {
    const peer = await open(client, server, "/peer-close");
    peer.connection.close(4003, "unauthorized");
    expect(await peer.r.closed).toEqual({ code: 4003, reason: "unauthorized" });

    const { socket, connection } = await open(client, server, "/own-close");
    socket.close(4000);
    expect(await connection.closed).toEqual({ code: 4000, reason: "" });
  });

  test("an answer other than 101 ends the socket with 1006 and the status", async () => {
    const r = recorder();
    client.socket(headFor(`${server.url}/refuse`), r.events);

    expect(await r.closed).toEqual({ code: 1006, reason: "upgrade HTTP 403" });
  });

  test("a handle removed from the multi no longer works, which is why the helper keeps it there", async () => {
    expect(await probe(server, "remove")).toMatchObject({ upgrade: 0, recv: 43, send: 1 });
    expect(await probe(server, "keep")).toMatchObject({
      upgrade: 0,
      recv: 0,
      binary: true,
      data: "hi",
      send: 0,
    });
  });
});
