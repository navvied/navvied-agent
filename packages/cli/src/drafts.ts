import { changeIfPossible, isNumber, isText, listOf, readState, shaped, writeAtomically } from "@navvied/engine";

const MOST = 100;
export interface Draft { key: string; text: string; updated: number }

const holdsDrafts = shaped({ drafts: listOf(shaped({ key: isText, text: isText, updated: isNumber })) });

export class DraftStore {
  #drafts: Draft[] | undefined;
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  list(): Draft[] {
    return (this.#drafts ??= readState<{ drafts: Draft[] }>(this.file, holdsDrafts)?.drafts ?? []);
  }

  set(key: string, text: string): void {
    changeIfPossible(this.file, () => this.#set(key, text));
  }

  #set(key: string, text: string): void {
    this.#drafts = undefined;
    const kept = this.list().filter((d) => d.key !== key);
    if (text.length) kept.push({ key, text, updated: this.now() });
    this.#drafts = kept.sort((a, b) => b.updated - a.updated).slice(0, MOST);
    writeAtomically(this.file, JSON.stringify({ version: 1, drafts: this.#drafts }), { durable: false });
  }
}
