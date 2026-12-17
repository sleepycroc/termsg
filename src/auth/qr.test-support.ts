import jsQR from "jsqr";

/** Pixels per module, so the decoder sees clear edges. */
const SCALE = 4;

/** Whether the top and the bottom module of a half-block character are dark. */
function modulesOf(char: string): readonly [boolean, boolean] {
  if (char === "█") return [true, true];
  if (char === "▀") return [true, false];
  if (char === "▄") return [false, true];
  if (char === " ") return [false, false];
  throw new Error(`not a half block: ${JSON.stringify(char)}`);
}

/** The module grid half-block rows draw (ANSI colors stripped), two module rows per text row. */
export function moduleGrid(rows: readonly string[]): readonly (readonly boolean[])[] {
  return rows.flatMap((row) => {
    const pairs = Bun.stripANSI(row).split("").map(modulesOf);
    return [pairs.map(([top]) => top), pairs.map(([, bottom]) => bottom)];
  });
}

/** Decodes half-block rows with jsQR after turning them back into a dark-on-light bitmap. */
export function decodeRows(rows: readonly string[]): string | undefined {
  const grid = moduleGrid(rows);
  const width = (grid[0]?.length ?? 0) * SCALE;
  const height = grid.length * SCALE;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dark = grid[Math.floor(y / SCALE)]?.[Math.floor(x / SCALE)] === true;
      pixels.fill(dark ? 0 : 255, (y * width + x) * 4, (y * width + x) * 4 + 3);
      pixels[(y * width + x) * 4 + 3] = 255;
    }
  }
  return jsQR(pixels, width, height, { inversionAttempts: "dontInvert" })?.data;
}
