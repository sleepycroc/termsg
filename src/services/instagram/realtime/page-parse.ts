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
 * The config entries the scripts define, by name; a later entry wins. Each script is JSON whose
 * `require` lists modules `[name, ...data]`. A `ScheduledServerJS` module `[name, "handle", _,
 * items]` holds items that are either lists of define entries or `{__bbox: {require, define}}`
 * objects, whose `require` is walked the same way. A define entry is `[name, deps, value, id]`,
 * read by position (deps may be anything) and kept only when `id > 0`. Scripts that are not JSON
 * are skipped. (mautrix `pkg/messagix/httpclient/js_module_parser.go:130-156,309-324`,
 * `pkg/messagix/httpclient/modules.go:46-69,255-298`.)
 */
export function configEntries(scripts: readonly string[]): ReadonlyMap<string, unknown> {
  const entries = new Map<string, unknown>();
  function define(entry: unknown): void {
    if (!Array.isArray(entry)) return;
    const [name, , value, id] = entry;
    if (typeof name === "string" && typeof id === "number" && id > 0) entries.set(name, value);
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
      if (typeof name !== "string" || !SCHEDULED.has(name) || command !== "handle") continue;
      if (Array.isArray(items)) for (const item of items) handle(item);
    }
  }
  for (const text of scripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (isRecord(parsed)) walk(parsed["require"]);
  }
  return entries;
}
