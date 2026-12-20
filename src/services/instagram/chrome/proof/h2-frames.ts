/** What a client's first HTTP/2 frames show, before any header value (#88 D13). */
export interface H2Opening {
  /** SETTINGS `id:value` pairs in wire order. */
  readonly settings: readonly string[];
  /** The connection-level WINDOW_UPDATE increment, `0` when none came. */
  readonly windowUpdate: number;
  /** PRIORITY frames as `stream:exclusive:dependency:weight`. */
  readonly priorityFrames: readonly string[];
  /** Each HEADERS frame's stream and priority block: `exclusive:dependency:weight byte`, or `none`. */
  readonly headersPriority: readonly (readonly [number, string])[];
}

const PREFACE = Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n", "latin1");
const TYPE = { headers: 0x1, priority: 0x2, settings: 0x4, windowUpdate: 0x8 } as const;
const FLAG = { ack: 0x1, padded: 0x8, priority: 0x20 } as const;

const priorityOf = (payload: Buffer): string => {
  const word = payload.readUInt32BE(0);
  return `${word >>> 31}:${word & 0x7fffffff}:${payload[4] ?? 0}`;
};

/**
 * Reads a client's decrypted HTTP/2 bytes as they arrive and keeps only the frame facts Akamai's
 * fingerprint uses. HPACK blocks are skipped: header names come from the server that answers.
 */
export function h2Opening(): { feed(bytes: Uint8Array): void; result(): H2Opening } {
  let pending = Buffer.alloc(0);
  let prefaced = false;
  const settings: string[] = [];
  const priorityFrames: string[] = [];
  const headersPriority: [number, string][] = [];
  let windowUpdate = 0;

  const frame = (type: number, flags: number, stream: number, payload: Buffer) => {
    if (type === TYPE.settings && (flags & FLAG.ack) === 0 && settings.length === 0) {
      for (let at = 0; at + 6 <= payload.length; at += 6) {
        settings.push(`${payload.readUInt16BE(at)}:${payload.readUInt32BE(at + 2)}`);
      }
    } else if (type === TYPE.windowUpdate && stream === 0 && windowUpdate === 0) {
      windowUpdate = payload.readUInt32BE(0) & 0x7fffffff;
    } else if (type === TYPE.priority) {
      priorityFrames.push(`${stream}:${priorityOf(payload)}`);
    } else if (type === TYPE.headers) {
      const skip = (flags & FLAG.padded) === 0 ? 0 : 1;
      headersPriority.push([
        stream,
        (flags & FLAG.priority) === 0 ? "none" : priorityOf(payload.subarray(skip)),
      ]);
    }
  };

  return {
    feed(bytes) {
      pending = Buffer.concat([pending, bytes]);
      if (!prefaced) {
        if (pending.length < PREFACE.length) return;
        if (!pending.subarray(0, PREFACE.length).equals(PREFACE)) {
          throw new Error("not an HTTP/2 client preface");
        }
        pending = pending.subarray(PREFACE.length);
        prefaced = true;
      }
      while (pending.length >= 9) {
        const length = pending.readUIntBE(0, 3);
        if (pending.length < 9 + length) return;
        const stream = pending.readUInt32BE(5) & 0x7fffffff;
        frame(pending[3] ?? 0, pending[4] ?? 0, stream, pending.subarray(9, 9 + length));
        pending = pending.subarray(9 + length);
      }
    },
    result: () => ({ settings, windowUpdate, priorityFrames, headersPriority }),
  };
}

/** The pseudo-header order as Akamai writes it: `m,a,s,p` for Chrome. */
export const pseudoOrder = (names: readonly string[]): string =>
  names
    .filter((name) => name.startsWith(":"))
    .map((name) => name.charAt(1))
    .join(",");

/** Akamai's HTTP/2 fingerprint: `SETTINGS|WINDOW_UPDATE|PRIORITY frames|pseudo-header order`. */
export const akamai = (opening: H2Opening, names: readonly string[]): string =>
  [
    opening.settings.join(";"),
    String(opening.windowUpdate),
    opening.priorityFrames.length === 0 ? "0" : opening.priorityFrames.join(","),
    pseudoOrder(names),
  ].join("|");
