import type { Front, SeenConnection, SeenRequest } from "./front.ts";

/**
 * The header values termsg may send unlike Aside, per request kind; each has its reason in
 * `docs/services/instagram-fingerprint/known-differences.md`. Every other value must be equal.
 */
export const KNOWN_VALUE_DIFFERENCES: Readonly<Record<string, readonly string[]>> = {
  document: ["viewport-width"],
  graphql: ["viewport-width"],
  websocket: [],
};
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
  /** The non-secret headers' values (`VALUE_NAMES`), as one JSON object sorted by name. */
  readonly values: string;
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
    values: JSON.stringify(
      Object.fromEntries(Object.entries(request.values).toSorted(([a], [b]) => a.localeCompare(b))),
    ),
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

const KIND_FIELDS = [
  "ja4",
  "ja3n",
  "alps",
  "alpn",
  "akamai",
  "headersPriority",
  "names",
  "values",
] as const;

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

/** Each distinct value set a kind sent over the runs, by header name. */
export const parsedValues = (summary: Summary, kind: string): Record<string, string>[] =>
  (summary[`${kind}.values`] ?? []).map((text) => {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null
      ? Object.fromEntries(Object.entries(parsed).map(([name, value]) => [name, String(value)]))
      : {};
  });

/**
 * Every header value of the compared kinds (a page load, a GraphQL `fetch`, the WebSocket upgrade)
 * that is not the same in every run of both clients, as `kind name: Aside … / termsg …`, unless
 * `known` lists it. A name only one side sent counts as a difference too.
 */
export function valueDifferences(
  aside: Summary,
  termsg: Summary,
  known: Readonly<Record<string, readonly string[]>> = KNOWN_VALUE_DIFFERENCES,
): string[] {
  return Object.keys(known).flatMap((kind) => {
    if (parsedValues(aside, kind).length === 0 || parsedValues(termsg, kind).length === 0) {
      return [`${kind}: not recorded for both clients`];
    }
    const runs = [...parsedValues(aside, kind), ...parsedValues(termsg, kind)];
    const names = new Set(runs.flatMap((run) => Object.keys(run)));
    const show = (runsOf: Record<string, string>[], name: string) =>
      [...new Set(runsOf.map((run) => run[name] ?? "(none)"))].join(" | ");
    return [...names]
      .toSorted()
      .filter((name) => !(known[kind] ?? []).includes(name))
      .filter((name) => new Set(runs.map((run) => run[name])).size !== 1)
      .map(
        (name) =>
          `${kind} ${name}: Aside ${show(parsedValues(aside, kind), name)} / termsg ${show(parsedValues(termsg, kind), name)}`,
      );
  });
}
