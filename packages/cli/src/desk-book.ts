import { existsSync } from "node:fs";
import { NotSaved, isFlag, isNumber, isText, listOf, oneOf, optional, readState, setAsideDamaged, shaped, writeAtomically } from "@navvied/engine";
import { awayAgentId, type AgentMessageKind, type TeamFeedLine } from "@navvied/protocol";
import type { Letter } from "./letters.ts";
import type { Order } from "./orders.ts";

export interface Ask { id: string; kind: "plan" | "stop"; from: string; to: string; text?: string; unconfirmed?: true; feed?: { team?: string; line: Omit<TeamFeedLine, "at"> }; answered?: { accept: boolean; text: string }; sending?: Promise<string> }
interface AskedBefore { key: string; by: string; at: number }
export interface Settled { id: string; kind: Ask["kind"]; accept: boolean }
export interface Heard { key: string; at: number }
export interface DeskNotes { asks: Ask[]; orders: Order[]; settled: Settled[]; heard: Heard[]; letters: Letter[] }

const KINDS: readonly AgentMessageKind[] = ["message", "task_assignment"];
const askKind = oneOf("plan", "stop");
const holdsNotes = shaped({
  asks: listOf(shaped({ id: isText, kind: askKind, from: isText, to: isText, text: optional(isText), unconfirmed: optional(isFlag), answered: optional(shaped({ accept: isFlag, text: isText })) })),
  asked: optional(listOf(shaped({ key: isText, by: isText, at: isNumber }))),
  orders: optional(listOf(shaped({ thread: isText, by: isText, to: isText, name: isText, text: isText, at: isNumber, under: listOf(isText), watch: optional(isFlag), group: optional(isText), answer: optional(isText), delivered: optional(isFlag), told: optional(isFlag) }))),
  settled: listOf(shaped({ id: isText, kind: askKind, accept: isFlag })),
  heard: listOf(shaped({ key: isText, at: isNumber })),
  letters: listOf(shaped({ computer: isText, agent: isText, name: isText, by: optional(isText), at: isNumber, message: shaped({ to: isText, from: isText, text: isText, thread: optional(isText), kind: optional(oneOf(...KINDS)) }) })),
});
const NOTHING: DeskNotes = { asks: [], orders: [], settled: [], heard: [], letters: [] };

const orderAsked = ({ key, by, at }: AskedBefore): Order[] => {
  const [thread, computer, agent] = key.split(":");
  return thread && computer && agent ? [{ thread, by, to: awayAgentId(computer, agent), name: agent, text: "", at, under: [] }] : [];
};

export class DeskBook {
  constructor(private readonly file: string, private readonly failed: (what: string, error: unknown) => void) {}

  read(): DeskNotes {
    try {
      const kept = readState<Omit<DeskNotes, "orders"> & { orders?: Order[]; asked?: AskedBefore[] }>(this.file, holdsNotes);
      if (!kept) return NOTHING;
      const { asked, orders, ...notes } = kept;
      return { ...notes, orders: orders ?? (asked ?? []).flatMap(orderAsked) };
    } catch (error) {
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
