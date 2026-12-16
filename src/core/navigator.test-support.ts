import { chat, feed, only, type } from "./fixtures.test-support.ts";
import type { Step } from "./navigation.ts";
import { start } from "./navigator.ts";
import type { Chat } from "./types.ts";

export const mom = chat("kakao", "엄마", 2, 300);
const momFriend = chat("kakao", "엄마친구", 0, 100);
export const uniClass = chat("kakao", "대학동기방", 5, 200);
export const highClass = chat("kakao", "고등동기방", 0, 50);
export const general = chat("slack", "#general", 3, 400);
export const dad = chat("imessage", "아빠", 0, 250);
const quiet = chat("discord", "조용한방", 0);
export const kakaoChats = [highClass, mom, uniClass, momFriend];

export function home(chats: readonly Chat[] = [quiet, mom, general, dad]): Step {
  return feed(start(), { kind: "homeLoaded", chats, failures: [] });
}

export function kakaoList(): Step {
  return feed(type(home(), "/카톡"), { kind: "chatsLoaded", service: "kakao", chats: kakaoChats });
}

export function titles(step: Step): readonly string[] {
  return only(step, "chatList").flatMap((list) => list.entries.map((entry) => entry.chat.title));
}
