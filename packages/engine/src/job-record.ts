import { NotSaved } from "./file-lock.ts";
import { readState } from "./state-file.ts";
import type { Check } from "./state-shape.ts";
import { STATE_WORDS } from "./state-words.ts";

export function readRecord<T>(file: string, whole: Check): T | undefined {
  try { return readState<T>(file, whole); } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    process.emitWarning(STATE_WORDS.recordKept(`${error.message} (${error.path})`));
    return undefined;
  }
}
