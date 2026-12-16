/**
 * A minimal reader for the `attributedBody` column: an NSAttributedString archived
 * as an Apple typedstream. We only need the text, which is the first NSString
 * payload: after the `NSString` class name comes the type tag `84 01 2b` ("+"),
 * then a length and that many UTF-8 bytes.
 * Format notes: https://chrissardegna.com/blog/reverse-engineering-apples-typedstream-format/
 */

const NSSTRING = new TextEncoder().encode("NSString");
const STRING_TAG = [0x84, 0x01, 0x2b] as const;
const LENGTH_U16 = 0x81;
const LENGTH_U32 = 0x82;

const utf8 = new TextDecoder();

function indexOf(haystack: Uint8Array, needle: ArrayLike<number>, from: number): number {
  outer: for (let i = from; i <= haystack.length - needle.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

interface Length {
  readonly value: number;
  readonly start: number;
}

function readLength(blob: Uint8Array, at: number): Length | undefined {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const marker = blob[at];
  if (marker === undefined) return undefined;
  if (marker === LENGTH_U16) {
    return at + 3 <= blob.length
      ? { value: view.getUint16(at + 1, true), start: at + 3 }
      : undefined;
  }
  if (marker === LENGTH_U32) {
    return at + 5 <= blob.length
      ? { value: view.getUint32(at + 1, true), start: at + 5 }
      : undefined;
  }
  return marker < 0x80 ? { value: marker, start: at + 1 } : undefined;
}

export function decodeAttributedBody(blob: Uint8Array): string | undefined {
  const classAt = indexOf(blob, NSSTRING, 0);
  if (classAt < 0) return undefined;
  const tagAt = indexOf(blob, STRING_TAG, classAt + NSSTRING.length);
  if (tagAt < 0) return undefined;
  const length = readLength(blob, tagAt + STRING_TAG.length);
  if (length === undefined || length.start + length.value > blob.length) return undefined;
  return utf8.decode(blob.subarray(length.start, length.start + length.value));
}
