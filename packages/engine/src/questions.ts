import type { QuestionItem } from "@navvied/protocol";

export const NOBODY_ANSWERS = "Nobody can answer now: pick the most reasonable option, say what you assumed, and do the work.";

export const askTheAgent = (name: string, questions: readonly QuestionItem[]): string => `The person is not here, but ${name} gave you this work and can answer. Do not guess: ask with Agents {"action":"message","to":${JSON.stringify(name)},"text":${JSON.stringify(questions.map((q) => q.question).join(" "))}}, then end your turn. The answer comes back by itself.`;

export class QuestionBroker {
  #waiting = new Map<string, (answers: string[][] | undefined) => void>();
  #next = 0;

  open(): { id: string; answer: Promise<string[][] | undefined> } {
    const id = `q${++this.#next}`;
    return { id, answer: new Promise((resolve) => this.#waiting.set(id, resolve)) };
  }

  answer(id: string, answers: string[][]): boolean { return this.#settle(id, answers); }

  close(id: string): void { this.#settle(id, undefined); }

  closeAll(): void { for (const id of [...this.#waiting.keys()]) this.close(id); }

  #settle(id: string, answers: string[][] | undefined): boolean {
    const resolve = this.#waiting.get(id);
    if (!resolve) return false;
    this.#waiting.delete(id);
    resolve(answers);
    return true;
  }
}

export function answersText(questions: readonly QuestionItem[], answers: readonly string[][]): string {
  return questions.map((q, i) => { const a = (answers[i] ?? []).map((x) => x.trim()).filter(Boolean); return `${q.question} -> ${a.length ? `"${a.join(", ")}"` : "(no answer)"}`; }).join("\n");
}

export const ALREADY_ANSWERED = "You already asked this in this turn, so the person was not asked again:";
const asAsked = ({ question, choices }: QuestionItem): string => JSON.stringify([question, choices ?? []].flat().map((words) => words.trim().toLowerCase().replace(/\s+/g, " ")));

export class AnswersOfTurn {
  readonly #given = new Map<string, string[]>();

  begin(): void { this.#given.clear(); }
  of(question: QuestionItem): string[] | undefined { return this.#given.get(asAsked(question)); }
  keep(questions: readonly QuestionItem[], answers: readonly string[][]): void { for (const [i, q] of questions.entries()) this.#given.set(asAsked(q), answers[i] ?? []); }
}
