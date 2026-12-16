import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Frame } from "../../platform/macos/ax-node.ts";
import {
  FakeAxNode,
  FakeSystem,
  FakeWorld,
  type FakeProps,
} from "../../platform/macos/fake-ax.test-support.ts";
import type { KakaoDeps } from "./session.ts";

export const WINDOW: Frame = { x: 100, y: 50, width: 400, height: 600 };
export const NOW = new Date(2026, 11, 16, 21, 0);
const SIDE_FRAMES = {
  mine: { x: 330, y: 0, width: 150, height: 30 },
  theirs: { x: 160, y: 0, width: 150, height: 30 },
  center: { x: 200, y: 0, width: 200, height: 20 },
} as const satisfies Record<string, Frame>;

export interface ListRow {
  readonly name: string;
  readonly preview?: string;
  readonly time?: string;
  readonly unread?: number;
}

export interface BubbleSpec {
  readonly text: string;
  readonly side: keyof typeof SIDE_FRAMES;
  readonly sender?: string;
  readonly clock?: string;
}

export class FakeKakao {
  readonly world = new FakeWorld();
  readonly app = new FakeAxNode(this.world, { role: "AXApplication", title: "KakaoTalk" });
  readonly system = new FakeSystem(this.world, this.app);
  readonly cancel = this.node({ role: "AXButton", description: "취소" });
  readonly field = this.node({ role: "AXTextField", subrole: "AXSearchField", value: "" }, [
    this.cancel,
  ]);
  readonly table = this.node({ role: "AXTable" });
  readonly main = this.node({ role: "AXWindow", title: "카카오톡", frame: WINDOW }, [
    this.node({ role: "AXButton", identifier: "chatrooms" }),
    this.field,
    this.node({ role: "AXScrollArea" }, [this.table]),
  ]);
  readonly ticks: (() => Promise<void>)[] = [];

  constructor() {
    this.app.booleans.set("AXFrontmost", false);
    this.focus(this.main);
  }

  node(props: FakeProps, children: readonly FakeAxNode[] = []): FakeAxNode {
    return new FakeAxNode(this.world, props, children);
  }

  focus(window: FakeAxNode): void {
    this.app.links.set("AXFocusedWindow", window);
    this.app.links.set("AXMainWindow", window);
  }

  listRow(row: ListRow): FakeAxNode {
    const labels = [this.node({ role: "AXStaticText", identifier: "_NS:40", value: row.name })];
    if (row.preview !== undefined)
      labels.push(this.node({ role: "AXStaticText", value: row.preview }));
    if (row.time !== undefined) labels.push(this.node({ role: "AXStaticText", value: row.time }));
    if (row.unread !== undefined) {
      labels.push(
        this.node({ role: "AXStaticText", identifier: "Count Label", value: String(row.unread) }),
      );
    }
    return this.node({ role: "AXRow" }, [this.node({ role: "AXCell" }, labels)]);
  }

  setList(rows: readonly ListRow[]): FakeAxNode[] {
    this.table.children = rows.map((row) => this.listRow(row));
    return this.table.children;
  }

  bubbleRow(spec: BubbleSpec): FakeAxNode {
    const frame = SIDE_FRAMES[spec.side];
    const parts: FakeAxNode[] = [];
    if (spec.sender !== undefined)
      parts.push(this.node({ role: "AXStaticText", value: spec.sender }));
    parts.push(this.node({ role: "AXTextArea", value: spec.text, frame }));
    if (spec.clock !== undefined)
      parts.push(this.node({ role: "AXStaticText", value: spec.clock }));
    return this.node({ role: "AXRow" }, [this.node({ role: "AXCell" }, parts)]);
  }

  dateRow(text: string): FakeAxNode {
    return this.node({ role: "AXRow" }, [
      this.node({ role: "AXCell" }, [
        this.node({ role: "AXStaticText", value: text, frame: SIDE_FRAMES.center }),
      ]),
    ]);
  }

  chatWindow(title: string, rows: readonly FakeAxNode[] = [], sendButton = true): ChatWindow {
    const transcript = this.node({ role: "AXTable" }, rows);
    const composer = this.node({ role: "AXTextArea", description: "메시지 입력", value: "" });
    const button = this.node({ role: "AXButton", title: "전송" });
    const window = this.node({ role: "AXWindow", title, frame: WINDOW }, [
      this.node({ role: "AXScrollArea" }, [transcript]),
      composer,
      ...(sendButton ? [button] : []),
    ]);
    return { window, transcript, composer, button };
  }

  deps(stateDir: string): KakaoDeps {
    return {
      system: this.system,
      stateDir,
      now: () => NOW,
      sleep: async () => {},
      every: (_ms, tick) => {
        this.ticks.push(tick);
        return () => {
          this.ticks.splice(this.ticks.indexOf(tick), 1);
        };
      },
    };
  }
}

export interface ChatWindow {
  readonly window: FakeAxNode;
  readonly transcript: FakeAxNode;
  readonly composer: FakeAxNode;
  readonly button: FakeAxNode;
}

/** The room each row opens: by room name, or by row index when titles repeat. */
export type Rooms =
  | Readonly<Record<string, ChatWindow>>
  | ((index: number) => ChatWindow | undefined);

/**
 * Plays KakaoTalk's open route: `AXSelectedText` filters the list, `AXShowMenu` on a
 * cell shows a menu only while the app is in front, and 채팅방 열기 opens the row's room.
 */
export function playOpenRoute(
  kakao: FakeKakao,
  rows: readonly ListRow[],
  rooms: Rooms,
): FakeAxNode[] {
  const all = kakao.setList(rows);
  kakao.field.onSet.set("AXSelectedText", (value) => {
    kakao.table.children = all.filter((_, index) => rows[index]?.name.endsWith(String(value)));
    return true;
  });
  all.forEach((row, index) => {
    const name = rows[index]?.name ?? "";
    const cell = row.children[0];
    cell?.onPerform.set("AXShowMenu", () => {
      if (kakao.app.booleans.get("AXFrontmost") !== true) return false;
      const open = kakao.node({ role: "AXMenuItem", title: "채팅방 열기" });
      const room = typeof rooms === "function" ? rooms(index) : rooms[name.replace(/^.*, /, "")];
      open.onPerform.set("AXPress", () => {
        if (room !== undefined) kakao.focus(room.window);
        cell.children = cell.children.filter((child) => child.strings.get("AXRole") !== "AXMenu");
        return true;
      });
      const menu = kakao.node({ role: "AXMenu" }, [
        open,
        kakao.node({ role: "AXMenuItem", title: "읽음 처리" }),
      ]);
      menu.onPerform.set("AXCancel", () => true);
      cell.children.push(menu);
      return true;
    });
  });
  kakao.cancel.onPerform.set("AXPress", () => {
    kakao.table.children = all;
    return true;
  });
  return all;
}

export async function withStateDir<T>(run: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "termsg-kakao-"));
  try {
    return await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
