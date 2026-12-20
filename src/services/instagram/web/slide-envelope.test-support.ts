import type { RecordedRequest } from "../mock.test-support.ts";
import { OWNER, PAGE } from "./slide-fixtures.test-support.ts";

type Form = Readonly<Record<string, string>>;

/** Instagram's not-logged-in answer, in the shape mautrix reads it (`types/error.go:12-19,56`). */
export const NOT_LOGGED_IN = {
  error: 1357001,
  errorSummary: "Not Logged In",
  errorDescription: "Please log in to continue.",
  payload: null,
  redirectTo: "https://www.instagram.com/accounts/login/?next=%2Fdirect%2Finbox%2F",
} as const;

/**
 * The cited minimum a logged-in web client sends (instaloader PR #2795, `instaloadercontext.py:643-650`):
 * `av` is the page's `IG_USER_EIMU`, and `__user` is never the Instagram pk (`ds_user_id`).
 */
export const actorRefused = (form: Form): boolean =>
  form["__user"] === OWNER.id || form["av"] !== PAGE.eimu;

/** The envelope fields a working client may leave out (instaloader does), so only logged. */
const CONTRACT = ["jazoest", "__comet_req", "__req"] as const;

/** The bitmaps of the page the mock serves, with or without its viewer (`PAGE.dyn`, `PAGE.csr`). */
const BITMAPS: readonly (readonly [string, readonly string[]])[] = [
  ["__dyn", [PAGE.dyn, PAGE.dynViewerless]],
  ["__csr", [PAGE.csr]],
];

export const contractGaps = (form: Form): readonly string[] => [
  ...CONTRACT.filter((key) => form[key] === undefined).map((key) => `no ${key}`),
  ...BITMAPS.flatMap(([key, expected]) =>
    expected.includes(form[key] ?? "") ? [] : [`${key} is not the page's`],
  ),
];

const MASKED = new Set(["fb_dtsg", "lsd"]);

export function formLog(r: RecordedRequest): string {
  return Object.entries(r.form)
    .map(([key, value]) => `    form ${key}: ${MASKED.has(key) ? "[masked]" : value}`)
    .join("\n");
}
