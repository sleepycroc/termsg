import { afterEach, describe, expect, test } from "bun:test";
import type { Credentials, LoginContext, LoginStep } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import {
  CAPTCHA_REQUIRED,
  confirmOnPhone,
  discordQrLogin,
  QR_CAPTION,
  QR_EXPIRED,
} from "./qr-login.ts";
import {
  FAKE_TOKEN,
  manualTimers,
  startFakeRemoteAuth,
  TIMEOUT_MS,
  type FakeOptions,
  type FakeRemoteAuth,
} from "./remote-auth.test-support.ts";
import { FINGERPRINT_MISMATCH, PHONE_CANCELLED } from "./remote-auth.ts";

const UA = "termsg-test-agent/1.0";
const WAIT_MS = 2000;
let fake: FakeRemoteAuth | undefined;

afterEach(async () => {
  await fake?.stop();
  fake = undefined;
});

/** A login context that records what the method shows; `shown(n)` waits for the n-th step. */
function loginContext(signal: AbortSignal) {
  const steps: LoginStep[] = [];
  const watchers = new Set<() => void>();
  const refuse = () => Promise.reject(new Error("the QR login never asks"));
  const ctx: LoginContext = {
    credentials: {},
    stateDir: "/nonexistent",
    oauth: {},
    browserPath: undefined,
    userAgent: UA,
    signal,
    log: () => {},
    saveCredentials: async () => {},
    openUrl: async () => {},
    waiting: () => {},
    ask: refuse,
    choose: refuse,
    show(step) {
      steps.push(step);
      for (const watch of watchers) watch();
    },
  };
  const shown = (count: number) =>
    new Promise<LoginStep>((resolve, reject) => {
      const watch = () => {
        const step = steps[count - 1];
        if (step === undefined) return;
        watchers.delete(watch);
        clearTimeout(timer);
        resolve(step);
      };
      const timer = setTimeout(() => reject(new Error(`no step ${count}`)), WAIT_MS);
      watchers.add(watch);
      watch();
    });
  return { ctx, steps, shown };
}

function start(options: FakeOptions = {}) {
  const server = startFakeRemoteAuth(options);
  fake = server;
  const clock = manualTimers();
  const controller = new AbortController();
  const login = discordQrLogin(server.endpoints(clock.timers).remoteAuth);
  const { ctx, steps, shown } = loginContext(controller.signal);
  const result: Promise<Credentials> = login.run(ctx);
  // Each test awaits `result` itself; this only keeps an early rejection from being unhandled.
  result.catch(() => {});
  return { server, clock, controller, result, steps, shown, login };
}

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
};

describe("the Discord QR login", () => {
  test("shows the fingerprint QR, the confirm text, and returns the decrypted user token", async () => {
    const { server, clock, result, shown, login } = start();
    expect(login.notice?.()).toContain("셀프봇");
    const qr = await shown(1);
    const [session] = await server.qrReady(1);
    expect(session?.origin).toBe("https://discord.com");
    expect(session?.userAgent).toBe(UA);
    expect(qr).toEqual({
      kind: "qr",
      data: `https://discord.com/ra/${session?.fingerprint ?? "?"}`,
      caption: QR_CAPTION,
      expiresAt: clock.start + TIMEOUT_MS,
    });
    await server.scan();
    expect(await shown(2)).toEqual({ kind: "text", text: confirmOnPhone("user") });
    server.approve();
    expect(await result).toEqual({ token: FAKE_TOKEN, tokenType: "user" });
    await server.allClosed();
    expect(clock.pending()).toBe(0);
  });

  test("heartbeats on the hello interval and gives up when a heartbeat goes unanswered", async () => {
    const { server, clock, result, shown } = start({ ackHeartbeats: false });
    await shown(1);
    clock.beat();
    await server.heartbeats(1);
    clock.beat();
    const error = await rejection(result);
    expect(error).toBeInstanceOf(AdapterError);
    expect(error).toHaveProperty("kind", "network");
    await server.allClosed();
  });

  test("a fingerprint that is not ours is rejected before any QR is shown", async () => {
    const { server, result, steps } = start({ wrongFingerprint: true });
    expect(await rejection(result)).toHaveProperty("message", FINGERPRINT_MISMATCH);
    expect(steps).toHaveLength(0);
    await server.allClosed();
  });

  test("a cancel from the phone ends the login with its notice", async () => {
    const { server, result, shown } = start();
    await shown(1);
    await server.scan();
    await shown(2);
    server.cancel();
    expect(await rejection(result)).toHaveProperty("message", PHONE_CANCELLED);
  });

  test("close code 4003 regenerates the QR up to three times, then reports the timeout", async () => {
    const { server, result, shown } = start();
    const data = new Set<string>();
    // The first QR and 3 regenerations, written out so a changed limit fails this test.
    for (let qr = 1; qr <= 4; qr += 1) {
      const step = await shown(qr);
      if (step.kind === "qr") data.add(step.data);
      server.expire();
    }
    expect(await rejection(result)).toHaveProperty("message", QR_EXPIRED);
    expect(data.size).toBe(4);
    expect(server.sessions).toHaveLength(4);
    await server.allClosed();
  });

  test("the timeout_ms timer regenerates the QR even when the gateway stays open", async () => {
    const { server, clock, shown } = start();
    await shown(1);
    clock.timeout();
    await shown(2);
    expect(server.sessions).toHaveLength(2);
    expect(server.sessions[0]?.closed).toBe(true);
  });

  test("a captcha on the ticket exchange points to manual entry", async () => {
    const { server, result, shown } = start({ captcha: true });
    await shown(1);
    await server.scan();
    server.approve();
    expect(await rejection(result)).toHaveProperty("message", CAPTCHA_REQUIRED);
  });

  test("an abort closes the socket and stops the timers", async () => {
    const { server, clock, controller, result, shown } = start();
    await shown(1);
    controller.abort(new Error("owner cancelled"));
    expect(await rejection(result)).toHaveProperty("message", "owner cancelled");
    await server.allClosed();
    expect(clock.pending()).toBe(0);
  });
});
