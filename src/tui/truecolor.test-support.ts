// Chalk picks its color level when it is first imported, so this module must be imported
// before anything that loads Ink; colors are then the same with and without `CI` or a TTY.
export const FORCED_COLOR_LEVEL = "3";
process.env["FORCE_COLOR"] = FORCED_COLOR_LEVEL;
