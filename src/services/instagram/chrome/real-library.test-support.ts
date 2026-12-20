import { installedLibrary } from "./install.ts";
import { CURL_IMPERSONATE } from "./pins.ts";
import { detectTriple } from "./platform.ts";

/**
 * The real library the CI install step verified into `TERMSG_TEST_CURL_CONFIG`, hashed again
 * against its pin; tests never download it. Without the variable the real-library tests skip with
 * this reason, except under `CI=true`, where a missing library is a failure.
 */
export async function realLibrary(): Promise<string | undefined> {
  const configDir = process.env["TERMSG_TEST_CURL_CONFIG"];
  if (configDir === undefined || configDir === "") {
    if (process.env["CI"] === "true") {
      throw new Error("CI=true needs TERMSG_TEST_CURL_CONFIG from the libcurl-impersonate step");
    }
    console.warn(
      "skipping the real libcurl-impersonate tests: set TERMSG_TEST_CURL_CONFIG to a config " +
        "directory where `bun scripts/install-curl-impersonate.ts` installed the library",
    );
    return undefined;
  }
  return installedLibrary({
    configDir,
    pins: CURL_IMPERSONATE,
    triple: await detectTriple(),
    download: () => Promise.reject(new Error("tests never download the library")),
  });
}
