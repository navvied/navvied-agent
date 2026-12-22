import { changeIfPossible, isText, listOf, readState, shaped, writeAtomically } from "@navvied/engine";
import type { Command, SessionKind } from "@navvied/protocol";

export type Prompt = Extract<Command, { cmd: "prompt" }>;
export interface Asked { prompt: Prompt & { qid: string }; origin?: string }
export interface Waiting extends Asked { kind: SessionKind; conversation: string; folder: string; model?: string }

const holdsWaiting = shaped({ waiting: listOf(shaped({ kind: isText, conversation: isText, folder: isText, prompt: shaped({ cmd: isText, text: isText, qid: isText }) })) });

export class WaitingLine {
  #waiting: Waiting[] | undefined;

  constructor(private readonly file: string) {}

  list(): readonly Waiting[] {
    return (this.#waiting ??= readState<{ waiting: Waiting[] }>(this.file, holdsWaiting)?.waiting ?? []);
  }

  of(conversation: string): Waiting[] {
    return this.list().filter((w) => w.conversation === conversation);
  }

  add(next: Waiting): number {
    this.#save([...this.list(), next]);
    return new Set(this.list().map((w) => w.conversation)).size;
  }

  take(conversation: string): Waiting[] {
    const taken = this.of(conversation);
    if (taken.length) this.#save(this.list().filter((w) => w.conversation !== conversation));
    return taken;
  }

  #save(waiting: Waiting[]): void {
    changeIfPossible(this.file, () => {
      writeAtomically(this.file, JSON.stringify({ version: 1, waiting }));
      this.#waiting = waiting;
    });
  }
}
