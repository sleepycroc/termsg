import { InputClosedError, type AskOptions, type Prompter } from "../config/prompt.ts";

export interface PendingAsk {
  readonly question: string;
  readonly options: AskOptions;
}

/** A `Prompter` answered by the editor: each submitted line answers the question waiting. */
export interface TuiPrompter extends Prompter {
  /** Aborted by `cancel`; the connect flow stops verifying and saves nothing. */
  readonly signal: AbortSignal;
  pending(): PendingAsk | undefined;
  answer(line: string): void;
  /** Rejects the waiting question (and every later one) with `InputClosedError`. */
  cancel(): void;
}

export function tuiPrompter(changed: () => void): TuiPrompter {
  const controller = new AbortController();
  let waiting:
    | { readonly ask: PendingAsk; resolve(line: string): void; reject(error: Error): void }
    | undefined;
  return {
    signal: controller.signal,
    pending: () => waiting?.ask,
    ask(question, options) {
      if (controller.signal.aborted) return Promise.reject(new InputClosedError("cancelled"));
      const { promise, resolve, reject } = Promise.withResolvers<string>();
      waiting = { ask: { question, options }, resolve, reject };
      changed();
      return promise;
    },
    answer(line) {
      const answered = waiting;
      waiting = undefined;
      changed();
      answered?.resolve(line);
    },
    cancel() {
      const cancelled = waiting;
      waiting = undefined;
      controller.abort();
      cancelled?.reject(new InputClosedError("cancelled"));
    },
  };
}
