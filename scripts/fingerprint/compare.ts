import {
  KNOWN_VALUE_DIFFERENCES,
  parsedValues,
  type Summary,
} from "../../src/services/instagram/chrome/proof/record.ts";

const KINDS = ["document", "graphql", "websocket", "resumed"] as const;
const COMPONENTS = [
  ["JA4", "ja4"],
  ["JA3N", "ja3n"],
  ["ALPS", "alps"],
  ["ALPN", "alpn"],
  ["Akamai H2", "akamai"],
  ["HEADERS priority (E:dep:weight)", "headersPriority"],
] as const;

const show = (values: readonly string[] | undefined) =>
  values === undefined
    ? "-"
    : values.map((value) => `\`${(value || "(none)").replaceAll("|", "\\|")}\``).join(" / ");
const same = (a: readonly string[] | undefined, b: readonly string[] | undefined) =>
  a !== undefined && b !== undefined && a.length === b.length && a.every((v, i) => v === b[i]);
const within = (some: readonly string[] | undefined, all: readonly string[] | undefined) =>
  some !== undefined && some.length > 0 && some.every((value) => all?.includes(value));
const namesOf = (summary: Summary, kind: string) =>
  (summary[`${kind}.names`]?.[0] ?? "")
    .split(",")
    .filter((name, i, all) => name !== "" && !(name === "cookie" && all[i - 1] === "cookie"));

/** Whether termsg's names come in Aside's order, and how many of Aside's names it sends. */
function headerOrder(aside: Summary, termsg: Summary, kind: string): [string, string, string] {
  const chrome = namesOf(aside, kind);
  const ours = namesOf(termsg, kind);
  const sent = new Set(ours);
  const ordered = chrome.filter((name) => sent.has(name));
  const inOrder = ordered.length === ours.length && ordered.every((name, i) => name === ours[i]);
  return [
    `${chrome.length} names`,
    `${ours.length} names, ${ours.filter((n) => !chrome.includes(n)).length} not Chrome's`,
    inOrder ? "yes (same order; termsg omits names it has no value for)" : "no",
  ];
}

/** The PR's comparison table: component | Aside | termsg | equal? for each request kind. */
export function comparison(aside: Summary, termsg: Summary): string {
  const rows = ["| kind | component | Aside | termsg | equal? |", "|---|---|---|---|---|"];
  for (const kind of KINDS) {
    const pending = termsg[`${kind}.ja4`] === undefined;
    for (const [label, field] of COMPONENTS) {
      const key = `${kind}.${field}`;
      const verdict = pending
        ? "PR-C"
        : same(aside[key], termsg[key])
          ? "yes"
          : field === "headersPriority" && within(termsg[key], aside[key])
            ? "yes on stream 0; Chrome's chaining to an open stream is not expressible"
            : "no";
      rows.push(`| ${kind} | ${label} | ${show(aside[key])} | ${show(termsg[key])} | ${verdict} |`);
    }
    const orders = `${kind}.extensionOrder`;
    const varies = (s: Summary) => Number(s[orders]?.[0] ?? "0") > 1;
    rows.push(
      `| ${kind} | extension order varies | ${aside[orders]?.[0] ?? "-"} distinct | ` +
        `${termsg[orders]?.[0] ?? "-"} distinct | ${pending ? "PR-C" : varies(aside) && varies(termsg) ? "yes (both vary)" : "no"} |`,
    );
    // The resumed request is a bare page `fetch` in Aside and a GraphQL-style one in termsg.
    if (kind === "resumed") continue;
    const [a, t, verdict] = pending ? ["-", "-", "PR-C"] : headerOrder(aside, termsg, kind);
    rows.push(
      `| ${kind} | header order | ${pending ? `${namesOf(aside, kind).length} names` : a} | ${t} | ${verdict} |`,
    );
  }
  rows.push(...valueRows(aside, termsg));
  for (const [label, key] of [
    ["cookie fields on the document (split per crumb)", "cookieFields"],
    ["document and GraphQL on one h2 connection", "sameConnection"],
    ["zstd body decoded", "zstd"],
    ["PSK offered after a dropped connection", "resumedPsk"],
  ] as const) {
    const verdict = same(aside[key], termsg[key]) ? "yes" : "no";
    rows.push(`| all | ${label} | ${show(aside[key])} | ${show(termsg[key])} | ${verdict} |`);
  }
  return `${rows.join("\n")}\n`;
}

/** Each compared kind's non-secret header values (#97 H3), one row per name. */
function valueRows(aside: Summary, termsg: Summary): string[] {
  return Object.keys(KNOWN_VALUE_DIFFERENCES).flatMap((kind) => {
    const ours = parsedValues(termsg, kind);
    const chrome = parsedValues(aside, kind);
    const names = [...new Set([...chrome, ...ours].flatMap((run) => Object.keys(run)))].toSorted();
    return names.map((name) => {
      const a = [...new Set(chrome.map((run) => run[name] ?? "(none)"))];
      const t = [...new Set(ours.map((run) => run[name] ?? "(none)"))];
      const verdict = same(a, t)
        ? "yes"
        : KNOWN_VALUE_DIFFERENCES[kind]?.includes(name) === true
          ? "no (known difference)"
          : "no";
      return `| ${kind} | value of ${name} | ${show(a)} | ${show(t)} | ${verdict} |`;
    });
  });
}

interface Template {
  readonly names: string[];
  readonly weight: number;
}

/**
 * Chrome's header names and HTTP/2 stream weight per `sec-fetch-mode`, from Aside's runs: a split
 * cookie counts once, and the weight is the HEADERS weight byte plus one, which has to be the same
 * in every run whatever stream the request depended on.
 */
export function templatesOf(aside: Summary): Record<"navigate" | "cors", Template> {
  const unique = (kind: string): Template => {
    const values = aside[`${kind}.names`] ?? [];
    if (values.length !== 1)
      throw new Error(`Aside's ${kind} header order varied: ${values.length}`);
    const bytes = new Set(
      (aside[`${kind}.headersPriority`] ?? []).map((value) => value.split(":")[2] ?? ""),
    );
    if (bytes.size !== 1)
      throw new Error(`Aside's ${kind} stream weight varied: ${[...bytes].join(", ")}`);
    return { names: [...new Set(namesOf(aside, kind))], weight: Number([...bytes][0]) + 1 };
  };
  return { navigate: unique("document"), cors: unique("graphql") };
}
