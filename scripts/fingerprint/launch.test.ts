import { expect, test } from "bun:test";
import { ownerChanges } from "./launch.ts";

test("the owner guard names every path whose size or mtime moved, or that came or went", () => {
  const before = new Map([
    ["updater.log", "15644:1"],
    ["updater_history.jsonl", "8700:1"],
    ["Crashpad/settings.dat", "40:1"],
    ["Crashpad/old.dmp", "9:1"],
  ]);
  const after = new Map([
    ["updater.log", "15644:2"],
    ["updater_history.jsonl", "8700:1"],
    ["Crashpad/settings.dat", "41:1"],
    ["Crashpad/new.dmp", "9:2"],
  ]);

  expect(ownerChanges(before, new Map(before))).toEqual([]);
  expect(ownerChanges(before, after)).toEqual([
    "Crashpad/new.dmp",
    "Crashpad/old.dmp",
    "Crashpad/settings.dat",
    "updater.log",
  ]);
});
