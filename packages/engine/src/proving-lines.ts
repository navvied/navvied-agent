import { createHash } from "node:crypto";
import { lockedChange, readState, writeAtomically } from "./state-file.ts";

export const PROVING_LINES = "notes-lines.json";
export const PROOF_LENGTH = 12;
const LINES_MOST = 5_000;

export const digestOf = (text: string): string => createHash("sha1").update(text).digest("hex").slice(0, PROOF_LENGTH);

type Lines = Record<string, string>;
type Book = Record<string, Lines>;
const isLines = (v: unknown): v is Lines => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every((l) => typeof l === "string");
const isBook = (v: unknown): v is Book => typeof v === "object" && v !== null && !Array.isArray(v) && Object.values(v).every(isLines);
const proven = (lines: Lines): Lines => Object.fromEntries(Object.entries(lines).filter(([proof, line]) => digestOf(line) === proof));
const bookIn = (file: string): Book => readState<Book>(file, isBook) ?? {};

export const provingLineOf = (file: string, proof: string): string | undefined => Object.values(bookIn(file)).map(proven).find((lines) => lines[proof] !== undefined)?.[proof];

function changeProject(file: string, project: string, change: (lines: Lines) => Lines): void {
  lockedChange(file, () => {
    const book = bookIn(file), lines = Object.fromEntries(Object.entries(change(proven(book[project] ?? {}))).slice(-LINES_MOST));
    writeAtomically(file, JSON.stringify({ ...book, [project]: lines }), { durable: false });
  });
}

const kept = (lines: Lines, live: ReadonlySet<string>): Lines => Object.fromEntries(Object.entries(lines).filter(([proof]) => live.has(proof)));

export const keepProvingLine = (file: string, project: string, line: string, live: ReadonlySet<string>): void => changeProject(file, project, (lines) => ({ ...kept(lines, live), [digestOf(line)]: line }));

export const dropProvingLines = (file: string, project: string, live: ReadonlySet<string>): void => changeProject(file, project, (lines) => kept(lines, live));
