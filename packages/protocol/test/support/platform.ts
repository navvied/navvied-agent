export const KEEPS_MODE_BITS = process.platform !== "win32";
export const HAS_SIGNALS = process.platform !== "win32";
export const RUNS_SHEBANG_SCRIPTS = process.platform !== "win32";
export const CONFINES_COMMANDS = process.platform !== "win32";
export const CHILDREN_END_WITH_PARENT = process.platform === "win32";
