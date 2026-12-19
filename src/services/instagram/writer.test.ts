import { describe, expect, test } from "bun:test";
import type { Credentials } from "../../core/adapter.ts";
import { credentialWriter } from "./writer.ts";

describe("the credential writer", () => {
  test("saves one at a time and writes the latest state of what arrived meanwhile", async () => {
    const saves: { readonly update: Credentials; readonly done: () => void }[] = [];
    const started = Promise.withResolvers<void>();
    let second = Promise.withResolvers<void>();
    const write = credentialWriter(
      (update) =>
        new Promise<void>((resolve) => {
          saves.push({ update, done: resolve });
          if (saves.length === 1) started.resolve();
          else second.resolve();
        }),
    );

    write({ cookieJar: "1" });
    await started.promise;
    write({ cookieJar: "2", csrftoken: "a" });
    write({ cookieJar: "3" });
    expect(saves).toHaveLength(1);
    saves[0]?.done();
    await second.promise;

    expect(saves.map((save) => save.update)).toEqual([
      { cookieJar: "1" },
      { cookieJar: "3", csrftoken: "a" },
    ]);
    second = Promise.withResolvers<void>();
    saves[1]?.done();
    write({ cookieJar: "4" });
    await second.promise;
    expect(saves.at(-1)?.update).toEqual({ cookieJar: "4" });
  });

  test("a failed save is reported and the next one still runs", async () => {
    const reported: Error[] = [];
    const saved: Credentials[] = [];
    const next = Promise.withResolvers<void>();
    const write = credentialWriter(
      async (update) => {
        saved.push(update);
        if (saved.length === 1) throw new Error("store locked");
        next.resolve();
      },
      (error) => reported.push(error),
    );

    write({ a: "1" });
    write({ a: "2" });
    await next.promise;

    expect(reported.map((error) => error.message)).toEqual(["store locked"]);
    expect(saved).toEqual([{ a: "1" }, { a: "2" }]);
  });
});
