import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Credentials } from "../../core/adapter.ts";
import { createInstagramAdapter } from "./adapter.ts";
import {
  COOKIES,
  inbox,
  startInstagramMock,
  tempContext,
  type InstagramMock,
} from "./mock.test-support.ts";

const INBOX = "/api/v1/direct_v2/inbox/";
const BROWSER_UA = "Mozilla/5.0 (Macintosh) Chrome/140.0.0.0 Safari/537.36";
const DEVICE = { mid: "mid-1", ig_did: "did-1", rur: '"CLN\\054111\\0541:aa"' };

let mock: InstagramMock;
let ctx: Awaited<ReturnType<typeof tempContext>>;
let saved: Credentials[];

beforeEach(async () => {
  mock = startInstagramMock();
  saved = [];
  const base = await tempContext();
  ctx = {
    ...base,
    credentials: { ...COOKIES, userAgent: BROWSER_UA, deviceCookies: JSON.stringify(DEVICE) },
    saveCredentials: async (update) => {
      saved.push(update);
    },
  };
});

afterEach(async () => {
  await mock.stop();
  await ctx.cleanup();
});

const withCookies = (setCookies: readonly string[]) => {
  const headers = new Headers();
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return Response.json(inbox([]), { headers });
};

describe("the Instagram adapter with a browser login's session", () => {
  test("sends the stored browser UA and the device cookies after the session cookies", async () => {
    mock.handle("GET", INBOX, () => inbox([]));
    await createInstagramAdapter(ctx, mock.options).listChats();

    const [request] = mock.requests;
    expect(request?.headers.get("user-agent")).toBe(BROWSER_UA);
    expect(request?.headers.get("cookie")).toBe(
      `sessionid=${COOKIES.sessionid}; csrftoken=${COOKIES.csrftoken}; ds_user_id=111; ` +
        `mid=mid-1; ig_did=did-1; rur=${DEVICE.rur}`,
    );
  });

  test("persists a rotated csrftoken and rur and uses them from the next request", async () => {
    let calls = 0;
    mock.handle("GET", INBOX, () => {
      calls += 1;
      return calls === 1
        ? withCookies([
            "csrftoken=csrf-new; Domain=.instagram.com; Path=/; Secure",
            'rur="NAO\\054111\\0542:bb"; Domain=.instagram.com; Path=/; HttpOnly',
          ])
        : Response.json(inbox([]));
    });
    const adapter = createInstagramAdapter(ctx, mock.options);
    await adapter.listChats();
    await adapter.listChats();

    expect(saved).toEqual([
      {
        csrftoken: "csrf-new",
        deviceCookies: JSON.stringify({ ...DEVICE, rur: '"NAO\\054111\\0542:bb"' }),
      },
    ]);
    const second = mock.requests[1]?.headers;
    expect(second?.get("x-csrftoken")).toBe("csrf-new");
    expect(second?.get("cookie")).toContain("csrftoken=csrf-new;");
    expect(second?.get("cookie")).toContain('rur="NAO\\054111\\0542:bb"');
  });

  test("a Set-Cookie repeating the stored values saves nothing", async () => {
    mock.handle("GET", INBOX, () =>
      withCookies([`csrftoken=${COOKIES.csrftoken}; Path=/`, `rur=${DEVICE.rur}`]),
    );
    await createInstagramAdapter(ctx, mock.options).listChats();
    expect(saved).toEqual([]);
  });
});
