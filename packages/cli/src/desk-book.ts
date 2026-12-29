import { existsSync } from "node:fs";
import { NotSaved, isFlag, isNumber, isText, listOf, oneOf, optional, readState, setAsideDamaged, shaped, writeAtomically } from "@navvied/engine";
import type { AgentMessageKind, TeamFeedLine } from "@navvied/protocol";
import type { Letter } from "./letters.ts";

export interface Ask { id: string; kind: "plan" | "stop"; from: string; to: string; text?: string; unconfirmed?: true; feed?: { team?: string; line: Omit<TeamFeedLine, "at"> }; answered?: { accept: boolean; text: string }; sending?: Promise<string> }
export interface Asked { key: string; by: string; at: number }
export interface Settled { id: string; kind: Ask["kind"]; accept: boolean }
export interface Heard { key: string; at: number }
export interface DeskNotes { asks: Ask[]; asked: Asked[]; settled: Settled[]; heard: Heard[]; letters: Letter[] }

const KINDS: readonly AgentMessageKind[] = ["message", "task_assignment"];
const askKind = oneOf("plan", "stop");
const holdsNotes = shaped({
  asks: listOf(shaped({ id: isText, kind: askKind, from: isText, to: isText, text: optional(isText), unconfirmed: optional(isFlag), answered: optional(shaped({ accept: isFlag, text: isText })) })),
  asked: listOf(shaped({ key: isText, by: isText, at: isNumber })),
  settled: listOf(shaped({ id: isText, kind: askKind, accept: isFlag })),
  heard: listOf(shaped({ key: isText, at: isNumber })),
  letters: listOf(shaped({ computer: isText, agent: isText, name: isText, by: optional(isText), at: isNumber, message: shaped({ to: isText, from: isText, text: isText, hop: isNumber, thread: optional(isText), kind: optional(oneOf(...KINDS)) }) })),
});
const NOTHING: DeskNotes = { asks: [], asked: [], settled: [], heard: [], letters: [] };

export class DeskBook {
  constructor(private readonly file: string, private readonly failed: (what: string, error: unknown) => void) {}

  read(): DeskNotes {
    try { return readState<DeskNotes>(this.file, holdsNotes) ?? NOTHING; } catch (error) {
      this.failed("what agents had under way with others could not be read", error);
      if (error instanceof NotSaved && existsSync(this.file)) setAsideDamaged(this.file);
      return NOTHING;
    }
  }

  save(notes: DeskNotes): void {
    try { writeAtomically(this.file, JSON.stringify({ ...notes, asks: notes.asks.map(({ sending: _sending, ...ask }) => ask) }), { durable: false }); } catch (error) {
      this.failed("what agents have under way with others could not be kept", error);
    }
  }
}
