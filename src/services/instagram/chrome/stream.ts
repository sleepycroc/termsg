/** One response body as it streams in from the helper. */
export interface Stream {
  readonly body: ReadableStream<Uint8Array>;
  chunk(bytes: Uint8Array): void;
  end(): void;
  fail(error: unknown): void;
}

/**
 * A body that hands each chunk to its reader only when read, and only then gives its bytes back to
 * the helper as credit, so an unread body pauses its transfer instead of filling memory. A
 * cancelled body aborts its transfer.
 */
export function streamOf(credit: (bytes: number) => void, cancel: () => void): Stream {
  const queue: Uint8Array[] = [];
  let ended = false;
  let failure: { readonly error: unknown } | undefined;
  let waiting: (() => void) | undefined;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        return new Promise<void>((resolve) => {
          const deliver = (): boolean => {
            const next = queue.shift();
            if (next !== undefined) {
              controller.enqueue(next);
              credit(next.length);
            } else if (failure !== undefined) controller.error(failure.error);
            else if (ended) controller.close();
            else return false;
            resolve();
            return true;
          };
          if (!deliver()) {
            waiting = () => {
              if (deliver()) waiting = undefined;
            };
          }
        });
      },
      cancel,
    },
    { highWaterMark: 0 },
  );
  return {
    body,
    chunk(bytes) {
      queue.push(bytes);
      waiting?.();
    },
    end() {
      ended = true;
      waiting?.();
    },
    fail(error) {
      failure = { error };
      waiting?.();
    },
  };
}

const NULL_BODY = new Set([101, 103, 204, 205, 304]);
/** The body arrives decoded, so its encoding and length no longer describe it. */
const DROPPED = new Set(["content-encoding", "content-length"]);

/** The `Response` of a `RES_HEAD`, with every raw header line kept (so each `Set-Cookie` survives). */
export function responseOf(head: unknown, stream: Stream): Response {
  if (
    typeof head !== "object" ||
    head === null ||
    !("status" in head) ||
    typeof head.status !== "number" ||
    !("headers" in head) ||
    !Array.isArray(head.headers)
  ) {
    throw new Error("malformed response head");
  }
  const headers = new Headers();
  for (const line of head.headers) {
    if (typeof line !== "string") continue;
    const at = line.indexOf(":");
    if (at <= 0) continue;
    const name = line.slice(0, at).trim();
    if (!DROPPED.has(name.toLowerCase())) headers.append(name, line.slice(at + 1).trim());
  }
  const body = NULL_BODY.has(head.status) ? null : stream.body;
  if (body === null) stream.end();
  return new Response(body, { status: head.status, headers });
}
