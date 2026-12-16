import { AdapterError } from "../../core/errors.ts";
import type { AxNode, AxSystem } from "../../platform/macos/ax-node.ts";
import { BUDGET, KAKAO } from "./ax-map.ts";
import type { ChatListWindow } from "./chat-list.ts";
import { WindowTracker, reopenChatList } from "./windows.ts";

export interface KakaoDeps {
  readonly system: AxSystem;
  readonly stateDir: string;
  readonly now: () => Date;
  readonly sleep: (ms: number) => Promise<void>;
  /** Runs `tick` every `ms` until the returned function is called. */
  readonly every: (ms: number, tick: () => Promise<void>) => () => void;
}

export interface KakaoApp {
  readonly pid: number;
  readonly app: AxNode;
}

export class KakaoSession {
  readonly deps: KakaoDeps;
  readonly windows = new WindowTracker();

  constructor(deps: KakaoDeps) {
    this.deps = deps;
  }

  async connect(): Promise<KakaoApp> {
    const { system } = this.deps;
    if (!system.trusted()) {
      throw new AdapterError(
        "permission",
        "Accessibility access is off for this terminal: allow it in System Settings > Privacy & Security > Accessibility",
      );
    }
    const pid = await system.findPid(KAKAO.processName);
    if (pid === undefined) throw new AdapterError("unavailable", "KakaoTalk is not running");
    const app = system.application(pid);
    if (app.string("AXRole") === undefined) {
      throw new AdapterError(
        "unavailable",
        "KakaoTalk is not answering accessibility requests (is the screen locked?)",
      );
    }
    return { pid, app };
  }

  async chatList(app: AxNode): Promise<ChatListWindow> {
    const shown = this.windows.main(app);
    if (shown !== undefined) return shown;
    const reopened = reopenChatList(app)
      ? await this.waitFor(() => this.windows.main(app))
      : undefined;
    if (reopened === undefined) {
      throw new AdapterError(
        "unavailable",
        "KakaoTalk's chat list was not found: is KakaoTalk signed in with its main window open?",
      );
    }
    return reopened;
  }

  async waitFor<T>(probe: () => T | undefined): Promise<T | undefined> {
    for (let attempt = 0; attempt < BUDGET.waitPolls; attempt += 1) {
      const value = probe();
      if (value !== undefined) return value;
      await this.deps.sleep(BUDGET.waitPauseMs);
    }
    return probe();
  }
}
