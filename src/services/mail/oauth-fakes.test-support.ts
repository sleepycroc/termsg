import type { SMTPTransportOptions } from "nodemailer";
import type { ProviderEndpoints } from "./login.ts";
import type { TransportFactory } from "./smtp.ts";

export const ISSUED_REFRESH = "refresh-issued-0001";

export type TokenAnswer = { readonly status: number; readonly body: unknown };

/**
 * A mock authorization server on 127.0.0.1. `/authorize` sends the browser straight back to the
 * redirect with a code, as after the owner approves; `/token` answers the code with
 * `ISSUED_REFRESH` and each refresh with the next queued answer, else `access-<n>` for an hour.
 */
export function mockProvider() {
  const authorizations: URLSearchParams[] = [];
  const grants: URLSearchParams[] = [];
  const refreshAnswers: TokenAnswer[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/authorize") {
        authorizations.push(url.searchParams);
        const back = new URL(url.searchParams.get("redirect_uri") ?? "");
        back.searchParams.set("code", "code-1");
        back.searchParams.set("state", url.searchParams.get("state") ?? "");
        return Response.redirect(back.href, 302);
      }
      const form = new URLSearchParams(await request.text());
      grants.push(form);
      if (form.get("grant_type") === "authorization_code") {
        return Response.json({
          access_token: "access-login",
          refresh_token: ISSUED_REFRESH,
          expires_in: 3600,
        });
      }
      const answer = refreshAnswers.shift();
      if (answer !== undefined) return Response.json(answer.body, { status: answer.status });
      return Response.json({ access_token: `access-${grants.length}`, expires_in: 3600 });
    },
  });
  const endpoints: ProviderEndpoints = {
    authorizeUrl: new URL("/authorize", server.url).href,
    tokenUrl: new URL("/token", server.url).href,
  };
  return {
    endpoints,
    authorizations,
    grants,
    refreshAnswers,
    refreshes: () => grants.filter((form) => form.get("grant_type") === "refresh_token"),
    stop: () => server.stop(true),
  };
}

export type MockProvider = ReturnType<typeof mockProvider>;

/** A stand-in browser: GETs the authorize URL and follows the redirect to the login's callback. */
export async function approveInBrowser(url: string): Promise<void> {
  await (await fetch(url)).text();
}

/** What an SMTP login presented: the password, or the XOAUTH2 token nodemailer was given. */
export type SmtpLogin =
  | { readonly kind: "password"; readonly user: string; readonly pass: string }
  | { readonly kind: "xoauth2"; readonly user: string; readonly accessToken: string };

function provision(auth: NonNullable<SMTPTransportOptions["auth"]>): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>();
  const callback = auth.provisionCallback;
  if (callback === undefined) return Promise.reject(new Error("no provisionCallback"));
  callback(auth.user ?? "", false, (error, token) =>
    error === null || error === undefined ? resolve(token ?? "") : reject(error),
  );
  return promise;
}

/** A transport factory that logs in like nodemailer would, recording each login instead of sending. */
export function fakeTransport() {
  const logins: SmtpLogin[] = [];
  const options: SMTPTransportOptions[] = [];
  const login = async (opts: SMTPTransportOptions) => {
    const auth = opts.auth;
    if (auth === undefined) throw new Error("no auth");
    const user = auth.user ?? "";
    logins.push(
      auth.type === "OAuth2"
        ? { kind: "xoauth2", user, accessToken: await provision(auth) }
        : { kind: "password", user, pass: auth.pass ?? "" },
    );
  };
  const createTransport: TransportFactory = (opts) => {
    options.push(opts);
    return {
      sendMail: () => login(opts),
      verify: () => login(opts),
      close() {},
    };
  };
  return { createTransport, logins, options };
}
