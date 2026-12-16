import { AdapterError } from "../../core/errors.ts";
import type { AxNode } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO, ROLE } from "./ax-map.ts";
import type { KakaoApp, KakaoSession } from "./session.ts";
import { readTranscript, type Bubble } from "./transcript.ts";
import { findFirst } from "./tree.ts";
import { findComposer } from "./windows.ts";

export type SendProof = "bubble" | "composer_cleared";

const MATCH_PREFIX = 40;

/** Whitespace-normalised opening of a text, so folded or link-carded bubbles still match. */
function head(text: string): string {
  return text.normalize("NFC").split(/\s+/).join(" ").trim().slice(0, MATCH_PREFIX);
}

/** The composer's text, the placeholder counting as empty; `undefined` when unreadable. */
function composerText(composer: AxNode): string | undefined {
  const value = composer.string("AXValue");
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed === KAKAO.composerPlaceholder ? "" : trimmed;
}

function outgoingMatches(bubbles: readonly Bubble[], text: string): number {
  const wanted = head(text);
  return bubbles.filter((bubble) => bubble.mine && head(bubble.text) === wanted).length;
}

function notSent(message: string): AdapterError {
  return new AdapterError("not_sent", message);
}

/**
 * Types `text` into the chat window's composer and presses 전송 (or Return), then
 * judges by the chat itself: a new outgoing bubble with the text, or a composer that
 * KakaoTalk emptied. Never resends.
 */
export async function sendText(
  session: KakaoSession,
  { pid }: KakaoApp,
  window: AxNode,
  text: string,
): Promise<SendProof> {
  const composer = findComposer(window);
  if (composer === undefined) throw notSent("the chat window has no message composer");
  const draft = composerText(composer);
  if (draft === undefined) throw notSent("the composer could not be read");
  if (draft !== "") throw notSent("the composer holds a draft; it was left untouched");

  const tail = () => readTranscript(window, BUDGET.watchRows, session.deps.now());
  const before = outgoingMatches(tail(), text);
  composer.set("AXFocused", true);
  if (!composer.set("AXValue", text)) throw notSent("the composer did not accept the text");

  const button = findFirst(
    window,
    (node) =>
      node.string("AXRole") === ROLE.button && node.string("AXTitle") === KAKAO.sendButtonTitle,
    { budget: BUDGET.window },
  );
  // 전송 often reports an error and still sends, so the press result is not a verdict.
  if (button === undefined) session.deps.system.pressReturn(pid);
  else button.perform("AXPress");

  const proof = await session.waitFor((): SendProof | undefined => {
    if (outgoingMatches(tail(), text) > before) return "bubble";
    return composerText(composer) === "" ? "composer_cleared" : undefined;
  });
  if (proof !== undefined) return proof;

  const left = composerText(composer);
  if (left !== undefined && head(left) === head(text)) {
    composer.set("AXValue", "");
    throw notSent("the text stayed in the composer and was cleared");
  }
  throw new AdapterError(
    "uncertain",
    "KakaoTalk did not confirm the message; check the chat before sending again",
  );
}
