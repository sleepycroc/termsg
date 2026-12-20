import { describe, expect, test } from "bun:test";
import { createInstagramService } from "./service.ts";

describe("the Instagram service definition", () => {
  test("offers one login, 브라우저, always, filling the cookies, UA and the captured page", () => {
    const logins = createInstagramService().logins ?? [];
    expect(logins.map((method) => method.label)).toEqual(["브라우저"]);
    const [login] = logins;
    expect(login?.fills).toEqual([
      "sessionid",
      "csrftoken",
      "ds_user_id",
      "deviceCookies",
      "userAgent",
      "pageConfig",
      "cookieJar",
      "clientHints",
      "headerValues",
    ]);
    expect(login?.skips).toEqual([]);
    expect(login?.available({})).toBe(true);
    expect(login?.provider({})).toBeUndefined();
  });

  test("declares the device cookies, page config and jar as hidden secrets, the UA, hints and header values as hidden fields", () => {
    const fields = createInstagramService().credentials;
    expect(fields.filter((field) => field.hidden === true)).toMatchObject([
      { key: "deviceCookies", secret: true },
      { key: "userAgent", secret: false },
      { key: "pageConfig", secret: true },
      { key: "cookieJar", secret: true },
      { key: "clientHints", secret: false },
      { key: "headerValues", secret: false },
    ]);
  });
});
