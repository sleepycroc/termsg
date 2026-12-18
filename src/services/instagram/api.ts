import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { answerOf, classify } from "./failure.ts";
import { originOf, profileHeaders, type IgSession } from "./profile.ts";
import type { JsonObject } from "./wire.ts";

const REQUEST_TIMEOUT_MS = 20_000;

export type Fetch = (request: Request) => Promise<Response>;

export type IgParams = Readonly<Record<string, string | number>>;

export interface IgClient {
  get(path: string, query?: IgParams): Promise<JsonObject>;
  post(path: string, form: IgParams): Promise<JsonObject>;
}

function encode(params: IgParams): URLSearchParams {
  return new URLSearchParams(
    Object.entries(params).map(([key, value]): [string, string] => [key, String(value)]),
  );
}

async function exchange(fetcher: Fetch, request: Request): Promise<Response> {
  try {
    return await fetcher(request);
  } catch (error) {
    throw new AdapterError("network", `Instagram could not be reached: ${String(error)}`, {
      cause: error,
    });
  }
}

/** Every cookie and token value a request carries, for redacting a response shown in an error. */
function sentSecrets(session: IgSession, wwwClaim: string): readonly string[] {
  return [
    session.sessionid,
    session.csrftoken,
    session.dsUserId,
    ...Object.values(session.device),
    ...(wwwClaim === "0" ? [] : [wwwClaim]),
  ];
}

/** The session with the `csrftoken` and `rur` a response set, and the credentials that changed. */
function rotated(
  session: IgSession,
  response: Response,
): { readonly session: IgSession; readonly update: Credentials } | undefined {
  const set = new Map(
    response.headers.getSetCookie().map((line): [string, string] => {
      const [pair = ""] = line.split(";");
      const at = pair.indexOf("=");
      return [pair.slice(0, at).trim(), pair.slice(at + 1).trim()];
    }),
  );
  const csrftoken = set.get("csrftoken") ?? "";
  const rur = set.get("rur") ?? "";
  const update: Record<string, string> = {};
  let next = session;
  if (csrftoken !== "" && csrftoken !== session.csrftoken) {
    next = { ...next, csrftoken };
    update["csrftoken"] = csrftoken;
  }
  if (rur !== "" && rur !== session.device["rur"]) {
    next = { ...next, device: { ...next.device, rur } };
    update["deviceCookies"] = JSON.stringify(next.device);
  }
  return next === session ? undefined : { session: next, update };
}

/**
 * A Direct v2 client for one session, on the session's profile. It never retries: polling backs
 * off on `rate_limited`, and a send must never be repeated automatically. A response that rotates
 * `csrftoken` or `rur` changes the next requests and is reported to `onRotate`; the web profile's
 * `X-IG-WWW-Claim` starts at `0` and follows `x-ig-set-www-claim`, in memory only.
 */
export function igClient(
  session: IgSession,
  fetcher: Fetch,
  onRotate?: (update: Credentials) => void,
): IgClient {
  let current = session;
  let wwwClaim = "0";

  const call = async (path: string, init: RequestInit): Promise<JsonObject> => {
    const url = new URL(path, originOf(current));
    const secrets = sentSecrets(current, wwwClaim);
    const response = await exchange(
      fetcher,
      new Request(url.href, {
        ...init,
        headers: profileHeaders(current, wwwClaim),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    const rotation = rotated(current, response);
    if (rotation !== undefined) {
      current = rotation.session;
      onRotate?.(rotation.update);
    }
    wwwClaim = response.headers.get("x-ig-set-www-claim") || wwwClaim;
    const answer = await answerOf(response);
    const { body } = answer;
    if (response.ok && body !== undefined && body["status"] === "ok") return body;
    throw classify(url.pathname, response, answer, secrets);
  };

  return {
    get: (path, query = {}) => {
      const search = encode(query).toString();
      return call(search === "" ? path : `${path}?${search}`, { method: "GET" });
    },
    post: (path, form) => call(path, { method: "POST", body: encode(form) }),
  };
}
