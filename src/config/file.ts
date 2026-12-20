import { appendFileSync } from "node:fs";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { NetworkSetup } from "../core/adapter.ts";
import { SERVICE_IDS, type ServiceId } from "../core/types.ts";

export interface ServiceEntry {
  readonly account: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface Config {
  readonly services: ReadonlyMap<ServiceId, ServiceEntry>;
  /** `tuiMode` as written; an invalid value is kept so that saving the config leaves it alone. */
  readonly tuiMode?: unknown;
  /** `chatPageSize` as written, kept the same way as `tuiMode`. */
  readonly chatPageSize?: unknown;
  /** `oauth` as written (the owner's OAuth apps per provider); `parseOAuth` reads it. */
  readonly oauth?: unknown;
  /** `browserPath` as written, for a browser login that drives its own browser. */
  readonly browserPath?: unknown;
  /** `userAgent` as written, for logins that speak HTTP as a browser would. */
  readonly userAgent?: unknown;
  /** An absolute path to a local libcurl-impersonate that replaces its download. */
  readonly curlImpersonateLibrary?: string;
}

export class ConfigError extends Error {
  override readonly name = "ConfigError";
}

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

/** `$XDG_CONFIG_HOME/termsg`, else `~/.config/termsg`. */
export function defaultConfigDir(env: Readonly<Record<string, string | undefined>>, home: string) {
  const xdg = env["XDG_CONFIG_HOME"];
  return join(xdg === undefined || xdg === "" ? join(home, ".config") : xdg, "termsg");
}

export const configPath = (configDir: string) => join(configDir, "config.json");

export const stateDirOf = (configDir: string, service: ServiceId) =>
  join(configDir, "state", service);

export async function ensureStateDir(configDir: string, service: ServiceId): Promise<string> {
  const dir = stateDirOf(configDir, service);
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  await chmod(configDir, DIR_MODE);
  return dir;
}

const isServiceId = (value: string): value is ServiceId => SERVICE_IDS.some((id) => id === value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseFields(service: string, raw: unknown): Record<string, string> {
  if (!isRecord(raw)) throw new ConfigError(`services.${service}.fields must be an object`);
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => {
      if (typeof value !== "string") {
        throw new ConfigError(`services.${service}.fields.${key} must be a string`);
      }
      return [key, value];
    }),
  );
}

function parseEntry(service: string, raw: unknown): ServiceEntry {
  if (!isRecord(raw)) throw new ConfigError(`services.${service} must be an object`);
  const account = raw["account"];
  if (typeof account !== "string") {
    throw new ConfigError(`services.${service}.account must be a string`);
  }
  return { account, fields: parseFields(service, raw["fields"]) };
}

function parseLibrary(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "" || !isAbsolute(raw)) {
    throw new ConfigError("curlImpersonateLibrary must be an absolute file path");
  }
  return raw;
}

export function parseConfig(text: string): Config {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError("the config file is not valid JSON", { cause: error });
  }
  if (!isRecord(raw) || !isRecord(raw["services"])) {
    throw new ConfigError("the config file must be an object with a services object");
  }
  const services = new Map<ServiceId, ServiceEntry>();
  for (const [service, entry] of Object.entries(raw["services"])) {
    if (!isServiceId(service)) throw new ConfigError(`unknown service in config: ${service}`);
    services.set(service, parseEntry(service, entry));
  }
  return {
    services,
    ...("tuiMode" in raw ? { tuiMode: raw["tuiMode"] } : {}),
    ...("chatPageSize" in raw ? { chatPageSize: raw["chatPageSize"] } : {}),
    ...("oauth" in raw ? { oauth: raw["oauth"] } : {}),
    ...("browserPath" in raw ? { browserPath: raw["browserPath"] } : {}),
    ...("userAgent" in raw ? { userAgent: raw["userAgent"] } : {}),
    ...("curlImpersonateLibrary" in raw
      ? { curlImpersonateLibrary: parseLibrary(raw["curlImpersonateLibrary"]) }
      : {}),
  };
}

export const networkOf = (configDir: string, config: Config): NetworkSetup => ({
  configDir,
  curlImpersonateLibrary: config.curlImpersonateLibrary,
});

/** An absent file is an empty config. */
export async function readConfig(configDir: string): Promise<Config> {
  let text: string;
  try {
    text = await readFile(configPath(configDir), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { services: new Map() };
    }
    throw error;
  }
  try {
    return parseConfig(text);
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(`${configPath(configDir)}: ${error.message}`, { cause: error });
    }
    throw error;
  }
}

/** Writes atomically with mode 0600 inside a 0700 directory. */
export async function writeConfig(configDir: string, config: Config): Promise<void> {
  await mkdir(configDir, { recursive: true, mode: DIR_MODE });
  await chmod(configDir, DIR_MODE);
  const body = {
    services: Object.fromEntries(config.services),
    ...(config.tuiMode === undefined ? {} : { tuiMode: config.tuiMode }),
    ...(config.chatPageSize === undefined ? {} : { chatPageSize: config.chatPageSize }),
    ...(config.oauth === undefined ? {} : { oauth: config.oauth }),
    ...(config.browserPath === undefined ? {} : { browserPath: config.browserPath }),
    ...(config.userAgent === undefined ? {} : { userAgent: config.userAgent }),
    ...(config.curlImpersonateLibrary === undefined
      ? {}
      : { curlImpersonateLibrary: config.curlImpersonateLibrary }),
  };
  const path = configPath(configDir);
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: FILE_MODE });
  await chmod(temp, FILE_MODE);
  await rename(temp, path);
}

/** Appends adapter log lines to `termsg.log` in the config directory (the TUI owns stdout). */
export function logFile(configDir: string): (service: ServiceId, message: string) => void {
  const path = join(configDir, "termsg.log");
  return (service, message) => {
    appendFileSync(path, `${new Date().toISOString()} [${service}] ${message}\n`, {
      mode: FILE_MODE,
    });
  };
}
