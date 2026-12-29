import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface ShellState {
  dir?: string;
  folder?: string;
}

const slashed = (p: string): string => p.replaceAll("\\", "/");
const quoted = (p: string): string => `'${slashed(p).replaceAll("'", `'\\''`)}'`;

function folderOf(state: ShellState): string {
  state.folder ??= mkdtempSync(join(tmpdir(), "navvied-shell-"));
  return state.folder;
}

export function remembering(command: string, state: ShellState, capture = true): string {
  const folder = folderOf(state);
  const exports = quoted(join(folder, "exports"));
  const where = quoted(join(folder, "where"));
  const base = [`__nv_base=$(export -p | sort)`, `[ -s ${exports} ] && . ${exports} 2>/dev/null`].join("\n");
  const keep = capture
    ? [
      `__nv_save() {`,
      `  printf %s "$(pwd -W 2>/dev/null || pwd)" > ${where}`,
      `  comm -13 <(printf %s "$__nv_base") <(export -p | sort) | grep -v -E '^declare -x (_|SHLVL|PWD|OLDPWD|BASH[A-Za-z_]*)=' > ${exports}.new`,
      `  mv -f ${exports}.new ${exports}`,
      `}`,
      `trap __nv_save EXIT`,
    ].join("\n")
    : "";
  return `${base}\n${keep}\n${command}\n`;
}

export function endedIn(state: ShellState): string | undefined {
  if (!state.folder) return undefined;
  const file = join(state.folder, "where");
  try { const text = readFileSync(file, "utf8").trim(); rmSync(file, { force: true }); return text || undefined; } catch { return undefined; }
}

export const realPath = (p: string): string => { try { return realpathSync.native(p); } catch { return resolve(p); } };

export const inside = (root: string, dir: string): boolean => { const rel = relative(realPath(root), realPath(dir)); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };

export function forget(state: ShellState): void {
  if (state.folder && existsSync(state.folder)) rmSync(state.folder, { recursive: true, force: true });
  state.folder = undefined;
  state.dir = undefined;
}
