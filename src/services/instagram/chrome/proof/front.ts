import { createHash } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer as createH2cServer } from "node:http2";
import { connect, createServer as createNetServer, type Server, type Socket } from "node:net";
import { createServer as createTlsServer, type TLSSocket } from "node:tls";
import { parseClientHello, type Hello } from "./client-hello.ts";
import { h2Opening, type H2Opening } from "./h2-frames.ts";

/**
 * One request as the front saw it: its names in wire order, and the values of the non-secret names
 * only (#97 H3), for comparison; no cookie, token or form value is ever kept.
 */
export interface SeenRequest {
  readonly connection: number;
  /** The HTTP/2 stream id; 0 over HTTP/1.1. */
  readonly stream: number;
  readonly method: string;
  readonly path: string;
  readonly names: readonly string[];
  /** Lowercased `VALUE_NAMES` the request sent, with their values. */
  readonly values: Readonly<Record<string, string>>;
}

/** The only header names whose values the front keeps: none of them carries a secret. */
export const VALUE_NAMES: readonly string[] = [
  "accept",
  "accept-encoding",
  "accept-language",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-ch-prefers-color-scheme",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-user",
  "sec-fetch-dest",
  "priority",
  "upgrade-insecure-requests",
  "user-agent",
  "dpr",
  "viewport-width",
];

export interface SeenConnection {
  readonly id: number;
  readonly hello: Hello;
  alpn: string;
  h2: H2Opening | undefined;
}

export interface Answer {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[]>>;
  readonly body: string | Uint8Array;
}

export interface Front {
  readonly port: number;
  readonly connections: readonly SeenConnection[];
  readonly requests: readonly SeenRequest[];
  /** WebSocket upgrades, names with the client's casing. */
  readonly upgrades: readonly SeenRequest[];
  /** The ClientHellos `accept` turned away; their connections were closed before any TLS answer. */
  readonly rejected: readonly Hello[];
  /** Closes every open client connection, so the next request has to connect again. */
  drop(): void;
  stop(): Promise<void>;
}

export interface FrontOptions {
  readonly key: string;
  readonly cert: string;
  readonly route: (method: string, path: string) => Answer;
  /** Which ClientHellos may go on to the TLS server; every one by default. */
  readonly accept?: (hello: Hello) => boolean;
}

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
};

const close = (server: Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
  });

const namesOf = (raw: readonly string[]) => raw.filter((_, index) => index % 2 === 0);
const valuesOf = (raw: readonly string[]): Record<string, string> =>
  Object.fromEntries(
    raw.flatMap((name, index): [string, string][] => {
      const lower = name.toLowerCase();
      const value = raw[index + 1];
      return index % 2 === 0 && VALUE_NAMES.includes(lower) && value !== undefined
        ? [[lower, value]]
        : [];
    }),
  );

/**
 * A fingerprinting TLS front on 127.0.0.1 (#88 D13). A raw `net.Server` reads each ClientHello
 * before any TLS answer and closes the connection when `accept` refuses it; otherwise the bytes go
 * through to a TLS server (h2 or http/1.1 by ALPN) whose decrypted h2 frames are read for Akamai's
 * fingerprint, then on to a plain HTTP/2 or HTTP/1.1 server that answers and lists header names.
 * Connections are matched across the hops by their local ports.
 */
export async function startFront(options: FrontOptions): Promise<Front> {
  const connections: SeenConnection[] = [];
  const requests: SeenRequest[] = [];
  const upgrades: SeenRequest[] = [];
  const rejected: Hello[] = [];
  const sockets = new Set<Socket>();
  const byFrontPort = new Map<number, SeenConnection>();
  const byInnerPort = new Map<number, SeenConnection>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
  };
  const answer = (method: string, path: string, write: (a: Answer) => void) =>
    write(options.route(method, path));

  const h2c = createH2cServer();
  h2c.on("request", (request, response) => {
    const seen = byInnerPort.get(request.socket.remotePort ?? -1);
    const method = request.method;
    const path = request.url;
    requests.push({
      connection: seen?.id ?? -1,
      stream: request.stream.id ?? 0,
      method,
      path,
      names: namesOf(request.rawHeaders),
      values: valuesOf(request.rawHeaders),
    });
    request.resume();
    request.on("end", () =>
      answer(method, path, (a) => {
        response.writeHead(a.status, a.headers);
        response.end(a.body);
      }),
    );
  });
  const h1 = createHttpServer((request, response) => {
    answer(request.method ?? "GET", request.url ?? "/", (a) => {
      response.writeHead(a.status, a.headers);
      response.end(a.body);
    });
  });
  h1.on("upgrade", (request: IncomingMessage, socket: Socket) => {
    track(socket);
    const seen = byInnerPort.get(socket.remotePort ?? -1);
    const key = request.headers["sec-websocket-key"] ?? "";
    upgrades.push({
      connection: seen?.id ?? -1,
      stream: 0,
      method: request.method ?? "GET",
      path: request.url ?? "/",
      names: namesOf(request.rawHeaders),
      values: valuesOf(request.rawHeaders),
    });
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
  });
  const [h2cPort, h1Port] = await Promise.all([listen(h2c), listen(h1)]);

  const tls = createTlsServer(
    { key: options.key, cert: options.cert, ALPNProtocols: ["h2", "http/1.1"] },
    (secure: TLSSocket) => {
      track(secure);
      const seen = byFrontPort.get(secure.remotePort ?? -1);
      const alpn = secure.alpnProtocol === "h2" ? "h2" : "http/1.1";
      if (seen !== undefined) seen.alpn = alpn;
      const opening = alpn === "h2" ? h2Opening() : undefined;
      const inner = connect(alpn === "h2" ? h2cPort : h1Port, "127.0.0.1");
      track(inner);
      inner.on("connect", () => {
        if (seen !== undefined) byInnerPort.set(inner.localPort ?? -1, seen);
      });
      secure.on("data", (chunk: Buffer) => {
        opening?.feed(chunk);
        if (seen !== undefined && opening !== undefined) seen.h2 = opening.result();
        inner.write(chunk);
      });
      inner.on("data", (chunk: Buffer) => secure.write(chunk));
      secure.on("close", () => inner.destroy());
      inner.on("close", () => secure.destroy());
    },
  );
  const tlsPort = await listen(tls);

  const front = createNetServer((client) => {
    track(client);
    let bytes = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      bytes = Buffer.concat([bytes, chunk]);
      let hello: Hello | undefined;
      try {
        hello = parseClientHello(bytes);
      } catch {
        client.destroy();
        return;
      }
      if (hello === undefined) return;
      client.off("data", onData);
      if (options.accept !== undefined && !options.accept(hello)) {
        rejected.push(hello);
        client.destroy();
        return;
      }
      const seen: SeenConnection = { id: connections.length, hello, alpn: "", h2: undefined };
      connections.push(seen);
      const upstream = connect(tlsPort, "127.0.0.1");
      track(upstream);
      upstream.on("connect", () => {
        byFrontPort.set(upstream.localPort ?? -1, seen);
        upstream.write(bytes);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      client.on("close", () => upstream.destroy());
      upstream.on("close", () => client.destroy());
    };
    client.on("data", onData);
  });
  const port = await listen(front);

  return {
    port,
    connections,
    requests,
    upgrades,
    rejected,
    drop() {
      for (const socket of sockets) socket.destroy();
    },
    async stop() {
      for (const socket of sockets) socket.destroy();
      await Promise.all([close(front), close(tls), close(h1), close(h2c)]);
    },
  };
}
