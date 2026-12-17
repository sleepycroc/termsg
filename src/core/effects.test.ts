import { describe, expect, test } from "bun:test";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import type { Adapter } from "./adapter.ts";
import { runEffect } from "./effects.ts";
import { AdapterError } from "./errors.ts";
import { only, rejection } from "./fixtures.test-support.ts";
import type { Step } from "./navigation.ts";
import { reduce, start } from "./navigator.ts";
import { chatId, messageId, type ServiceId } from "./types.ts";

const demo = () => createDemoAdapters(() => new Date("2026-12-16T12:00:00+09:00"));

function failing(error: Error): Adapter {
  const reject = async (): Promise<never> => {
    throw error;
  };
  return {
    listChats: reject,
    fetchMessages: reject,
    send: reject,
    subscribe: () => () => undefined,
    close: async () => undefined,
  };
}

function withAdapter(service: ServiceId, adapter: Adapter): ReadonlyMap<ServiceId, Adapter> {
  return new Map([...demo(), [service, adapter]]);
}

async function settle(step: Step, adapters: ReadonlyMap<ServiceId, Adapter>): Promise<Step> {
  let current = step;
  const output = [...step.output];
  for (const effect of step.effects) {
    current = reduce(current.state, await runEffect(effect, adapters));
    output.push(...current.output);
  }
  return { ...current, output };
}

describe("runEffect", () => {
  test("drives the navigator end to end over the demo adapters", async () => {
    const adapters = demo();
    const home = await settle(start(), adapters);
    expect(only(home, "chatList")[0]?.entries.length).toBe(12);

    const list = await settle(reduce(home.state, { kind: "line", line: "/카톡" }), adapters);
    const chat = await settle(reduce(list.state, { kind: "line", line: "엄마" }), adapters);
    expect(only(chat, "block")[0]?.messages.map((m) => m.text)).toContain("밥 먹었니");

    const sent = await settle(reduce(chat.state, { kind: "line", line: "응" }), adapters);
    const [block] = only(sent, "block");
    expect(block?.title?.chat.title).toBe("엄마");
    expect(block?.messages.at(-1)?.text).toBe("응");
  });

  test("an older page passes before to the adapter and echoes it back", async () => {
    const pages: unknown[] = [];
    const kakao = demo().get("kakao");
    if (kakao === undefined) throw new Error("no demo kakao adapter");
    const adapters = withAdapter("kakao", {
      ...kakao,
      fetchMessages: async (id, page) => {
        pages.push(page);
        return kakao.fetchMessages(id, page);
      },
    });
    const before = messageId("kakao-1-25");
    const input = await runEffect(
      { kind: "loadMessages", service: "kakao", chatId: chatId("kakao-1"), limit: 2, before },
      adapters,
    );
    expect(pages).toEqual([{ limit: 2, before }]);
    expect(input).toMatchObject({ kind: "messagesLoaded", before });
    if (input.kind !== "messagesLoaded") throw new Error("expected messages");
    expect(input.messages.map((m) => m.text)).toEqual(["오늘 늦어요", "알겠어"]);
  });

  test("home keeps the services that loaded and reports the ones that failed", async () => {
    const adapters = withAdapter("mail", failing(new AdapterError("auth", "expired")));
    const input = await runEffect({ kind: "loadHome" }, adapters);
    expect(input).toMatchObject({
      kind: "homeLoaded",
      failures: [{ service: "mail", kind: "auth", message: "expired" }],
    });
    expect(input.kind === "homeLoaded" && input.chats.some((c) => c.service === "mail")).toBe(
      false,
    );
  });

  test("a typed failure becomes effectFailed", async () => {
    const effect = { kind: "send", service: "kakao", chatId: chatId("x"), text: "hi" } as const;
    const adapters = withAdapter("kakao", failing(new AdapterError("uncertain", "timeout")));
    expect(await runEffect(effect, adapters)).toEqual({
      kind: "effectFailed",
      effect,
      failure: { service: "kakao", kind: "uncertain", message: "timeout" },
    });
  });

  test("a service that is not connected is unavailable", async () => {
    const effect = { kind: "loadChats", service: "slack" } as const;
    expect(await runEffect(effect, new Map())).toMatchObject({
      kind: "effectFailed",
      failure: { service: "slack", kind: "unavailable" },
    });
  });

  test("an adapter without search is reported as unsupported", async () => {
    const result = await runEffect(
      { kind: "search", scope: "discord", query: "회식" },
      withAdapter("discord", failing(new AdapterError("network", "unused"))),
    );
    expect(result).toMatchObject({ failures: [{ service: "discord", kind: "unsupported" }] });
  });

  test("an untyped error is a bug and propagates", async () => {
    const adapters = withAdapter("kakao", failing(new TypeError("boom")));
    const error = await rejection(runEffect({ kind: "loadChats", service: "kakao" }, adapters));
    expect(error).toBeInstanceOf(TypeError);
  });
});
