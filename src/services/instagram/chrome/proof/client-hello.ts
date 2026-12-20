import { createHash } from "node:crypto";

/** What a ClientHello shows about its sender (#88 D13). GREASE values are named, never kept. */
export interface Hello {
  /** JA4 (FoxIO spec): `t<version><d|i><ciphers><extensions><alpn>_<cipher hash>_<extension hash>`. */
  readonly ja4: string;
  /** JA4 with the sorted lists in clear instead of hashed. */
  readonly ja4r: string;
  /** JA3's MD5: version, ciphers, extensions in wire order, groups, point formats. */
  readonly ja3: string;
  /** JA3 with the extensions sorted, so Chrome's shuffled order hashes the same every time. */
  readonly ja3n: string;
  /** Every extension in wire order, `GREASE` for a GREASE value. */
  readonly extensionOrder: readonly string[];
  /** The ALPS extension's codepoint: `44cd` (new), `4469` (old), or `none`. */
  readonly alps: string;
  readonly groups: readonly string[];
  readonly sigalgs: readonly string[];
  readonly certCompression: readonly string[];
  readonly alpn: readonly string[];
  /** Whether it offers a pre-shared key (`0029`): a resumed session. */
  readonly psk: boolean;
  readonly grease: boolean;
}

const EXT = {
  sni: 0x0000,
  groups: 0x000a,
  pointFormats: 0x000b,
  sigalgs: 0x000d,
  alpn: 0x0010,
  certCompression: 0x001b,
  versions: 0x002b,
  psk: 0x0029,
  alps: 0x44cd,
  alpsOld: 0x4469,
} as const;

const VERSIONS: Readonly<Record<number, string>> = {
  0x0304: "13",
  0x0303: "12",
  0x0302: "11",
  0x0301: "10",
};

export const isGrease = (value: number): boolean =>
  (value & 0x0f0f) === 0x0a0a && value >> 8 === (value & 0xff);
const hex = (value: number) => value.toString(16).padStart(4, "0");
const named = (value: number) => (isGrease(value) ? "GREASE" : hex(value));
const sha12 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const two = (count: number) => String(Math.min(count, 99)).padStart(2, "0");

/** The handshake bytes of the TLS records in `bytes`; Chrome's ClientHello spans several. */
function handshake(bytes: Uint8Array): Buffer | undefined {
  const parts: Buffer[] = [];
  const buffer = Buffer.from(bytes);
  let offset = 0;
  while (offset + 5 <= buffer.length) {
    if (buffer[offset] !== 0x16) throw new Error("not a TLS handshake record");
    const length = buffer.readUInt16BE(offset + 3);
    if (offset + 5 + length > buffer.length) break;
    parts.push(buffer.subarray(offset + 5, offset + 5 + length));
    offset += 5 + length;
  }
  const joined = Buffer.concat(parts);
  if (joined.length < 4) return undefined;
  if (joined[0] !== 0x01) throw new Error("not a ClientHello");
  return joined.length < 4 + joined.readUIntBE(1, 3) ? undefined : joined;
}

const u16s = (data: Buffer, from: number): number[] => {
  const out: number[] = [];
  for (let at = from; at + 1 < data.length; at += 2) out.push(data.readUInt16BE(at));
  return out;
};

function alpnNames(data: Buffer): string[] {
  const out: string[] = [];
  for (let at = 2; at < data.length;) {
    const length = data[at] ?? 0;
    out.push(data.subarray(at + 1, at + 1 + length).toString("latin1"));
    at += 1 + length;
  }
  return out;
}

/**
 * Parses the ClientHello at the start of a connection's bytes, or `undefined` while more bytes are
 * needed. Throws when the bytes are not a TLS ClientHello.
 */
export function parseClientHello(bytes: Uint8Array): Hello | undefined {
  const hs = handshake(bytes);
  if (hs === undefined) return undefined;
  let at = 4;
  const legacy = hs.readUInt16BE(at);
  at += 2 + 32;
  at += 1 + (hs[at] ?? 0);
  const cipherBytes = hs.readUInt16BE(at);
  const ciphers = u16s(hs.subarray(at + 2, at + 2 + cipherBytes), 0);
  at += 2 + cipherBytes;
  at += 1 + (hs[at] ?? 0);
  const end = at + 2 + hs.readUInt16BE(at);
  at += 2;
  const extensions: number[] = [];
  const data = new Map<number, Buffer>();
  while (at + 4 <= end) {
    const type = hs.readUInt16BE(at);
    const length = hs.readUInt16BE(at + 2);
    extensions.push(type);
    data.set(type, hs.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }
  const field = (type: number) => data.get(type) ?? Buffer.alloc(0);
  const groups = u16s(field(EXT.groups), 2);
  const sigalgs = u16s(field(EXT.sigalgs), 2);
  const versions = u16s(field(EXT.versions), 1);
  const alpn = alpnNames(field(EXT.alpn));
  const pointFormats = [...field(EXT.pointFormats).subarray(1)];

  const realCiphers = ciphers.filter((value) => !isGrease(value));
  const realExtensions = extensions.filter((value) => !isGrease(value));
  const top = Math.max(legacy, ...versions.filter((value) => !isGrease(value)));
  const first = alpn[0] ?? "";
  const alpnTag = first === "" ? "00" : `${first[0]}${first.at(-1)}`;
  const sni = data.has(EXT.sni) ? "d" : "i";
  const head = `t${VERSIONS[top] ?? "00"}${sni}${two(realCiphers.length)}${two(realExtensions.length)}${alpnTag}`;
  const sortedCiphers = realCiphers.map(hex).toSorted().join(",");
  const sortedExtensions = realExtensions
    .filter((value) => value !== EXT.sni && value !== EXT.alpn)
    .map(hex)
    .toSorted()
    .join(",");
  const sigs = sigalgs
    .filter((value) => !isGrease(value))
    .map(hex)
    .join(",");
  const extensionPart = sigs === "" ? sortedExtensions : `${sortedExtensions}_${sigs}`;
  const ja3Of = (order: readonly number[]) =>
    md5(
      [
        legacy,
        realCiphers.join("-"),
        order.join("-"),
        groups.filter((value) => !isGrease(value)).join("-"),
        pointFormats.join("-"),
      ].join(","),
    );
  const alps = data.has(EXT.alps)
    ? hex(EXT.alps)
    : data.has(EXT.alpsOld)
      ? hex(EXT.alpsOld)
      : "none";
  return {
    ja4: `${head}_${sha12(sortedCiphers)}_${sha12(extensionPart)}`,
    ja4r: `${head}_${sortedCiphers}_${extensionPart}`,
    ja3: ja3Of(realExtensions),
    ja3n: ja3Of(realExtensions.toSorted((a, b) => a - b)),
    extensionOrder: extensions.map(named),
    alps,
    groups: groups.map(named),
    sigalgs: sigalgs.map(hex),
    certCompression: u16s(field(EXT.certCompression), 1).map(hex),
    alpn,
    psk: data.has(EXT.psk),
    grease: [...ciphers, ...extensions, ...groups].some(isGrease),
  };
}
