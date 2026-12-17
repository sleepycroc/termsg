#!/usr/bin/env bun
/**
 * A stand-in browser for `TERMSG_BROWSER` in PR evidence: after `QA_OPEN_DELAY_MS` (default 1500,
 * so the waiting screen can be captured) it GETs the URL given as its last argument and follows
 * the redirects, as a browser does after the owner approves.
 */
const url = Bun.argv.at(-1) ?? "";
await Bun.sleep(Number(process.env["QA_OPEN_DELAY_MS"] ?? "1500"));
const response = await fetch(url);
await response.text();
process.exitCode = response.ok ? 0 : 1;
