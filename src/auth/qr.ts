import { encode } from "uqr";

/** Modules of light border around the code, which scanners need to find it. */
export const QUIET_ZONE = 2;

/** Dark modules on a light background, whatever the terminal's own colors are. */
const PAINT = "\u001b[30;107m";
const RESET = "\u001b[0m";

function halfBlock(top: boolean, bottom: boolean): string {
  if (top && bottom) return "█";
  if (top) return "▀";
  return bottom ? "▄" : " ";
}

/**
 * `data` as a QR code (uqr's encoder, MIT) of Unicode half blocks: each row of characters holds
 * two rows of modules, with a `QUIET_ZONE` border. Every row is painted dark on light and has
 * the same width.
 */
export function qrRows(data: string): readonly string[] {
  const { data: modules } = encode(data, { border: QUIET_ZONE });
  const rows: string[] = [];
  for (let y = 0; y < modules.length; y += 2) {
    const top = modules[y] ?? [];
    const bottom = modules[y + 1] ?? [];
    const row = top.map((dark, x) => halfBlock(dark, bottom[x] === true)).join("");
    rows.push(`${PAINT}${row}${RESET}`);
  }
  return rows;
}
