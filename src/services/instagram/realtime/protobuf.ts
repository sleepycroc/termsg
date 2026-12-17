/**
 * Reads protobuf wire format (https://protobuf.dev/programming-guides/encoding/): each field is a
 * varint key (`number << 3 | wire type`) then a varint (0), 8 bytes (1), a length-prefixed run (2)
 * or 4 bytes (5). Only what the realtime messages use is kept: varints and byte runs.
 */
export type Field =
  | { readonly kind: "varint"; readonly value: bigint }
  | { readonly kind: "bytes"; readonly value: Uint8Array };

export class ProtobufError extends Error {
  override readonly name = "ProtobufError";
}

function varint(
  bytes: Uint8Array,
  start: number,
): { readonly value: bigint; readonly next: number } {
  let value = 0n;
  let shift = 0n;
  for (let at = start; at < bytes.length && shift < 70n; at += 1) {
    const byte = bytes[at] ?? 0;
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value, next: at + 1 };
    shift += 7n;
  }
  throw new ProtobufError("a varint runs past the end of the message");
}

export function readMessage(bytes: Uint8Array): ReadonlyMap<number, readonly Field[]> {
  const fields = new Map<number, Field[]>();
  const add = (number: number, field: Field): void => {
    fields.set(number, [...(fields.get(number) ?? []), field]);
  };
  let at = 0;
  while (at < bytes.length) {
    const key = varint(bytes, at);
    const number = Number(key.value >> 3n);
    const wire = Number(key.value & 7n);
    at = key.next;
    if (wire === 0) {
      const read = varint(bytes, at);
      add(number, { kind: "varint", value: read.value });
      at = read.next;
    } else if (wire === 2) {
      const length = varint(bytes, at);
      const end = length.next + Number(length.value);
      if (end > bytes.length) throw new ProtobufError(`field ${number} runs past the end`);
      add(number, { kind: "bytes", value: bytes.subarray(length.next, end) });
      at = end;
    } else if (wire === 1 || wire === 5) {
      at += wire === 1 ? 8 : 4;
      if (at > bytes.length) throw new ProtobufError(`field ${number} runs past the end`);
    } else {
      throw new ProtobufError(`field ${number} has unsupported wire type ${wire}`);
    }
  }
  return fields;
}

export function bytesField(
  fields: ReadonlyMap<number, readonly Field[]>,
  number: number,
): readonly Uint8Array[] {
  return (fields.get(number) ?? []).flatMap((field) =>
    field.kind === "bytes" ? [field.value] : [],
  );
}

export function varintField(
  fields: ReadonlyMap<number, readonly Field[]>,
  number: number,
): bigint | undefined {
  const field = fields.get(number)?.find((candidate) => candidate.kind === "varint");
  return field?.kind === "varint" ? field.value : undefined;
}

const utf8 = new TextDecoder();

export function stringField(
  fields: ReadonlyMap<number, readonly Field[]>,
  number: number,
): string | undefined {
  const [first] = bytesField(fields, number);
  return first === undefined ? undefined : utf8.decode(first);
}
