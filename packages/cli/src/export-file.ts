import { writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import type { Result } from "@navvied/protocol";

const MOST_TRIES = 100;
const PRIVATE_FILE = 0o600;

const candidate = (name: string, n: number): string => (n === 1 ? name : `${name.slice(0, name.length - extname(name).length)}-${n}${extname(name)}`);
const taken = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "EEXIST";

export function savedExport(folder: string, name: string, text: string): Result<string> {
  for (let n = 1; n <= MOST_TRIES; n++) {
    const path = join(folder, candidate(name, n));
    try { writeFileSync(path, text, { flag: "wx", mode: PRIVATE_FILE }); return { ok: true, value: path }; } catch (error) {
      if (!taken(error)) return { ok: false, error: `The file could not be saved in ${folder}: ${(error as NodeJS.ErrnoException).code ?? "unknown"}.` };
    }
  }
  return { ok: false, error: `The file could not be saved in ${folder}: too many files of that name.` };
}
