import { isRecord } from "../wire.ts";

/**
 * The inbox page's `<script type="application/json">` texts, as the HTML holds them (script text
 * is raw, never entity-decoded), plus what a diagnostic needs about the document.
 */
export interface PageScripts {
  readonly json: readonly string[];
  /** How many of them carry `data-sjs`. */
  readonly sjs: number;
  /** The text of `<script id="__eqmc">`, read by id whatever its type (mautrix `js_module_parser.go:125`). */
  readonly eqmc: string | undefined;
  readonly title: string | undefined;
  readonly bytes: number;
}

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
const JSON_TYPE = /(?:^|\s)type\s*=\s*["']?application\/json["']?(?=\s|$)/i;
const SJS = /(?:^|\s)data-sjs(?=[\s=]|$)/i;
const EQMC = /(?:^|\s)id\s*=\s*["']?__eqmc["']?(?=\s|$)/i;
const TITLE = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i;
const TITLE_LENGTH = 60;

/** The document's `<title>`, whitespace collapsed and cut to 60 characters. */
export function titleOf(html: string): string | undefined {
  const title = TITLE.exec(html)?.[1];
  return title === undefined ? undefined : title.replace(/\s+/g, " ").trim().slice(0, TITLE_LENGTH);
}

export function htmlScripts(html: string): PageScripts {
  const json: string[] = [];
  let sjs = 0;
  let eqmc: string | undefined;
  for (const [, attributes = "", text = ""] of html.matchAll(SCRIPT)) {
    if (EQMC.test(attributes)) eqmc ??= text;
    if (!JSON_TYPE.test(attributes)) continue;
    json.push(text);
    if (SJS.test(attributes)) sjs += 1;
  }
  return { json, sjs, eqmc, title: titleOf(html), bytes: Buffer.byteLength(html) };
}

const SCHEDULED = new Set(["ScheduledServerJS", "ScheduledServerJSWithCSS"]);

/**
 * A script's JSON, with every whole number above `Number.MAX_SAFE_INTEGER` kept as its exact source
 * digits: ids such as `IG_USER_EIMU` may be unquoted 17-digit numbers, which a plain parse rounds.
 */
function parseExact(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown, context?: { readonly source?: string }) =>
    typeof value === "number" &&
    !Number.isSafeInteger(value) &&
    context?.source !== undefined &&
    /^\d+$/.test(context.source)
      ? context.source
      : value,
  );
}

/** What a walk of the page's scripts reports, in document order. */
export interface ScriptVisitor {
  /** A define entry `[name, deps, value, id]` with a string name and a numeric id. */
  define(name: string, value: unknown, id: number): void;
  /** The payload items of a `["Bootloader", "handlePayload", _, items]` module. */
  bootloader(items: readonly unknown[]): void;
}

/**
 * Walks every JSON script. Each script's `require` lists modules `[name, ...data]`. A
 * `ScheduledServerJS` module `[name, "handle", _, items]` holds items that are either lists of define
 * entries or `{__bbox: {require, define}}` objects, whose `require` is walked the same way. A define
 * entry is `[name, deps, value, id]`, read by position (deps may be anything). A `Bootloader`
 * module `[name, "handlePayload", _, items]` in any of these `require` lists reports its items.
 * Scripts that are not JSON are skipped. (mautrix `pkg/messagix/httpclient/js_module_parser.go:130-156,309-332`,
 * `pkg/messagix/httpclient/modules.go:46-69,255-298`.)
 */
export function visitScripts(scripts: readonly string[], visitor: ScriptVisitor): void {
  function define(entry: unknown): void {
    if (!Array.isArray(entry)) return;
    const [name, , value, id] = entry;
    if (typeof name === "string" && typeof id === "number") visitor.define(name, value, id);
  }
  function handle(item: unknown): void {
    if (Array.isArray(item)) {
      for (const entry of item) define(entry);
      return;
    }
    const bbox = isRecord(item) ? item["__bbox"] : undefined;
    if (!isRecord(bbox)) return;
    walk(bbox["require"]);
    if (Array.isArray(bbox["define"])) for (const entry of bbox["define"]) define(entry);
  }
  function walk(modules: unknown): void {
    if (!Array.isArray(modules)) return;
    for (const module of modules) {
      if (!Array.isArray(module)) continue;
      const [name, command, , items] = module;
      if (!Array.isArray(items)) continue;
      if (name === "Bootloader" && command === "handlePayload") visitor.bootloader(items);
      if (typeof name !== "string" || !SCHEDULED.has(name) || command !== "handle") continue;
      for (const item of items) handle(item);
    }
  }
  for (const text of scripts) {
    let parsed: unknown;
    try {
      parsed = parseExact(text);
    } catch {
      continue;
    }
    if (isRecord(parsed)) walk(parsed["require"]);
  }
}

/** The config entries the scripts define, by name, each with an `id > 0`; a later entry wins. */
export function configEntries(scripts: readonly string[]): ReadonlyMap<string, unknown> {
  const entries = new Map<string, unknown>();
  visitScripts(scripts, {
    define: (name, value, id) => {
      if (id > 0) entries.set(name, value);
    },
    bootloader: () => {},
  });
  return entries;
}
