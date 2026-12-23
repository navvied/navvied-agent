import { lockedChange, writeAtomically } from "@navvied/engine";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { INSTRUCTION_FILE, LOCAL_MEMORY, MEMORY_FILE, PROJECT_MEMORY, noteItems, type MemoryPaths } from "@navvied/engine";
import type { Choice } from "./io.ts";

export const COMPUTER_MEMORY_FILE = "computer-memory.md";
export const memoryPathsFor = (cwd: string, configFile: string): MemoryPaths => ({ user: join(dirname(configFile), MEMORY_FILE), computer: join(dirname(configFile), COMPUTER_MEMORY_FILE), project: join(cwd, PROJECT_MEMORY), local: join(cwd, LOCAL_MEMORY) });

export type MemoryAction = { kind: "open"; file: string; header: string } | { kind: "add" };
export interface MemoryRow extends Choice { action: MemoryAction }

const counted = (paths: MemoryPaths, scope: "project" | "user"): number => noteItems(paths, scope).filter((n) => n.status === "active").length;

export function memoryRows(paths: MemoryPaths, cwd: string): MemoryRow[] {
  const project = counted(paths, "project"), mine = counted(paths, "user");
  const instructions = join(cwd, INSTRUCTION_FILE);
  return [
    { label: "This project's notes", hint: `${project ? `${project} note${project === 1 ? "" : "s"} the agent kept` : "Nothing kept yet"}. Opens the file.`, action: { kind: "open", file: paths.project, header: "# What navvied remembers\n\n" } },
    { label: "Instructions for this project", hint: `${existsSync(instructions) ? INSTRUCTION_FILE : `${INSTRUCTION_FILE} does not exist yet`}. Rules it follows every time. Opens the file.`, action: { kind: "open", file: instructions, header: "# Instructions for navvied\n\n" } },
    { label: "Add a note", hint: "Something to remember from now on, in this project.", action: { kind: "add" } },
    ...(paths.user ? [{ label: "Notes for all my projects", hint: `${mine ? `${mine} note${mine === 1 ? "" : "s"}` : "Nothing kept yet"}. Your own habits, kept on this computer. Opens the file.`, action: { kind: "open" as const, file: paths.user, header: "# What navvied remembers\n\n" } }] : []),
  ];
}

export function ensureFile(file: string, header: string): void {
  lockedChange(file, () => { if (!existsSync(file)) writeAtomically(file, header, { mode: "kept" }); }, { mode: "kept" });
}
