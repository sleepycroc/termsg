import { AdapterError } from "../../../core/errors.ts";
import { isRecord, stringField, type JsonObject } from "../wire.ts";

/** What the socket needs from the logged-in web inbox page, which ships it as page config entries. */
export interface PageConfig {
  readonly appId: string;
  readonly version: string;
  readonly mailboxParams: string;
  readonly deviceId: string;
}

/** The JSON object that starts at `from`, read by matching braces outside strings. */
function objectAt(html: string, from: number): JsonObject | undefined {
  if (html[from] !== "{") return undefined;
  let depth = 0;
  let quoted = false;
  for (let at = from; at < html.length; at += 1) {
    const char = html[at];
    if (quoted) {
      if (char === "\\") at += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && (depth -= 1) === 0) {
      try {
        const value: unknown = JSON.parse(html.slice(from, at + 1));
        return isRecord(value) ? value : undefined;
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** A page config entry is written as `["<Name>",[],{...},<id>]`. */
function entry(html: string, name: string): JsonObject | undefined {
  const marker = `"${name}",[],`;
  const at = html.indexOf(marker);
  return at < 0 ? undefined : objectAt(html, at + marker.length);
}

/** The LightSpeed version inside the inbox preloader's request payload, which is escaped JSON. */
function lightspeedVersion(html: string): string | undefined {
  const at = html.indexOf("adp_LSPlatformGraphQLLightspeedRequest");
  if (at < 0) return undefined;
  return /\\*"version\\*":\s*(\d+)/.exec(html.slice(at, at + 20_000))?.[1];
}

export function parsePageConfig(html: string, randomId: () => string): PageConfig {
  const appId = stringField(entry(html, "DGWWebConfig") ?? {}, "appId");
  const mailboxParams = stringField(entry(html, "LSPlatformMessengerSyncParams") ?? {}, "mailbox");
  const version = lightspeedVersion(html);
  const missing = [
    appId === undefined ? "DGWWebConfig.appId" : [],
    mailboxParams === undefined ? "LSPlatformMessengerSyncParams.mailbox" : [],
    version === undefined ? "the LightSpeed version" : [],
  ].flat();
  if (appId === undefined || mailboxParams === undefined || version === undefined) {
    throw new AdapterError("unavailable", `the Instagram inbox page lacks ${missing.join(", ")}`);
  }
  const deviceId = stringField(entry(html, "IGDMqttWebDeviceID") ?? {}, "clientID") ?? randomId();
  return { appId, version, mailboxParams, deviceId };
}
