import { describe, expect, test } from "bun:test";
import { inboxPage } from "./fake-gateway.test-support.ts";
import { parsePageConfig } from "./page-config.ts";

describe("inbox page config", () => {
  test("reads the app id, mailbox sync params, LightSpeed version and device id", () => {
    expect(parsePageConfig(inboxPage(), () => "random")).toEqual({
      appId: "936619743392459",
      mailboxParams: '{"mailbox_sync":1}',
      version: "9234001234567890",
      deviceId: "device-qa-1",
    });
  });

  test("makes up a device id when the page has none", () => {
    const page = inboxPage().replace('"IGDMqttWebDeviceID"', '"Other"');

    expect(parsePageConfig(page, () => "random").deviceId).toBe("random");
  });

  test("names every missing entry instead of guessing", () => {
    expect(() => parsePageConfig("<html>logged out</html>", () => "random")).toThrow(
      "the Instagram inbox page lacks DGWWebConfig.appId, LSPlatformMessengerSyncParams.mailbox, the LightSpeed version",
    );
  });
});
