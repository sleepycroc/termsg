/** Screen rectangle of an element, in global top-left-origin points. */
export interface Frame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type AxStringAttribute =
  | "AXRole"
  | "AXSubrole"
  | "AXTitle"
  | "AXValue"
  | "AXDescription"
  | "AXIdentifier";

export type AxBooleanAttribute = "AXFrontmost" | "AXFocused" | "AXEnabled" | "AXMain";

export type AxElementAttribute =
  | "AXFocusedWindow"
  | "AXMainWindow"
  | "AXFocusedApplication"
  | "AXMenuBar";

export type AxElementListAttribute = "AXChildren" | "AXWindows" | "AXRows";

export type AxSettableAttribute =
  | "AXValue"
  | "AXSelectedText"
  | "AXFocused"
  | "AXMain"
  | "AXFrontmost";

export type AxAction = "AXPress" | "AXShowMenu" | "AXRaise" | "AXCancel";

/**
 * One accessibility element. Reads return `undefined` (or an empty list) when the
 * attribute is missing or the system refuses to answer, which is what macOS does
 * for every attribute while the screen is locked.
 */
export interface AxNode {
  string(attribute: AxStringAttribute): string | undefined;
  boolean(attribute: AxBooleanAttribute): boolean | undefined;
  element(attribute: AxElementAttribute): AxNode | undefined;
  elements(attribute: AxElementListAttribute): readonly AxNode[];
  frame(): Frame | undefined;
  set(attribute: AxSettableAttribute, value: string | boolean): boolean;
  perform(action: AxAction): boolean;
  equals(other: AxNode): boolean;
}

export interface AxSystem {
  trusted(): boolean;
  findPid(processName: string): Promise<number | undefined>;
  application(pid: number): AxNode;
  systemWide(): AxNode;
  pressReturn(pid: number): void;
}
