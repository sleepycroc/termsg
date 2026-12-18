import { describe, expect, test } from "bun:test";
import { inboxPage } from "./fake-gateway.test-support.ts";
import { parsePageConfig } from "./page-config.ts";

describe("inbox page config", () => {
  test("reads the request tokens, the viewer's name and ids, and the socket's ids", () => {
    expect(parsePageConfig(inboxPage(), () => "random")).toEqual({
      dtsg: "dtsg-qa",
      lsd: "lsd-qa",
      deviceId: "device-qa-1",
      webAppId: "936619743392459",
      username: "owner.ig",
      viewerEimu: "9111",
      appId: "936619743392459",
      viewerFbid: "17841400000000111",
    });
  });

  test("makes up a device id when the page has none", () => {
    const page = inboxPage().replace('"IGDMqttWebDeviceID"', '"Other"');

    expect(parsePageConfig(page, () => "random")?.deviceId).toBe("random");
  });

  test("keeps IG_USER_EIMU only when PolarisViewer's fbid is NON_FACEBOOK_USER_ID", () => {
    const page = inboxPage().replace(
      '"NON_FACEBOOK_USER_ID":"17841400000000111"',
      '"NON_FACEBOOK_USER_ID":"5"',
    );

    expect(parsePageConfig(page, () => "random")?.viewerEimu).toBeUndefined();
  });

  test("a page without the socket's entries still serves GraphQL", () => {
    const page = inboxPage().replace('"DGWWebConfig"', '"Other"');

    expect(parsePageConfig(page, () => "random")).toMatchObject({
      dtsg: "dtsg-qa",
      appId: undefined,
    });
  });

  test("a page without PolarisViewer is a logged-out page", () => {
    expect(parsePageConfig("<html>logged out</html>", () => "random")).toBeUndefined();
  });

  test("names the missing request tokens of a logged-in page instead of guessing", () => {
    const page = inboxPage().replace('"LSD"', '"Other"').replace('"DTSGInitData"', '"Other2"');

    expect(() => parsePageConfig(page, () => "random")).toThrow(
      "the Instagram inbox page lacks DTSGInitData.token, LSD.token",
    );
  });
});
