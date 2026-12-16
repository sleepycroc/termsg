import { dlopen, read, type Pointer } from "bun:ffi";

const CORE_FOUNDATION = "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation";
const LIB_SYSTEM = "/usr/lib/libSystem.B.dylib";
const UTF8 = 0x0800_0100;
const RTLD_LAZY = 1;

/** A CoreFoundation reference; `0n` is NULL. */
export type CFRef = bigint;

function openCoreFoundation() {
  return dlopen(CORE_FOUNDATION, {
    CFRelease: { args: ["ptr"], returns: "void" },
    CFRetain: { args: ["ptr"], returns: "ptr" },
    CFEqual: { args: ["ptr", "ptr"], returns: "bool" },
    CFGetTypeID: { args: ["ptr"], returns: "u64" },
    CFStringGetTypeID: { args: [], returns: "u64" },
    CFArrayGetTypeID: { args: [], returns: "u64" },
    CFBooleanGetTypeID: { args: [], returns: "u64" },
    CFStringCreateWithCString: { args: ["ptr", "ptr", "u32"], returns: "ptr" },
    CFStringGetLength: { args: ["ptr"], returns: "i64" },
    CFStringGetCString: { args: ["ptr", "ptr", "i64", "u32"], returns: "bool" },
    CFArrayGetCount: { args: ["ptr"], returns: "i64" },
    CFArrayGetValueAtIndex: { args: ["ptr", "i64"], returns: "ptr" },
    CFBooleanGetValue: { args: ["ptr"], returns: "bool" },
  }).symbols;
}

function openLibSystem() {
  return dlopen(LIB_SYSTEM, {
    dlopen: { args: ["cstring", "i32"], returns: "ptr" },
    dlsym: { args: ["ptr", "cstring"], returns: "ptr" },
  }).symbols;
}

let coreFoundation: ReturnType<typeof openCoreFoundation> | undefined;
let booleans: { readonly yes: CFRef; readonly no: CFRef } | undefined;

/** Loaded on first use so importing this module never touches macOS frameworks. */
export function cf(): ReturnType<typeof openCoreFoundation> {
  coreFoundation ??= openCoreFoundation();
  return coreFoundation;
}

export function toRef(pointer: Pointer | number | bigint | null): CFRef {
  return pointer === null ? 0n : BigInt(pointer);
}

export function release(ref: CFRef): void {
  if (ref !== 0n) cf().CFRelease(ref);
}

export function retain(ref: CFRef): CFRef {
  return toRef(cf().CFRetain(ref));
}

export function typeOf(ref: CFRef): number {
  return Number(cf().CFGetTypeID(ref));
}

export function isString(ref: CFRef): boolean {
  return typeOf(ref) === Number(cf().CFStringGetTypeID());
}

export function isBoolean(ref: CFRef): boolean {
  return typeOf(ref) === Number(cf().CFBooleanGetTypeID());
}

export function isArray(ref: CFRef): boolean {
  return typeOf(ref) === Number(cf().CFArrayGetTypeID());
}

export function readString(ref: CFRef): string {
  const capacity = Number(cf().CFStringGetLength(ref)) * 4 + 1;
  const buffer = Buffer.alloc(capacity);
  if (!cf().CFStringGetCString(ref, buffer, capacity, UTF8)) return "";
  const end = buffer.indexOf(0);
  return buffer.toString("utf8", 0, end < 0 ? capacity : end);
}

export function readBoolean(ref: CFRef): boolean {
  return cf().CFBooleanGetValue(ref);
}

/** Every item of a CFArray, each retained for the caller. */
export function arrayItems(ref: CFRef): CFRef[] {
  const count = Number(cf().CFArrayGetCount(ref));
  return Array.from({ length: count }, (_, index) =>
    retain(toRef(cf().CFArrayGetValueAtIndex(ref, index))),
  );
}

export function withString<T>(text: string, use: (ref: CFRef) => T): T {
  const ref = toRef(cf().CFStringCreateWithCString(null, Buffer.from(`${text}\0`, "utf8"), UTF8));
  try {
    return use(ref);
  } finally {
    release(ref);
  }
}

function constant(handle: CFRef, name: string): CFRef {
  const address = toRef(openLibSystem().dlsym(handle, Buffer.from(`${name}\0`, "utf8")));
  if (address === 0n) throw new Error(`CoreFoundation constant ${name} not found`);
  return BigInt(read.ptr(address));
}

/** `kCFBooleanTrue` / `kCFBooleanFalse` (not owned; never released). */
export function cfBoolean(value: boolean): CFRef {
  if (booleans === undefined) {
    const handle = toRef(openLibSystem().dlopen(Buffer.from(`${CORE_FOUNDATION}\0`), RTLD_LAZY));
    booleans = { yes: constant(handle, "kCFBooleanTrue"), no: constant(handle, "kCFBooleanFalse") };
  }
  return value ? booleans.yes : booleans.no;
}

export function equal(left: CFRef, right: CFRef): boolean {
  return cf().CFEqual(left, right);
}
