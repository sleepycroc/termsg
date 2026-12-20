import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer, type TLSSocket } from "node:tls";
import { testCertificate } from "./local-h2.test-support.ts";

/** One upgrade request as it arrived: header names in wire order and casing, and the ALPN. */
export interface SeenUpgrade {
  readonly path: string;
  readonly alpn: string;
  readonly names: readonly string[];
}

export const OP = { cont: 0, text: 1, binary: 2, close: 8, ping: 9 } as const;

/** One accepted WebSocket: what the client sent, and frames the test writes by hand. */
export interface WssConnection {
  readonly messages: Uint8Array[];
  message(index: number): Promise<Uint8Array>;
  readonly closed: Promise<{ readonly code: number; readonly reason: string }>;
  frame(opcode: number, payload: Uint8Array, fin?: boolean): void;
  close(code: number, reason: string): void;
}

export interface LocalWss {
  readonly url: string;
  readonly caFile: string;
  readonly upgrades: SeenUpgrade[];
  /** How many WebSockets were accepted so far; the next one gets this index. */
  accepted(): number;
  connection(index: number): Promise<WssConnection>;
  stop(): Promise<void>;
}

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A server frame: never masked, with the 16- or 64-bit length forms. */
function encode(opcode: number, payload: Uint8Array, fin: boolean): Buffer {
  const first = (fin ? 0x80 : 0) | opcode;
  const n = payload.length;
  const head =
    n < 126
      ? Buffer.from([first, n])
      : n < 65536
        ? Buffer.from([first, 126, n >> 8, n & 0xff])
        : Buffer.concat([
            Buffer.from([first, 127]),
            Buffer.from(new BigUint64Array([BigInt(n)]).buffer).reverse(),
          ]);
  return Buffer.concat([head, payload]);
}

/** Client frames (always masked) out of `buffer`; returns what is left over. */
function decode(
  buffer: Buffer,
  each: (opcode: number, fin: boolean, payload: Buffer) => void,
): Buffer {
  let at = 0;
  for (;;) {
    if (buffer.length - at < 2) break;
    const fin = ((buffer[at] ?? 0) & 0x80) !== 0;
    const opcode = (buffer[at] ?? 0) & 0x0f;
    let length = (buffer[at + 1] ?? 0) & 0x7f;
    let offset = at + 2;
    if (length === 126) {
      length = buffer.readUInt16BE(offset);
      offset += 2;
    } else if (length === 127) {
      length = Number(buffer.readBigUInt64BE(offset));
      offset += 8;
    }
    if (buffer.length < offset + 4 + length) break;
    const mask = buffer.subarray(offset, offset + 4);
    const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
    for (let i = 0; i < payload.length; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
    each(opcode, fin, payload);
    at = offset + 4 + length;
  }
  return buffer.subarray(at);
}

function accept(socket: TLSSocket): WssConnection {
  const messages: Uint8Array[] = [];
  const waiting: { index: number; resolve(message: Uint8Array): void }[] = [];
  const closed = Promise.withResolvers<{ code: number; reason: string }>();
  let parts: Buffer[] = [];
  let pending: Buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = decode(Buffer.concat([pending, chunk]), (opcode, fin, payload) => {
      if (opcode === OP.close) {
        const code = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
        closed.resolve({ code, reason: payload.subarray(2).toString() });
        return;
      }
      if (opcode !== OP.binary && opcode !== OP.cont) return;
      parts.push(payload);
      if (!fin) return;
      messages.push(new Uint8Array(Buffer.concat(parts)));
      parts = [];
      for (const due of waiting.filter((entry) => entry.index < messages.length)) {
        waiting.splice(waiting.indexOf(due), 1);
        due.resolve(messages[due.index] ?? new Uint8Array());
      }
    });
  });
  return {
    messages,
    message: (index) =>
      index < messages.length
        ? Promise.resolve(messages[index] ?? new Uint8Array())
        : new Promise((resolve) => waiting.push({ index, resolve })),
    closed: closed.promise,
    frame: (opcode, payload, fin = true) => void socket.write(encode(opcode, payload, fin)),
    close(code, reason) {
      const payload = Buffer.concat([Buffer.from([code >> 8, code & 0xff]), Buffer.from(reason)]);
      socket.end(encode(OP.close, payload, true));
    },
  };
}

/**
 * A WebSocket server over TLS (HTTP/1.1 only) on 127.0.0.1 with a throwaway certificate, written
 * by hand so a test sees the raw upgrade and controls every frame. `/refuse` answers 403.
 */
export async function localWss(): Promise<LocalWss> {
  const { dir, caFile, key, cert } = await testCertificate("termsg-wss-");
  const upgrades: SeenUpgrade[] = [];
  const connections: WssConnection[] = [];
  const waiting: { index: number; resolve(c: WssConnection): void }[] = [];
  const sockets = new Set<TLSSocket>();
  const server = createServer({ key, cert, ALPNProtocols: ["http/1.1"] }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => sockets.delete(socket));
    let head = "";
    const onHead = (chunk: Buffer) => {
      head += chunk.toString("latin1");
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onHead);
      const [line = "", ...lines] = head.slice(0, end).split("\r\n");
      const path = line.split(" ")[1] ?? "";
      upgrades.push({
        path,
        alpn: String(socket.alpnProtocol),
        names: lines.map((l) => l.slice(0, l.indexOf(":"))),
      });
      if (path.startsWith("/refuse")) {
        socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const nonce = lines.find((l) => /^sec-websocket-key:/i.test(l))?.split(":")[1] ?? "";
      const digest = createHash("sha1").update(`${nonce.trim()}${GUID}`).digest("base64");
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${digest}\r\n\r\n`,
      );
      const connection = accept(socket);
      connections.push(connection);
      for (const due of waiting.filter((entry) => entry.index < connections.length)) {
        waiting.splice(waiting.indexOf(due), 1);
        due.resolve(connection);
      }
      const rest = Buffer.from(head.slice(end + 4), "latin1");
      if (rest.length > 0) socket.emit("data", rest);
    };
    socket.on("data", onHead);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `wss://127.0.0.1:${port}`,
    caFile,
    upgrades,
    accepted: () => connections.length,
    connection: (index) => {
      const ready = connections[index];
      if (ready !== undefined) return Promise.resolve(ready);
      return new Promise((resolve) => waiting.push({ index, resolve }));
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
