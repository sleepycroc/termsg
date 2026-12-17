import { describe, expect, test } from "bun:test";
import { AdapterError } from "../core/errors.ts";
import { findBrowser, type BrowserSearch } from "./cookie-login-browser.ts";

function search(platform: NodeJS.Platform, installed: readonly string[]): BrowserSearch {
  return {
    platform,
    home: "/Users/owner",
    exists: (path) => installed.includes(path),
    which: (command) => (installed.includes(command) ? `/usr/bin/${command}` : null),
  };
}

const app = (dir: string, name: string) => `${dir}/${name}.app/Contents/MacOS/${name}`;

describe("findBrowser", () => {
  test("browserPath wins over every installed browser; a blank one is ignored", () => {
    const mac = search("darwin", [app("/Applications", "Google Chrome")]);
    expect(findBrowser(" /opt/my/chrome ", mac)).toBe("/opt/my/chrome");
    expect(findBrowser("  ", mac)).toBe(app("/Applications", "Google Chrome"));
  });

  test("macOS tries the list in order under /Applications, then ~/Applications", () => {
    const both = [app("/Applications", "Aside"), app("/Applications", "Arc")];
    expect(findBrowser(undefined, search("darwin", both))).toBe(app("/Applications", "Arc"));
    const dia = [app("/Applications", "Dia"), app("/Applications", "Aside")];
    expect(findBrowser(undefined, search("darwin", dia))).toBe(app("/Applications", "Aside"));
    const home = [
      app("/Users/owner/Applications", "Google Chrome"),
      app("/Applications", "Vivaldi"),
    ];
    expect(findBrowser(undefined, search("darwin", home))).toBe(app("/Applications", "Vivaldi"));
    expect(
      findBrowser(undefined, search("darwin", [app("/Users/owner/Applications", "Arc")])),
    ).toBe(app("/Users/owner/Applications", "Arc"));
  });

  test("Linux takes the first command on PATH", () => {
    const linux = search("linux", ["brave-browser", "chromium"]);
    expect(findBrowser(undefined, linux)).toBe("/usr/bin/chromium");
  });

  test("no browser asks for browserPath", () => {
    expect(() => findBrowser(undefined, search("darwin", []))).toThrow(
      new AdapterError(
        "unavailable",
        "크로미움 계열 브라우저를 찾지 못했어요. config.json의 browserPath에 브라우저 실행 파일 경로를 적어 주세요",
      ),
    );
    expect(() => findBrowser(undefined, search("win32", ["chrome"]))).toThrow(AdapterError);
  });
});
