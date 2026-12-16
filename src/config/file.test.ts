import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { ConfigError, defaultConfigDir, parseConfig } from "./file.ts";

describe("defaultConfigDir", () => {
  test("uses $XDG_CONFIG_HOME/termsg, else ~/.config/termsg", () => {
    expect(defaultConfigDir({ XDG_CONFIG_HOME: "/x/cfg" }, "/home/me")).toBe(
      join("/x/cfg", "termsg"),
    );
    expect(defaultConfigDir({ XDG_CONFIG_HOME: "" }, "/home/me")).toBe("/home/me/.config/termsg");
    expect(defaultConfigDir({}, "/home/me")).toBe("/home/me/.config/termsg");
  });
});

describe("parseConfig", () => {
  test("reads connected services with their account and fields", () => {
    const config = parseConfig(
      JSON.stringify({ services: { slack: { account: "bot", fields: { workspace: "a" } } } }),
    );
    expect([...config.services]).toEqual([
      ["slack", { account: "bot", fields: { workspace: "a" } }],
    ]);
  });

  test.each([
    ["not json", "{"],
    ["no services object", "[]"],
    ["an unknown service", JSON.stringify({ services: { myspace: { account: "a", fields: {} } } })],
    ["a missing account", JSON.stringify({ services: { slack: { fields: {} } } })],
    [
      "a non-string field",
      JSON.stringify({ services: { slack: { account: "a", fields: { n: 1 } } } }),
    ],
  ])("rejects %s", (_what, text) => {
    expect(() => parseConfig(text)).toThrow(ConfigError);
  });
});
