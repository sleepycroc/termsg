import { describe, expect, test } from "bun:test";
import { inboxPage } from "./fake-gateway.test-support.ts";
import { parsePageConfig } from "./page-config.ts";

describe("inbox page config", () => {
  test("reads the app ids, device id, viewer fbid and the request tokens", () => {
    expect(parsePageConfig(inboxPage(), () => "random")).toEqual({
      appId: "936619743392459",
      deviceId: "device-qa-1",
      viewerFbid: "17841400000000111",
      dtsg: "dtsg-qa",
      lsd: "lsd-qa",
      webAppId: "936619743392459",
    });
  });

  test("makes up a device id when the page has none", () => {
    const page = inboxPage().replace('"IGDMqttWebDeviceID"', '"Other"');

    expect(parsePageConfig(page, () => "random").deviceId).toBe("random");
  });

  test("names every missing entry instead of guessing", () => {
    expect(() => parsePageConfig("<html>logged out</html>", () => "random")).toThrow(
      "the Instagram inbox page lacks DGWWebConfig.appId, PolarisViewer.data.fbid, DTSGInitData.token, LSD.token",
    );
  });
});
