import { afterEach, describe, expect, test } from "bun:test";
import { startHarness, type Harness } from "./realtime/harness.test-support.ts";

const INBOX_MS = 30_000;
const BROWSER = { userAgent: "Mozilla/5.0 (Macintosh) Chrome/140.0.0.0" };

let h: Harness;

afterEach(async () => {
  await h.stop();
});

describe("instagram realtime without the page's viewer", () => {
  test("takes the viewer's fbid from the first inbox thread", async () => {
    h = await startHarness(BROWSER);
    if (h.slide !== undefined) h.slide.pageViewer = false;
    await h.openLive();

    expect(h.gateway.upgrades[0]?.query.get("x-dgw-uuid")).toBe("9111");
  });

  test("polls only when neither the page nor the inbox names it", async () => {
    h = await startHarness(BROWSER);
    const slide = h.slide;
    if (slide === undefined) throw new Error("a browser session has the GraphQL mock");
    slide.pageViewer = false;
    slide.threads.splice(0, 1, {
      ...slide.threads[0],
      id: "17840001",
      longId: "1",
      users: [],
      messages: [],
      noViewer: true,
    });
    await h.adapter.listChats();
    h.subscribe();

    await h.mock.waits.requested(INBOX_MS);
    expect(h.gateway.count("upgrade")).toBe(0);
    expect(h.mock.waits.isPending(1_000)).toBe(false);
  });
});
