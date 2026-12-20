import type { Credentials } from "../../core/adapter.ts";
import { AdapterError } from "../../core/errors.ts";
import { answerOf, classify } from "./failure.ts";
import { deviceOf, IG_PROFILE, profileHeaders, type IgSession } from "./profile.ts";
import { mergeSetCookies } from "./web/cookie-jar.ts";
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

/** `fetcher(request)`; a failure is `network`, except an `AdapterError`, which keeps its own text. */
export async function exchange(fetcher: Fetch, request: Request): Promise<Response> {
  try {
    return await fetcher(request);
  } catch (error) {
    if (error instanceof AdapterError) throw error;
    throw new AdapterError("network", `Instagram could not be reached: ${String(error)}`, {
      cause: error,
    });
  }
}

/** Every cookie value a request carries, for redacting a response shown in an error. */
export function sentSecrets(session: IgSession): readonly string[] {
  return [session.sessionid, session.csrftoken, session.dsUserId, ...Object.values(session.jar)];
}

/**
 * The session with every cookie a response set merged into its jar, and the credentials that
 * changed: `csrftoken` and `deviceCookies` as their own fields, and for a browser login's session
 * the whole `cookieJar`.
 */
export function rotated(
  session: IgSession,
  response: Response,
  now: number,
): { readonly session: IgSession; readonly update: Credentials } | undefined {
  const jar = mergeSetCookies(session.jar, response, now);
  if (jar === session.jar) return undefined;
  const csrftoken = jar["csrftoken"] ?? session.csrftoken;
  const device = deviceOf(jar);
  const update: Record<string, string> = {};
  if (csrftoken !== session.csrftoken) update["csrftoken"] = csrftoken;
  if (JSON.stringify(device) !== JSON.stringify(session.device)) {
    update["deviceCookies"] = JSON.stringify(device);
  }
  if (session.profile === "web") update["cookieJar"] = JSON.stringify(jar);
  return { session: { ...session, jar, csrftoken, device }, update };
}

/**
 * The one session every request of an adapter shares (REST or GraphQL, page loads and the socket):
 * each response's cookies change the next request's, and the changes are reported to `onRotate`.
 */
export interface SessionCell {
  get(): IgSession;
  absorb(response: Response): void;
}

export function sessionCell(
  session: IgSession,
  onRotate?: (update: Credentials) => void,
  now: () => number = Date.now,
): SessionCell {
  let current = session;
  return {
    get: () => current,
    absorb(response) {
      const rotation = rotated(current, response, now());
      if (rotation === undefined) return;
      current = rotation.session;
      if (Object.keys(rotation.update).length > 0) onRotate?.(rotation.update);
    },
  };
}

/**
 * A Direct v2 client for one manual-entry session, on the mobile host. It never retries: polling
 * backs off on `rate_limited`, and a send must never be repeated automatically. The cookies a
 * response sets go into the session cell and change the next requests.
 */
export function igClient(cell: SessionCell, fetcher: Fetch): IgClient {
  const call = async (path: string, init: RequestInit): Promise<JsonObject> => {
    const url = new URL(path, IG_PROFILE.origin);
    const secrets = sentSecrets(cell.get());
    const response = await exchange(
      fetcher,
      new Request(url.href, {
        ...init,
        headers: profileHeaders(cell.get()),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    cell.absorb(response);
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
