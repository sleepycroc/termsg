import type { CdpSession } from "../../auth/cdp.ts";
import type { LoginState } from "../../auth/cookie-login.ts";
import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import type { BrowserMatch } from "./login-envelope.ts";
import { evaluate } from "./login-page.ts";
import { actorText, PAGE_VERSION, provenPage, type PageConfig } from "./realtime/page-config.ts";
import { htmlScripts, type PageScripts } from "./realtime/page-parse.ts";
import type { ClientHints, HeaderValues } from "./web/browser-headers.ts";
import { jarOf } from "./web/cookie-jar.ts";
import { fingerprintText, readPage, type Fingerprint, type PageSource } from "./web/fingerprint.ts";
import { noTokens, otherHost, unprovenPage, verdictError, verdictOf } from "./web/verdicts.ts";
import { isRecord } from "./wire.ts";

export const INBOX_NOT_OPENED_TEXT = "인스타 받은편지함 페이지가 열리지 않았어요";
export const ONETAP_TEXT = "인스타가 로그인 확인 화면에서 넘어가지 않았어요";
const TICK_BUDGET = 30;
const DOM_SCRIPTS = `(() => {
  const scripts = [...document.querySelectorAll('script[type="application/json"]')];
  return JSON.stringify({
    json: scripts.map((script) => script.textContent || ""),
    sjs: scripts.filter((script) => script.hasAttribute("data-sjs")).length,
    eqmc: document.getElementById("__eqmc")?.textContent ?? null,
    title: document.title,
    bytes: document.documentElement.outerHTML.length,
  });
})()`;

/** What a capture step leaves the login with: keep ticking, a challenge to pass, or the fields. */
export type CaptureStep =
  | { readonly kind: "wait" }
  | { readonly kind: "challenge"; readonly url: string }
  | { readonly kind: "done"; readonly fields: Credentials };

export interface CaptureOptions {
  readonly inboxUrl: string;
  /** The login's cookie domain; the inbox must stay on it. */
  readonly domain: string;
  readonly now: () => number;
  readonly randomId: () => string;
  /** The login's passive record of the page's own GraphQL requests (`browserEnvelope`). */
  readonly browser: { match(loaderId: string | undefined, page: PageConfig): BrowserMatch };
  /** The login's one read of the client hints (#97 R3); it throws when they were never read. */
  readonly hints: () => ClientHints;
  /** The login's passive record of the header values each document's requests sent (#97 R2). */
  readonly sent: { of(loaderId: string | undefined): HeaderValues | undefined };
}

interface MainFrame {
  readonly id: string;
  readonly url: string;
  /** The loader of the document the frame shows now. */
  readonly loaderId: string | undefined;
}

export async function mainFrame(session: CdpSession): Promise<MainFrame> {
  const result = await session.call("Page.getFrameTree");
  const tree = isRecord(result) ? result["frameTree"] : undefined;
  const main = isRecord(tree) && isRecord(tree["frame"]) ? tree["frame"] : {};
  const { id, url, loaderId } = main;
  return {
    id: typeof id === "string" ? id : "",
    url: typeof url === "string" ? url : "",
    loaderId: typeof loaderId === "string" ? loaderId : undefined,
  };
}

/** The main document as the browser received it, else its DOM's JSON scripts after load. */
async function documentOf(
  session: CdpSession,
  frame: { readonly id: string; readonly url: string },
): Promise<{ readonly scripts: PageScripts; readonly source: PageSource }> {
  try {
    const result = await session.call("Page.getResourceContent", {
      frameId: frame.id,
      url: frame.url,
    });
    const content = isRecord(result) ? result["content"] : undefined;
    if (typeof content !== "string") throw new Error("no content");
    const html =
      isRecord(result) && result["base64Encoded"] === true
        ? Buffer.from(content, "base64").toString("utf8")
        : content;
    return { scripts: htmlScripts(html), source: "resource" };
  } catch {
    const text = await evaluate(session, DOM_SCRIPTS);
    const dom: unknown = typeof text === "string" ? JSON.parse(text) : undefined;
    const json =
      isRecord(dom) && Array.isArray(dom["json"])
        ? dom["json"].filter((s) => typeof s === "string")
        : [];
    const number = (key: string) => (isRecord(dom) && typeof dom[key] === "number" ? dom[key] : 0);
    const field = (key: string) =>
      isRecord(dom) && typeof dom[key] === "string" ? dom[key] : undefined;
    const scripts = {
      json,
      sjs: number("sjs"),
      eqmc: field("eqmc"),
      title: field("title")?.slice(0, 60),
      bytes: number("bytes"),
    };
    return { scripts, source: "dom" };
  }
}

const emptyPrint = (path: string): Fingerprint => ({
  source: "resource",
  path,
  status: undefined,
  navigation: true,
  bytes: 0,
  jsonScripts: 0,
  sjsScripts: 0,
  found: [],
  title: undefined,
});

/**
 * Reads the inbox page in the login's own browser, one step per login tick and never by sleeping:
 * it listens for `Page.loadEventFired` before navigating (unless the main frame already shows the
 * loaded inbox), then judges the frame's final URL by the redirect rules, reads the received main
 * document (`Page.getResourceContent`, else the DOM's JSON scripts), and returns the page config,
 * the domain's whole cookie jar of that tick, the login's client hints and the `accept` and
 * `accept-language` the read document's navigation and first GraphQL `fetch` sent. A second
 * `/accounts/onetap/`, a page without tokens, a page `provenPage` does not accept for the jar's
 * `ds_user_id`, or 30 ticks without a loaded page fail the login, with nothing stored. The stored
 * config also says whether the read document's own first GraphQL request, when the browser sent
 * one, carried the same `__dyn` and `__csr` (`options.browser`).
 */
export function inboxCapture(session: CdpSession, options: CaptureOptions) {
  let ticks = 0;
  let started = false;
  let loaded = false;
  let onetap = false;
  let path = "";
  const stop = session.on("Page.loadEventFired", () => {
    loaded = true;
  });
  /** The loader of the document the frame showed when the capture navigated away from it. */
  let previousLoader: string | undefined;
  const open = async () => {
    loaded = false;
    previousLoader = (await mainFrame(session)).loaderId;
    await session.call("Page.navigate", { url: options.inboxUrl });
  };

  const step = async (state: LoginState): Promise<CaptureStep> => {
    ticks += 1;
    if (ticks > TICK_BUDGET) {
      throw new AdapterError(
        "unavailable",
        `${INBOX_NOT_OPENED_TEXT} ${fingerprintText(emptyPrint(path))}`,
      );
    }
    if (!started) {
      started = true;
      const frame = await mainFrame(session);
      const inbox = new URL(options.inboxUrl);
      const there =
        URL.canParse(frame.url) &&
        new URL(frame.url).origin === inbox.origin &&
        new URL(frame.url).pathname === inbox.pathname;
      if (there && (await evaluate(session, "document.readyState")) === "complete") loaded = true;
      else await open();
      return { kind: "wait" };
    }
    if (!loaded) return { kind: "wait" };
    const frame = await mainFrame(session);
    if (frame.loaderId !== undefined && frame.loaderId === previousLoader) {
      // The load event was the previous document's: wait for the navigated one's.
      loaded = false;
      return { kind: "wait" };
    }
    const url = new URL(frame.url);
    path = url.pathname;
    if (url.hostname !== options.domain && !url.hostname.endsWith(`.${options.domain}`))
      throw otherHost(url.host);
    const verdict = verdictOf(url.pathname);
    if (verdict === "challenge" || verdict === "checkpoint")
      return { kind: "challenge", url: url.href };
    if (verdict !== undefined) throw verdictError(verdict);
    if (/^\/accounts\/onetap\/?$/.test(url.pathname)) {
      if (onetap) throw new AdapterError("unavailable", ONETAP_TEXT);
      onetap = true;
      await open();
      return { kind: "wait" };
    }
    const { scripts, source } = await documentOf(session, frame);
    const origin = { source, path: url.pathname, status: undefined, navigation: true };
    const { config, fingerprint } = readPage(scripts, origin, options.randomId);
    const jar = jarOf(state.cookies, options.domain);
    if (config === undefined) throw noTokens(fingerprint);
    const dsUserId = jar["ds_user_id"] ?? "";
    const proven = provenPage(config, dsUserId);
    if (proven === undefined) throw unprovenPage(actorText(config, dsUserId), fingerprint);
    const values = options.sent.of(frame.loaderId);
    const fields: Record<string, string> = {
      pageConfig: JSON.stringify({
        ...proven,
        ...options.browser.match(frame.loaderId, proven),
        version: PAGE_VERSION,
        capturedAt: options.now(),
      }),
      cookieJar: JSON.stringify(jar),
      clientHints: JSON.stringify(options.hints()),
    };
    if (values !== undefined) fields["headerValues"] = JSON.stringify(values);
    return { kind: "done", fields };
  };
  return { step, stop };
}
