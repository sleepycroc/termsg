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

/** Shared state of one fake desktop: a lock switch, a log of every write and action, and a read count. */
export class FakeWorld {
  locked = false;
  reads = 0;
  readonly log: string[] = [];
}

export interface FakeProps {
  readonly role?: string;
  readonly subrole?: string;
  readonly title?: string;
  readonly value?: string;
  readonly description?: string;
  readonly identifier?: string;
  readonly frame?: Frame;
}

type SetHook = (value: string | boolean) => boolean;

/** An in-memory accessibility element. Tests mutate it to play KakaoTalk's reactions. */
export class FakeAxNode implements AxNode {
  readonly world: FakeWorld;
  readonly strings = new Map<AxStringAttribute, string>();
  readonly booleans = new Map<AxBooleanAttribute, boolean>();
  readonly links = new Map<AxElementAttribute, FakeAxNode>();
  readonly onPerform = new Map<AxAction, () => boolean>();
  readonly onSet = new Map<AxSettableAttribute, SetHook>();
  children: FakeAxNode[] = [];
  windows: FakeAxNode[] = [];
  frameValue: Frame | undefined;
  /** Attribute reads answered by this element. */
  reads = 0;

  constructor(world: FakeWorld, props: FakeProps, children: readonly FakeAxNode[] = []) {
    this.world = world;
    const entries: [AxStringAttribute, string | undefined][] = [
      ["AXRole", props.role],
      ["AXSubrole", props.subrole],
      ["AXTitle", props.title],
      ["AXValue", props.value],
      ["AXDescription", props.description],
      ["AXIdentifier", props.identifier],
    ];
    for (const [key, value] of entries) if (value !== undefined) this.strings.set(key, value);
    this.frameValue = props.frame;
    this.children = [...children];
  }

  get name(): string {
    return this.strings.get("AXTitle") ?? this.strings.get("AXRole") ?? "?";
  }

  #read(): void {
    this.reads += 1;
    this.world.reads += 1;
  }

  string(attribute: AxStringAttribute): string | undefined {
    this.#read();
    return this.world.locked ? undefined : this.strings.get(attribute);
  }

  boolean(attribute: AxBooleanAttribute): boolean | undefined {
    this.#read();
    return this.world.locked ? undefined : this.booleans.get(attribute);
  }

  element(attribute: AxElementAttribute): AxNode | undefined {
    this.#read();
    return this.world.locked ? undefined : this.links.get(attribute);
  }

  elements(attribute: AxElementListAttribute): readonly AxNode[] {
    this.#read();
    if (this.world.locked) return [];
    switch (attribute) {
      case "AXChildren":
        return this.children;
      case "AXWindows":
        return this.windows;
      case "AXRows":
        return this.strings.get("AXRole") === "AXTable"
          ? this.children.filter((child) => child.strings.get("AXRole") === "AXRow")
          : [];
      default: {
        const unreachable: never = attribute;
        throw new TypeError(`unknown list attribute ${String(unreachable)}`);
      }
    }
  }

  frame(): Frame | undefined {
    this.#read();
    return this.world.locked ? undefined : this.frameValue;
  }

  set(attribute: AxSettableAttribute, value: string | boolean): boolean {
    if (this.world.locked) return false;
    this.world.log.push(`${this.name}.${attribute}=${String(value)}`);
    const hook = this.onSet.get(attribute);
    if (hook !== undefined) return hook(value);
    if (typeof value === "string") {
      if (attribute === "AXValue") this.strings.set("AXValue", value);
      return attribute === "AXValue" || attribute === "AXSelectedText";
    }
    if (attribute === "AXValue" || attribute === "AXSelectedText") return false;
    this.booleans.set(attribute, value);
    return true;
  }

  perform(action: AxAction): boolean {
    if (this.world.locked) return false;
    this.world.log.push(`${this.name}.${action}`);
    return this.onPerform.get(action)?.() ?? false;
  }

  equals(other: AxNode): boolean {
    return other === this;
  }
}

export interface FakeSystemOptions {
  readonly trusted?: boolean;
  readonly pid?: number;
}

/** A fake `AxSystem` around one app element; `front` is the app focused before KakaoTalk. */
export class FakeSystem implements AxSystem {
  readonly world: FakeWorld;
  readonly app: FakeAxNode;
  readonly front: FakeAxNode;
  readonly wide: FakeAxNode;
  readonly returns: number[] = [];
  isTrusted: boolean;
  pid: number | undefined;

  constructor(world: FakeWorld, app: FakeAxNode, options: FakeSystemOptions = {}) {
    this.world = world;
    this.app = app;
    this.isTrusted = options.trusted ?? true;
    this.pid = options.pid ?? 4242;
    this.front = new FakeAxNode(world, { role: "AXApplication", title: "Terminal" });
    this.wide = new FakeAxNode(world, { role: "AXSystemWide" });
    this.wide.links.set("AXFocusedApplication", this.front);
  }

  trusted(): boolean {
    return this.isTrusted;
  }

  async findPid(): Promise<number | undefined> {
    return this.pid;
  }

  application(): AxNode {
    return this.app;
  }

  systemWide(): AxNode {
    return this.wide;
  }

  pressReturn(pid: number): void {
    this.world.log.push("Return");
    this.returns.push(pid);
  }
}
