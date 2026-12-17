import { describe, expect, test } from "bun:test";
import { qrRows } from "./qr.ts";
import { decodeRows, moduleGrid } from "./qr.test-support.ts";

const QUIET_ZONE = 2;
const DATA = "https://discord.com/ra/termsg-fake-fingerprint-0123456789abcdef";

describe("qrRows", () => {
  test("draws half-block rows that decode back to the same data", () => {
    const rows = qrRows(DATA);
    expect(rows.every((row) => /^[█▀▄ ]+$/.test(Bun.stripANSI(row)))).toBe(true);
    expect(decodeRows(rows)).toBe(DATA);
  });

  test("every row has one width and the code has a light border of two modules", () => {
    const rows = qrRows(DATA);
    const widths = new Set(rows.map((row) => Bun.stringWidth(row)));
    expect(widths.size).toBe(1);
    const grid = moduleGrid(rows);
    const size = grid[0]?.length ?? 0;
    const border = (index: number) => index < QUIET_ZONE || index >= size - QUIET_ZONE;
    const edges = grid.flatMap((row, y) =>
      row.filter((dark, x) => dark && (border(x) || border(y))),
    );
    expect(edges).toEqual([]);
    expect(grid.length).toBe(size + (size % 2));
    expect(grid[QUIET_ZONE]?.slice(QUIET_ZONE, QUIET_ZONE + 7)).toEqual(Array(7).fill(true));
  });

  test("paints dark modules on a light background so dark terminals scan too", () => {
    for (const row of qrRows(DATA)) {
      expect(row.startsWith("\u001b[30;107m")).toBe(true);
      expect(row.endsWith("\u001b[0m")).toBe(true);
    }
  });
});
