import { afterEach, describe, expect, test } from "bun:test";
import type { CdpParams, CdpSession } from "../../auth/cdp.ts";
import type { FakePageScript } from "./fake-page.test-support.ts";
import { browserEnvelope } from "./login-envelope.ts";
import { filledOf, HOME, INBOX, runLogin, stopLogin, TOKENS } from "./login.test-support.ts";
import { PAGE, slidePage, storedFixture } from "./web/slide-fixtures.test-support.ts";

afterEach(stopLogin);

const DOCUMENT = slidePage({ tokens: TOKENS, viewer: true });
const FROM_HOME = [HOME, undefined];
type Send = readonly [string, string, string];
const form = (fields: Record<string, string>) =>
  new URLSearchParams({ av: PAGE.eimu, fb_dtsg: TOKENS.dtsg, ...fields }).toString();
const graphql = (fields: Record<string, string>): Send => ["POST", "/api/graphql", form(fields)];
const OURS = { __dyn: PAGE.dyn, __csr: PAGE.csr };
const inboxSends = (...sends: Send[]): Partial<FakePageScript> => ({
  documents: { [INBOX]: { html: DOCUMENT, sends } },
});
const login = async (page: Partial<FakePageScript>) => {
  const run = await runLogin({ navigations: FROM_HOME, page });
  return { run, text: filledOf(run)["pageConfig"] ?? "" };
};

describe("the login compares the page's own GraphQL __dyn and __csr with ours", () => {
  test("the same values store dynEqual and csrEqual yes, and the capture stops listening", async () => {
    const { run, text } = await login(inboxSends(graphql(OURS)));

    expect(JSON.parse(text)).toMatchObject({ dynEqual: true, csrEqual: true, dyn: PAGE.dyn });
    expect(run.fake.methods).toContain("Network.enable");
    expect(run.page.listeners()).toBe(0);
  });

  test("only the document's first GraphQL POST counts; a GET or another path does not", async () => {
    const { text } = await login(
      inboxSends(
        ["GET", "/api/graphql", form({ __dyn: "get-dyn" })],
        ["POST", "/ajax/bz", form({ __dyn: "ajax-dyn" })],
        graphql({ __dyn: "browser-dyn", __csr: PAGE.csr }),
        graphql(OURS),
      ),
    );

    expect(JSON.parse(text)).toMatchObject({ dynEqual: false, csrEqual: true });
  });

  test("a request without __csr is not equal to a page that has one", async () => {
    const { text } = await login(inboxSends(graphql({ __dyn: PAGE.dyn })));

    expect(JSON.parse(text)).toMatchObject({ dynEqual: true, csrEqual: false });
  });

  test("stores only the yes/no flags, never the browser's values", async () => {
    const { text } = await login(
      inboxSends(graphql({ __dyn: "browser-dyn-x", __csr: "browser-csr-x" })),
    );

    expect(JSON.parse(text)).toMatchObject({ dynEqual: false, csrEqual: false });
    expect(text).not.toContain("browser-dyn-x");
    expect(text).not.toContain("browser-csr-x");
  });

  test("the inbox page the browser opened itself counts, as its document is the one read", async () => {
    const run = await runLogin({
      navigations: [INBOX, undefined, undefined],
      page: inboxSends(graphql(OURS)),
    });

    expect(run.page.navigated).toEqual([]);
    expect(JSON.parse(filledOf(run)["pageConfig"] ?? "")).toMatchObject({
      dynEqual: true,
      csrEqual: true,
    });
  });

  test("a GraphQL request of another document, or none at all, stores neither flag", async () => {
    const { text } = await login({
      documents: {
        [HOME]: { html: DOCUMENT, sends: [graphql(OURS)] },
        [INBOX]: { html: DOCUMENT },
      },
    });

    expect(Object.keys(JSON.parse(text))).not.toContain("dynEqual");
    expect(Object.keys(JSON.parse(text))).not.toContain("csrEqual");
  });

  test("only the request of the document that was read counts, by its loader id", () => {
    const listeners: ((params: CdpParams) => void)[] = [];
    const session: CdpSession = {
      call: async () => ({}),
      on: (_, listener) => {
        listeners.push(listener);
        return () => {};
      },
    };
    const watch = browserEnvelope(session, new URL("https://www.instagram.com/api/graphql"));
    const send = (loaderId: string, fields: Record<string, string>) => {
      const bytes = Buffer.from(form(fields)).toString("base64");
      const request = {
        method: "POST",
        url: "https://www.instagram.com/api/graphql",
        postDataEntries: [{ bytes }],
      };
      for (const listener of listeners) listener({ loaderId, request });
    };
    send("L1", { __dyn: "old-dyn", __csr: "old-csr" });
    send("L2", OURS);
    const page = storedFixture(TOKENS, 1);

    expect(watch.match("L1", page)).toEqual({ dynEqual: false, csrEqual: false });
    expect(watch.match("L2", page)).toEqual({ dynEqual: true, csrEqual: true });
    expect(watch.match("L3", page)).toEqual({});
    expect(watch.match(undefined, page)).toEqual({});
  });
});
