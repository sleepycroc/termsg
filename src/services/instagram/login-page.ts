import type { CdpSession } from "../../auth/cdp.ts";
import { parseClientHints, type ClientHints } from "./web/browser-headers.ts";
import { isRecord } from "./wire.ts";

const LOGGED_IN_PATHS = [
  /^\/$/,
  /^\/direct\/inbox\/?$/,
  /^\/direct\/t\/[^/]+\/?$/,
  /^\/accounts\/onetap\/?$/,
];

/** Whether `url` is a page Instagram shows only once logged in, on the login page's site. */
export function isLoggedInUrl(url: string, loginUrl: string): boolean {
  if (!URL.canParse(url)) return false;
  const page = new URL(url);
  return (
    page.origin === new URL(loginUrl).origin &&
    LOGGED_IN_PATHS.some((path) => path.test(page.pathname))
  );
}

/**
 * Runs in every document of the login page before its own scripts: once a dialog offers to
 * decline the optional cookies, it clicks that button, and it stops watching after a minute.
 */
export const DECLINE_COOKIES_SCRIPT = `(() => {
  const decline = /decline optional cookies|only allow essential cookies|선택 사항 쿠키 거부|선택적 쿠키 거부|필수 쿠키만 허용/i;
  const click = () => {
    for (const button of document.querySelectorAll('[role="dialog"] button, [role="dialog"] [role="button"]')) {
      if (decline.test(button.textContent || "")) {
        button.click();
        return true;
      }
    }
    return false;
  };
  const observer = new MutationObserver(() => {
    if (click()) observer.disconnect();
  });
  observer.observe(document, { childList: true, subtree: true });
  setTimeout(() => observer.disconnect(), 60000);
})();`;

/** Instagram switches to its narrow mobile layout below this width. */
const DESKTOP_WIDTH = 1280;

export async function evaluate(session: CdpSession, expression: string): Promise<unknown> {
  const result = await session.call("Runtime.evaluate", { expression, returnByValue: true });
  const inner = isRecord(result) ? result["result"] : undefined;
  return isRecord(inner) ? inner["value"] : undefined;
}

/** Lays the page out at desktop width when its window is narrower (a headless one is 800 wide). */
export async function requestDesktopLayout(session: CdpSession): Promise<void> {
  const width = await evaluate(session, "innerWidth");
  if (typeof width === "number" && width >= DESKTOP_WIDTH) return;
  await session.call("Emulation.setDeviceMetricsOverride", {
    width: DESKTOP_WIDTH,
    height: 0,
    deviceScaleFactor: 0,
    mobile: false,
  });
}

export const BROWSER_INFO_TEXT =
  "브라우저에서 크롬 정보를 읽지 못했어요. /연결 인스타 를 다시 해 주세요";

/**
 * `navigator.userAgentData`'s low-entropy part with the page's touch points, pixel ratio, inner
 * width and color scheme as JSON, or `""` where the page has no `userAgentData` (about:blank, plain
 * http).
 */
export const CLIENT_HINTS = `(() => {
  const data = navigator.userAgentData;
  return data ? JSON.stringify({
    brands: data.brands,
    platform: data.platform,
    mobile: data.mobile,
    maxTouchPoints: navigator.maxTouchPoints,
    devicePixelRatio: window.devicePixelRatio,
    innerWidth: window.innerWidth,
    colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  }) : "";
})()`;

/** The live browser's UA, which the login's requests carry as it is; valid on about:blank. */
export async function liveUserAgent(session: CdpSession): Promise<string | undefined> {
  const userAgent = await evaluate(session, "navigator.userAgent");
  return typeof userAgent === "string" && userAgent !== "" ? userAgent : undefined;
}

/**
 * The live page's client hints with its touch points, pixel ratio, inner width and color scheme
 * (#97 R3), or `undefined` when the page cannot give them all; read on an HTTPS page only.
 */
export async function readClientHints(session: CdpSession): Promise<ClientHints | undefined> {
  const text = await evaluate(session, CLIENT_HINTS);
  const hints = parseClientHints(typeof text === "string" ? text : undefined);
  const complete =
    hints?.maxTouchPoints !== undefined &&
    hints.devicePixelRatio !== undefined &&
    hints.innerWidth !== undefined &&
    hints.colorScheme !== undefined;
  return complete ? hints : undefined;
}

export async function watchNavigations(
  session: CdpSession,
  navigated: (url: string) => void,
): Promise<void> {
  session.on("Page.frameNavigated", (params) => {
    const frame = params["frame"];
    if (isRecord(frame) && frame["parentId"] === undefined && typeof frame["url"] === "string") {
      navigated(frame["url"]);
    }
  });
  await session.call("Page.enable");
}
