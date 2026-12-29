import { isModelStep, startsAnswerAgain, type EngineEvent } from "@navvied/protocol";
import type { Conversation } from "./conversation.ts";

export class FinalAnswer {
  text = "";
  #turnOver = false;

  take(e: EngineEvent): void {
    if (e.ev === "text") { if (this.#turnOver) this.text = ""; this.#turnOver = false; this.text += e.text; }
    if (e.ev === "done") this.#turnOver = true;
    if (startsAnswerAgain(e)) this.text = "";
  }
}

export const lastAnswer = (turn: readonly EngineEvent[]): string => {
  const after = turn.length - [...turn].reverse().findIndex(isModelStep);
  return turn.slice(turn.some(isModelStep) ? after : 0).flatMap((e) => (e.ev === "text" ? [e.text] : [])).join("").trim();
};

const ANSWERED_STOPS: ReadonlySet<string> = new Set(["end_turn", "compacted"]);
export const turnFailure = (turn: readonly EngineEvent[], stop: string, answer: string): string | undefined => {
  if (ANSWERED_STOPS.has(stop) && answer.trim()) return undefined;
  const error = turn.findLast((e) => e.ev === "error");
  if (error?.ev === "error") return error.msg;
  return ANSWERED_STOPS.has(stop) ? undefined : `the turn ended (${stop}).`;
};

export function answerWithNobodyThere(engine: Pick<Conversation, "handle">, e: EngineEvent, o: { yes: boolean; answers: string[][] }): "denied" | undefined {
  if (e.ev === "question") engine.handle({ cmd: "answer", id: e.id, answers: e.questions.map(() => o.answers.shift() ?? []) });
  if (e.ev !== "approval") return undefined;
  const yes = o.yes && e.settings !== true && e.personOnly !== true;
  engine.handle({ cmd: "approve", id: e.id, ...(yes ? { optionId: "allow" } : { optionId: "deny", unasked: true }) });
  return yes ? undefined : "denied";
}
