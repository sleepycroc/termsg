import { dlopen } from "bun:ffi";
import type {
  AxAction,
  AxBooleanAttribute,
  AxElementAttribute,
  AxElementListAttribute,
  AxNode,
  AxSettableAttribute,
  AxStringAttribute,
  AxSystem,
  Frame,
} from "./ax-node.ts";
import {
  arrayItems,
  cfBoolean,
  equal,
  isArray,
  isBoolean,
  isString,
  readBoolean,
  readString,
  release,
  toRef,
  typeOf,
  withString,
  type CFRef,
} from "./cf.ts";

const APPLICATION_SERVICES =
  "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices";
const CORE_GRAPHICS = "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics";
const AX_SUCCESS = 0;
const AX_VALUE_CG_POINT = 1;
const AX_VALUE_CG_SIZE = 2;
const RETURN_KEY_CODE = 36;

function openAccessibility() {
  return dlopen(APPLICATION_SERVICES, {
    AXIsProcessTrustedWithOptions: { args: ["ptr"], returns: "bool" },
    AXUIElementCreateApplication: { args: ["i32"], returns: "ptr" },
    AXUIElementCreateSystemWide: { args: [], returns: "ptr" },
    AXUIElementCopyAttributeValue: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    AXUIElementSetAttributeValue: { args: ["ptr", "ptr", "ptr"], returns: "i32" },
    AXUIElementPerformAction: { args: ["ptr", "ptr"], returns: "i32" },
    AXUIElementGetTypeID: { args: [], returns: "u64" },
    AXValueGetTypeID: { args: [], returns: "u64" },
    AXValueGetValue: { args: ["ptr", "u32", "ptr"], returns: "bool" },
  }).symbols;
}

function openEvents() {
  return dlopen(CORE_GRAPHICS, {
    CGEventCreateKeyboardEvent: { args: ["ptr", "u16", "bool"], returns: "ptr" },
    CGEventPostToPid: { args: ["i32", "ptr"], returns: "void" },
  }).symbols;
}

let accessibility: ReturnType<typeof openAccessibility> | undefined;
let events: ReturnType<typeof openEvents> | undefined;

function ax(): ReturnType<typeof openAccessibility> {
  accessibility ??= openAccessibility();
  return accessibility;
}

const owned = new FinalizationRegistry<CFRef>(release);

function isElement(ref: CFRef): boolean {
  return typeOf(ref) === Number(ax().AXUIElementGetTypeID());
}

function readPair(ref: CFRef, kind: number): readonly [number, number] | undefined {
  if (typeOf(ref) !== Number(ax().AXValueGetTypeID())) return undefined;
  const out = new Float64Array(2);
  if (!ax().AXValueGetValue(ref, kind, out)) return undefined;
  const [first = 0, second = 0] = out;
  return [first, second];
}

class NativeAxNode implements AxNode {
  readonly #ref: CFRef;

  /** Takes ownership of `ref`; it is released when this node is collected. */
  constructor(ref: CFRef) {
    this.#ref = ref;
    owned.register(this, ref);
  }

  #copy(attribute: string): CFRef {
    const out = new BigUint64Array(1);
    const status = withString(attribute, (name) =>
      ax().AXUIElementCopyAttributeValue(this.#ref, name, out),
    );
    return status === AX_SUCCESS ? (out[0] ?? 0n) : 0n;
  }

  #read<T>(attribute: string, convert: (ref: CFRef) => T | undefined): T | undefined {
    const ref = this.#copy(attribute);
    if (ref === 0n) return undefined;
    try {
      return convert(ref);
    } finally {
      release(ref);
    }
  }

  string(attribute: AxStringAttribute): string | undefined {
    return this.#read(attribute, (ref) => (isString(ref) ? readString(ref) : undefined));
  }

  boolean(attribute: AxBooleanAttribute): boolean | undefined {
    return this.#read(attribute, (ref) => (isBoolean(ref) ? readBoolean(ref) : undefined));
  }

  element(attribute: AxElementAttribute): AxNode | undefined {
    const ref = this.#copy(attribute);
    if (ref === 0n) return undefined;
    if (isElement(ref)) return new NativeAxNode(ref);
    release(ref);
    return undefined;
  }

  elements(attribute: AxElementListAttribute): readonly AxNode[] {
    return (
      this.#read(attribute, (ref) =>
        isArray(ref)
          ? arrayItems(ref).flatMap((item) => {
              if (isElement(item)) return [new NativeAxNode(item)];
              release(item);
              return [];
            })
          : undefined,
      ) ?? []
    );
  }

  frame(): Frame | undefined {
    const position = this.#read("AXPosition", (ref) => readPair(ref, AX_VALUE_CG_POINT));
    const size = this.#read("AXSize", (ref) => readPair(ref, AX_VALUE_CG_SIZE));
    if (position === undefined || size === undefined) return undefined;
    return { x: position[0], y: position[1], width: size[0], height: size[1] };
  }

  set(attribute: AxSettableAttribute, value: string | boolean): boolean {
    return (
      withString(attribute, (name) =>
        typeof value === "string"
          ? withString(value, (text) => ax().AXUIElementSetAttributeValue(this.#ref, name, text))
          : ax().AXUIElementSetAttributeValue(this.#ref, name, cfBoolean(value)),
      ) === AX_SUCCESS
    );
  }

  perform(action: AxAction): boolean {
    return (
      withString(action, (name) => ax().AXUIElementPerformAction(this.#ref, name)) === AX_SUCCESS
    );
  }

  equals(other: AxNode): boolean {
    return other instanceof NativeAxNode && equal(this.#ref, other.#ref);
  }
}

async function findPid(processName: string): Promise<number | undefined> {
  const child = Bun.spawn(["/usr/bin/pgrep", "-x", processName], {
    stdout: "pipe",
    stderr: "ignore",
    env: process.env,
  });
  const [output] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  const first = output.split("\n")[0]?.trim() ?? "";
  return /^\d+$/.test(first) ? Number(first) : undefined;
}

/** The real accessibility system. Frameworks load on first use, so this is safe to import anywhere. */
export function createAxSystem(): AxSystem {
  return {
    trusted: () => ax().AXIsProcessTrustedWithOptions(null),
    findPid,
    application: (pid) => new NativeAxNode(toRef(ax().AXUIElementCreateApplication(pid))),
    systemWide: () => new NativeAxNode(toRef(ax().AXUIElementCreateSystemWide())),
    pressReturn(pid) {
      events ??= openEvents();
      for (const down of [true, false]) {
        const event = toRef(events.CGEventCreateKeyboardEvent(null, RETURN_KEY_CODE, down));
        if (event === 0n) throw new Error("CGEventCreateKeyboardEvent returned NULL");
        events.CGEventPostToPid(pid, event);
        release(event);
      }
    },
  };
}
