import { describe, expect, test } from "bun:test";
import { createAxSystem } from "./ax.ts";

describe.if(process.platform === "darwin")("macOS accessibility bindings (darwin only)", () => {
  test("AXIsProcessTrustedWithOptions answers without prompting", () => {
    expect(typeof createAxSystem().trusted()).toBe("boolean");
  });

  test("AXUIElementCreateApplication(process.pid) returns an element that answers reads", () => {
    const system = createAxSystem();
    const app = system.application(process.pid);
    expect(app.equals(system.application(process.pid))).toBe(true);
    expect(app.elements("AXChildren")).toBeArray();
    expect(app.frame()).toBeUndefined();
  });

  test("the system-wide element decodes its role through CFString", () => {
    expect(createAxSystem().systemWide().string("AXRole")).toBe("AXSystemWide");
  });
});
