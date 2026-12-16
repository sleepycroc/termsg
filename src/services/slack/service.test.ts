import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { rejection } from "../../core/fixtures.test-support.ts";
import { serviceDefinitions } from "../registry.ts";
import { context, startSlackMock, type SlackMock } from "./mock.test-support.ts";
import { createSlackService } from "./service.ts";

let mock: SlackMock;

beforeEach(() => {
  mock = startSlackMock();
  mock.handle("auth.test", () => ({ ok: true, user_id: "U1", user: "owner", team: "Acme" }));
});

afterEach(async () => {
  await mock.stop();
});

describe("slack service", () => {
  test("is registered with its credential fields", () => {
    const slack = serviceDefinitions.find((s) => s.id === "slack");
    expect(slack?.credentials.map((f) => [f.key, f.secret, f.optional ?? false])).toEqual([
      ["userToken", true, false],
      ["appToken", true, true],
    ]);
  });

  test("verify names the account from auth.test", async () => {
    const service = createSlackService(mock.options());
    expect(await service.verify(context({ userToken: "xoxp-owner" }))).toEqual({
      account: "owner @ Acme",
    });
    expect(mock.callsTo("auth.test")[0]?.authorization).toBe("Bearer xoxp-owner");
  });

  test("verify checks the app token by opening a Socket Mode connection", async () => {
    mock.handle("apps.connections.open", () => ({ ok: false, error: "invalid_auth" }));
    const service = createSlackService(mock.options());
    const error = await rejection(
      service.verify(context({ userToken: "xoxp-owner", appToken: "xapp-bad" })),
    );
    expect(error).toMatchObject({ kind: "auth" });
  });

  test("verify rejects a token of the wrong type before calling Slack", async () => {
    const service = createSlackService(mock.options());
    const error = await rejection(service.verify(context({ userToken: "xoxb-bot" })));
    expect(error).toMatchObject({ kind: "auth" });
    expect(mock.calls).toHaveLength(0);
  });
});
