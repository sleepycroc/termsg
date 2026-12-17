import type { AdapterMap } from "../core/effects.ts";
import { createDemoAdapters } from "../services/demo/adapter.ts";
import { runTui } from "./terminal.test-support.ts";

const MOM_TEXTS = [
  "일어났니",
  "네 일어났어요",
  "오늘 비 온대",
  "우산 챙겨",
  "네",
  "아침은 먹었어?",
  "빵 먹었어요",
  "더 챙겨 먹지",
  "주말에 할머니 댁 갈 거야",
  "몇 시에요?",
  "토요일 10시",
  "알겠어요",
  "김치 가져갈래?",
  "네 조금만요",
  "통에 담아 둘게",
  "아빠가 전화하래",
  "이따 할게요",
  "점심은?",
  "김밥 먹었어요",
  "그걸로 되니",
  "배불러요",
  "저녁은 집에서 먹어",
  "오늘 늦어요",
  "알겠어",
  "밥 먹었니",
];

/** 엄마's messages numbered back from the newest, which is 1, as `/이전` labels them. */
export const momBack = (from: number, to: number): string[] =>
  MOM_TEXTS.slice(MOM_TEXTS.length - to, MOM_TEXTS.length - from + 1);

export const demo = () => createDemoAdapters(() => new Date("2026-12-15T21:30:00Z"));

export type Tui = ReturnType<typeof runTui>;

export function launch(adapters: AdapterMap = demo(), chatPageSize?: unknown): Tui {
  const options = { demo: true, mode: "regular" } as const;
  return runTui(
    adapters,
    { columns: 100, rows: 30 },
    chatPageSize === undefined ? options : { ...options, chatPageSize },
    true,
  );
}

const idle = (tui: Tui) => /^─+$/.test(tui.live().top);

export function rowsAfter(tui: Tui, line: string): readonly string[] {
  const rows = tui.live().transcript.map((row) => row.trimEnd());
  const at = rows.lastIndexOf(` ${line}`);
  return at === -1 ? [] : rows.slice(at + 1).filter((row) => row.trim() !== "");
}

export const textOf = (row: string): string => row.replace(/^\S+ \d\d:\d\d {2}/, "");

/** Submits `line` and waits until the rows under it start with `first` and the editor is idle. */
export async function run(tui: Tui, line: string, first: string): Promise<readonly string[]> {
  tui.submit(line);
  await tui.waitFor(() => rowsAfter(tui, line)[0] === first && idle(tui), `${line} -> ${first}`);
  return rowsAfter(tui, line);
}

export async function home(tui: Tui): Promise<void> {
  await tui.waitFor(
    () => tui.screen.text().includes("1. [카톡] 엄마 (2) · 밥 먹었니") && tui.inputLine() === ">",
    "the home timeline",
  );
}

export async function openMom(tui: Tui): Promise<readonly string[]> {
  tui.submit("엄마");
  await tui.waitFor(
    () => rowsAfter(tui, "엄마").at(-1)?.endsWith("밥 먹었니") === true && idle(tui),
    "the opening block",
  );
  return rowsAfter(tui, "엄마");
}
