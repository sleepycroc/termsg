/** What a realtime socket reports; each event arrives after the factory returned. */
export interface SocketEvents {
  open(): void;
  /** A whole binary message; text messages never arrive. */
  message(data: ArrayBuffer): void;
  error(message: string): void;
  close(code: number, reason: string): void;
}

export interface Socket {
  /** Sends one binary message once the socket is open; before that, nothing. */
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(code: number): void;
}

/**
 * Opens the gateway's socket with these upgrade headers, in wire order and casing: Bun's WebSocket
 * in tests and for mobile sessions, the Chrome helper for a web session.
 */
export type SocketFactory = (
  url: string,
  headers: readonly (readonly [string, string])[],
  events: SocketEvents,
) => Socket;

/**
 * Bun's WebSocket takes upgrade headers as a second argument (`Bun.WebSocketOptions`), but the DOM
 * typing other packages load hides that overload, so the constructor is called through `Reflect`.
 */
export const bunSocket: SocketFactory = (url, headers, events) => {
  const socket: unknown = Reflect.construct(WebSocket, [
    url,
    { headers: Object.fromEntries(headers) },
  ]);
  if (!(socket instanceof WebSocket)) throw new Error("WebSocket did not construct");
  socket.binaryType = "arraybuffer";
  socket.addEventListener("open", () => events.open());
  socket.addEventListener("message", (event) => {
    if (event.data instanceof ArrayBuffer) events.message(event.data);
  });
  socket.addEventListener("error", (event) =>
    events.error(
      "message" in event && typeof event.message === "string" ? event.message : "socket error",
    ),
  );
  socket.addEventListener("close", (event) => events.close(event.code, event.reason));
  return {
    send(bytes) {
      if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
    },
    close(code) {
      if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
        socket.close(code);
      }
    },
  };
};
