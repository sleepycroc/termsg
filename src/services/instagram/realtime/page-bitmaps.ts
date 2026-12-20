import { isRecord } from "../wire.ts";
import { visitScripts } from "./page-parse.ts";

/** The largest bit index a page may set (mautrix's bound on both bitmaps). */
const MAX_INDEX = 2 ** 20;
const ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ-_";

/** `__dyn` and `__csr` of a page; each is absent when the page sets no bit for it. */
export interface PageBitmaps {
  readonly dyn: string | undefined;
  readonly csr: string | undefined;
}

const inRange = (index: number): boolean =>
  Number.isInteger(index) && index > 0 && index <= MAX_INDEX;

/** `n` in binary after one `0` per binary digit past the first (an Elias-gamma code). */
const gamma = (n: number): string => {
  const binary = n.toString(2);
  return "0".repeat(binary.length - 1) + binary;
};

/**
 * The compressed form of the bitmap with a 1 at each of `indexes` and a 0 everywhere else up to the
 * largest: the first element's value, then each run of equal values as the Elias-gamma code of its
 * length, padded with `0` to a multiple of 6 bits, and each 6-bit group, read most significant bit
 * first, as one character of `0-9 a-z A-Z - _`. Index 0 is never set, so the first element is 0.
 * No indexes give no bitmap. (Envelope report §1a, from mautrix `pkg/messagix/crypto/bitmap.go`.)
 */
export function compressedBitmap(indexes: Iterable<number>): string | undefined {
  const sorted = [...new Set(indexes)].filter(inRange).toSorted((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  const runs: number[] = [];
  let next = 0;
  let start = 0;
  for (let at = 0; at < sorted.length; at += 1) {
    const index = sorted[at] ?? 0;
    if (sorted[at + 1] === index + 1) continue;
    const first = sorted[start] ?? 0;
    runs.push(first - next, index - first + 1);
    next = index + 1;
    start = at + 1;
  }
  const bits = `0${runs.map(gamma).join("")}`;
  const padded = bits.padEnd(Math.ceil(bits.length / 6) * 6, "0");
  return Array.from({ length: padded.length / 6 }, (_, group) =>
    ALPHABET.charAt(Number.parseInt(padded.slice(group * 6, group * 6 + 6), 2)),
  ).join("");
}

/** The nonzero indexes of a Bootloader list like `:12,34,56`; anything not a whole number is skipped. */
const listed = (value: unknown): number[] =>
  typeof value !== "string"
    ? []
    : value
        .replace(/^:/, "")
        .split(",")
        .filter((part) => /^\d+$/.test(part))
        .map(Number);

/**
 * The page's two bitmaps, from every JSON script with duplicates collapsed. `__dyn` sets the id of
 * every define entry. `__csr` sets each Bootloader `handlePayload` item's `csrUpgrade` indexes and
 * the `p` indexes of each of its `rsrcMap` entries that counts: with `BootloaderConfig.phdOn` true
 * (the page's last one) only an entry whose `c` is 2, otherwise (also without a `BootloaderConfig`)
 * every entry whose `c` is set and not 0. (Envelope report §1a, mautrix `httpclient/modules.go`.)
 */
export function pageBitmaps(scripts: readonly string[]): PageBitmaps {
  const dyn: number[] = [];
  const payload: unknown[] = [];
  let phdOn = false;
  visitScripts(scripts, {
    define: (name, value, id) => {
      dyn.push(id);
      if (name === "BootloaderConfig" && isRecord(value)) phdOn = value["phdOn"] === true;
    },
    bootloader: (items) => payload.push(...items),
  });
  const csr = payload.filter(isRecord).flatMap((item) => {
    const resources = isRecord(item["rsrcMap"]) ? Object.values(item["rsrcMap"]) : [];
    const counted = resources.filter(isRecord).filter((resource) => {
      const c = typeof resource["c"] === "number" ? resource["c"] : 0;
      return phdOn ? c === 2 : c !== 0;
    });
    return [...listed(item["csrUpgrade"]), ...counted.flatMap((resource) => listed(resource["p"]))];
  });
  return { dyn: compressedBitmap(dyn), csr: compressedBitmap(csr) };
}
