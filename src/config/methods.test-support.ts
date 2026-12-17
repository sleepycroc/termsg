import type { LoginContext, LoginMethod, ServiceDefinition } from "../core/adapter.ts";
import { AdapterError } from "../core/errors.ts";
import type { ServiceId } from "../core/types.ts";
import { fakeService, GOOD_TOKEN } from "./fixtures.test-support.ts";

export const GOOD_SESSION = "session-s3cret-value";

/**
 * A service with a workspace, a token, a session and an optional mode. `이메일 코드` fills the
 * token, `QR` the session; each skips the other's field and the mode. Either one verifies.
 */
export function twoMethods(
  id: ServiceId,
  overrides: { readonly email?: Partial<LoginMethod>; readonly qr?: Partial<LoginMethod> } = {},
) {
  const runs: { readonly method: string; readonly ctx: LoginContext }[] = [];
  const base = fakeService(id);
  const email: LoginMethod = {
    id: "email",
    label: "이메일 코드",
    fills: ["token"],
    skips: ["session", "mode"],
    provider: () => undefined,
    available: () => true,
    run: async (ctx) => {
      runs.push({ method: "email", ctx });
      return { token: GOOD_TOKEN };
    },
    ...overrides.email,
  };
  const qr: LoginMethod = {
    id: "qr",
    label: "QR",
    fills: ["session"],
    skips: ["token", "mode"],
    provider: () => undefined,
    available: () => true,
    run: async (ctx) => {
      runs.push({ method: "qr", ctx });
      return { session: GOOD_SESSION };
    },
    ...overrides.qr,
  };
  const [workspace, token, mode] = base.credentials;
  const session = { key: "session", label: "Session", secret: true, help: "" };
  const definition: ServiceDefinition = {
    ...base,
    credentials: [workspace, token, session, mode].flatMap((field) =>
      field === undefined ? [] : [field],
    ),
    logins: [email, qr],
    async verify({ credentials }) {
      if (credentials["token"] !== GOOD_TOKEN && credentials["session"] !== GOOD_SESSION) {
        throw new AdapterError("auth", "nothing verifies");
      }
      return { account: `${credentials["workspace"] ?? "?"}-bot` };
    },
  };
  return { definition, runs };
}
