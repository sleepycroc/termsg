import { AdapterError } from "../../core/errors.ts";
import { slackApi, type SlackCall } from "./api.ts";
import type { SlackOptions, SlackTokens } from "./config.ts";
import { startRtm } from "./rtm.ts";
import { startSocketMode } from "./socket-mode.ts";
import { stringField, type SlackMessage } from "./wire.ts";

export interface RealtimeHooks {
  readonly call: SlackCall;
  readonly onMessage: (message: SlackMessage) => void;
  readonly onError: (error: unknown) => void;
  /** Fetches what the open chat received since its newest message. */
  readonly catchUp: () => Promise<void>;
}

function urlOf(body: Readonly<Record<string, unknown>>): string {
  const url = stringField(body, "url");
  if (url === undefined) throw new AdapterError("unavailable", "Slack returned no WebSocket URL");
  return url;
}

/**
 * Starts the realtime source `tokens` allow and returns its stop: Socket Mode with an app token,
 * RTM for a session, and polling of the open chat otherwise or once Slack refuses RTM for good
 * (a refused token is reported instead).
 */
export function startRealtime(
  tokens: SlackTokens,
  options: SlackOptions,
  hooks: RealtimeHooks,
): () => void {
  const poll = () => options.pollTicker(() => hooks.catchUp().catch(hooks.onError));
  if (tokens.kind === "user") {
    if (tokens.appToken === undefined) return poll();
    const appCall = slackApi({ token: tokens.appToken }, options);
    const socket = startSocketMode({
      openUrl: async () => urlOf(await appCall("apps.connections.open")),
      onMessage: hooks.onMessage,
      onError: hooks.onError,
      sleep: options.sleep,
    });
    return () => socket.close();
  }
  const headers = { cookie: `d=${tokens.sessionCookie}`, "user-agent": tokens.userAgent };
  let stopPolling: (() => void) | undefined;
  const rtm = startRtm({
    openUrl: async () => urlOf(await hooks.call("rtm.connect")),
    headers,
    onMessage: hooks.onMessage,
    onReconnected: () => void hooks.catchUp().catch(hooks.onError),
    onError: hooks.onError,
    onStopped(error) {
      if (error instanceof AdapterError && error.kind === "permission") stopPolling = poll();
      else hooks.onError(error);
    },
    sleep: options.sleep,
    pingTicker: options.pingTicker,
  });
  return () => {
    rtm.close();
    stopPolling?.();
  };
}
