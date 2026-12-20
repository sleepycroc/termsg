import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createSecureServer, type Http2ServerRequest, type Http2ServerResponse } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface SeenRequest {
  readonly method: string;
  readonly path: string;
  readonly httpVersion: string;
  /** Header names as received, pseudo-headers included, in wire order. */
  readonly names: readonly string[];
  readonly session: number;
  readonly body: string;
}

export interface LocalH2 {
  readonly origin: string;
  /** The server's self-signed certificate, which the helper trusts through `CAINFO`. */
  readonly caFile: string;
  readonly dir: string;
  readonly seen: SeenRequest[];
  sessions(): number;
  stop(): Promise<void>;
}

export type Route = (request: Http2ServerRequest, response: Http2ServerResponse) => void;

/** A throwaway self-signed certificate for 127.0.0.1 in a new temporary directory. */
export async function testCertificate(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  const caFile = join(dir, "cert.pem");
  const keyFile = join(dir, "key.pem");
  const ssl = Bun.spawn(
    ["openssl", "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"]
      .concat([
        "-nodes",
        "-keyout",
        keyFile,
        "-out",
        caFile,
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
      ])
      .concat(["-addext", "subjectAltName=IP:127.0.0.1"]),
    { env: process.env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
  );
  if ((await ssl.exited) !== 0) throw new Error("openssl could not make the test certificate");
  return { dir, caFile, key: await readFile(keyFile), cert: await readFile(caFile) };
}

/** A TLS HTTP/2 server on 127.0.0.1 with a throwaway certificate, recording every request. */
export async function localH2(route: Route): Promise<LocalH2> {
  const { dir, caFile, key, cert } = await testCertificate("termsg-h2-");
  const server = createSecureServer({ key, cert });
  const sessions: object[] = [];
  const seen: SeenRequest[] = [];
  server.on("session", (session) => sessions.push(session));
  server.on("request", (request, response) => {
    const names = request.rawHeaders.filter((_, index) => index % 2 === 0);
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      seen.push({
        method: request.method,
        path: request.url,
        httpVersion: request.httpVersion,
        names: names.map((name) => name.toLowerCase()),
        session: sessions.indexOf(request.stream.session ?? {}),
        body: Buffer.concat(chunks).toString(),
      });
      route(request, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    origin: `https://127.0.0.1:${port}`,
    caFile,
    dir,
    seen,
    sessions: () => sessions.length,
    async stop() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export { realLibrary } from "./real-library.test-support.ts";
