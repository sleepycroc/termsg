import type { Front, SeenConnection, SeenRequest } from "./front.ts";
import { akamai } from "./h2-frames.ts";

/** One request kind of one run: its connection's TLS and HTTP/2 facts and its header names. */
export interface KindRecord {
  readonly ja4: string;
  readonly ja3n: string;
  readonly alps: string;
  readonly alpn: string;
  readonly extensionOrder: string;
  /** Akamai's string; empty for an HTTP/1.1 connection. */
  readonly akamai: string;
  readonly headersPriority: string;
  /** Header names after the pseudo-headers, in wire order, a split cookie once per field. */
  readonly names: readonly string[];
}

export interface RunRecord {
  readonly document: KindRecord;
  readonly graphql: KindRecord;
  /** Absent for termsg until PR-C gives it the helper's WebSocket. */
  readonly websocket: KindRecord | undefined;
  /** The request after a dropped connection, on a connection that may resume the TLS session. */
  readonly resumed: KindRecord;
  /** Whether the document and the GraphQL request shared one connection. */
  readonly sameConnection: boolean;
  readonly cookieFields: number;
  readonly zstd: boolean;
  /** Whether the connection after a dropped one offered a pre-shared key. */
  readonly resumedPsk: boolean;
}

/** The paths a proof run requests; the front answers each the same way for every client. */
export const PROOF_PATH = {
  start: "/start",
  document: "/direct/inbox/",
  graphql: "/api/graphql",
  zstd: "/zstd",
  resume: "/resume",
  socket: "/ws",
} as const;

export const ZSTD_TEXT = "a zstd body the client decodes ".repeat(64);

const kindOf = (
  connection: SeenConnection | undefined,
  request: SeenRequest | undefined,
): KindRecord => {
  if (connection === undefined || request === undefined) {
    throw new Error("the proof run is missing a request or its connection");
  }
  const { hello, h2 } = connection;
  return {
    ja4: hello.ja4,
    ja3n: hello.ja3n,
    alps: hello.alps,
    alpn: connection.alpn,
    extensionOrder: hello.extensionOrder.join(","),
    akamai: h2 === undefined ? "" : akamai(h2, request.names),
    headersPriority:
      h2 === undefined
        ? ""
        : (h2.headersPriority.find(([stream]) => stream === request.stream)?.[1] ?? "unseen"),
    names: request.names.filter((name) => !name.startsWith(":")),
  };
};

/** What the front saw of one run, by request kind. */
export function runRecord(front: Front, zstd: boolean): RunRecord {
  const find = (method: string, path: string) =>
    front.requests.find((r) => r.method === method && r.path === path);
  const document = find("GET", PROOF_PATH.document);
  const graphql = find("POST", PROOF_PATH.graphql);
  const resume = find("GET", PROOF_PATH.resume);
  const socket = front.upgrades[0];
  const connection = (request: SeenRequest | undefined) =>
    front.connections.find((c) => c.id === request?.connection);
  return {
    document: kindOf(connection(document), document),
    graphql: kindOf(connection(graphql), graphql),
    websocket: socket === undefined ? undefined : kindOf(connection(socket), socket),
    resumed: kindOf(connection(resume), resume),
    sameConnection: document !== undefined && document.connection === graphql?.connection,
    cookieFields: document?.names.filter((name) => name === "cookie").length ?? 0,
    zstd,
    resumedPsk: connection(resume)?.hello.psk ?? false,
  };
}

/** Every distinct value a field took over the runs, in first-seen order. */
export type Summary = Readonly<Record<string, readonly string[]>>;

const KIND_FIELDS = ["ja4", "ja3n", "alps", "alpn", "akamai", "headersPriority", "names"] as const;

/** The runs folded into distinct values per `kind.field`, plus how many extension orders came. */
export function summarize(runs: readonly RunRecord[]): Summary {
  const out = new Map<string, Set<string>>();
  const add = (key: string, value: string) => out.set(key, (out.get(key) ?? new Set()).add(value));
  for (const run of runs) {
    for (const kind of ["document", "graphql", "websocket", "resumed"] as const) {
      const record = run[kind];
      if (record === undefined) continue;
      for (const field of KIND_FIELDS) {
        const value = record[field];
        add(`${kind}.${field}`, typeof value === "string" ? value : value.join(","));
      }
      add(`${kind}.extensionOrder`, record.extensionOrder);
    }
    add("sameConnection", String(run.sameConnection));
    add("cookieFields", String(run.cookieFields));
    add("zstd", String(run.zstd));
    add("resumedPsk", String(run.resumedPsk));
  }
  return Object.fromEntries(
    [...out].map(([key, values]): [string, string[]] =>
      key.endsWith(".extensionOrder") ? [key, [String(values.size)]] : [key, [...values]],
    ),
  );
}
