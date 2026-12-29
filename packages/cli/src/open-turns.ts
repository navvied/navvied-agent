import { MOST_CRASHES, TOO_OLD_MS, isNumber, isText, isFlag, listOf, oneOf, optional, readState, removeState, shaped, writeAtomically } from "@navvied/engine";
import { PERM_MODES, SESSION_KINDS, type PermMode, type PromptCommand, type SessionKind } from "@navvied/protocol";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export interface OpenTurn { id: string; kind: SessionKind; folder?: string; config?: string; model?: string; mode?: PermMode; origins: string[]; at: number; crashes: number; closed?: true; helpersOnly?: true; byAnAgent?: true }

export interface WaitingMessage { command: PromptCommand & { qid: string }; grant?: string; at: number }
export interface WaitingMessages extends Pick<OpenTurn, "id" | "kind" | "folder" | "config" | "model"> { items: WaitingMessage[] }

const FILE = /^(?:agent|chat)-[A-Za-z0-9_-]{1,80}\.json$/;
const WAITING_FILE = /^(?:agent|chat)-[A-Za-z0-9_-]{1,80}\.waiting\.json$/;
const holdsWaiting = shaped({ id: isText, kind: oneOf(...SESSION_KINDS), folder: optional(isText), config: optional(isText), model: optional(isText), items: listOf(shaped({ command: shaped({ cmd: oneOf("prompt"), text: isText, qid: isText }), grant: optional(isText), at: isNumber })) });
const holdsTurn = shaped({ id: isText, kind: oneOf(...SESSION_KINDS), folder: optional(isText), config: optional(isText), model: optional(isText), mode: optional(oneOf(...PERM_MODES)), origins: listOf(isText), at: isNumber, crashes: isNumber, closed: optional(isFlag), helpersOnly: optional(isFlag), byAnAgent: optional(isFlag) });

export class OpenTurns {
  constructor(private readonly dir: string, private readonly now: () => number = Date.now) {}

  keep(turn: OpenTurn): void { writeAtomically(this.#file(turn), JSON.stringify(turn), { durable: false }); }

  end(turn: Pick<OpenTurn, "id" | "kind">): void { removeState(this.#file(turn)); }

  takeLeft(lastSaved: (turn: OpenTurn) => number, failed: (error: unknown) => void): OpenTurn[] {
    return this.#names(FILE).flatMap((name) => {
      try {
        const left = readState<OpenTurn>(join(this.dir, name), holdsTurn);
        if (!left) return [];
        const { closed, ...turn } = left, crashes = closed ? turn.crashes : turn.crashes + 1;
        if (crashes >= MOST_CRASHES || this.now() - Math.max(turn.at, lastSaved(turn)) > TOO_OLD_MS) { this.end(turn); return []; }
        const again = { ...turn, crashes };
        this.keep(again);
        return [again];
      } catch (error) { failed(error); return []; }
    });
  }

  keepWaiting(waiting: WaitingMessages): void {
    if (waiting.items.length) writeAtomically(this.#waitingFile(waiting), JSON.stringify(waiting)); else removeState(this.#waitingFile(waiting));
  }

  waitingLeft(failed: (error: unknown) => void): WaitingMessages[] {
    return this.#names(WAITING_FILE).flatMap((name) => {
      try {
        const left = readState<WaitingMessages>(join(this.dir, name), holdsWaiting);
        if (!left) return [];
        const fresh = { ...left, items: left.items.filter((w) => this.now() - w.at <= TOO_OLD_MS) };
        if (fresh.items.length < left.items.length) this.keepWaiting(fresh);
        return fresh.items.length ? [fresh] : [];
      } catch (error) { failed(error); return []; }
    });
  }

  #names(kind: RegExp): string[] { try { return readdirSync(this.dir).filter((name) => kind.test(name)); } catch { return []; } }

  #waitingFile(turn: Pick<OpenTurn, "id" | "kind">): string { return join(this.dir, `${turn.kind}-${turn.id}.waiting.json`); }

  #file(turn: Pick<OpenTurn, "id" | "kind">): string { return join(this.dir, `${turn.kind}-${turn.id}.json`); }
}
