import type { EngineEvent } from "@navvied/protocol";
import type { Conversation } from "./conversation.ts";

export class FinalAnswer {
  text = "";
  #turnOver = false;

  take(e: EngineEvent): void {
    if (e.ev === "text") { if (this.#turnOver) this.text = ""; this.#turnOver = false; this.text += e.text; }
    if (e.ev === "done") this.#turnOver = true;
    if (e.ev === "tool" && e.status === "running") this.text = "";
  }
}

export function answerWithNobodyThere(engine: Pick<Conversation, "handle">, e: EngineEvent, o: { yes: boolean; answers: string[][] }): "denied" | undefined {
  if (e.ev === "question") engine.handle({ cmd: "answer", id: e.id, answers: e.questions.map(() => o.answers.shift() ?? []) });
  if (e.ev !== "approval") return undefined;
  engine.handle({ cmd: "approve", id: e.id, ...(o.yes ? { optionId: "allow" } : { optionId: "deny", unasked: true }) });
  return o.yes ? undefined : "denied";
}
