import { isText, lockedChange, mapOf, readState, shaped, utcDay, writeAtomically, type SpentBook } from "@navvied/engine";

const holdsDays = shaped({ models: mapOf(isText) });

export class SpentModels implements SpentBook {
  constructor(private readonly file: string, private readonly today: () => string = () => utcDay()) {}

  #days(): Record<string, string> {
    const day = this.today();
    return Object.fromEntries(Object.entries(readState<{ models: Record<string, string> }>(this.file, holdsDays)?.models ?? {}).filter(([, spent]) => spent === day));
  }

  spentOn(model: string): string | undefined { return this.#days()[model]; }

  markSpent(model: string, day: string): void {
    lockedChange(this.file, () => writeAtomically(this.file, JSON.stringify({ version: 1, models: { ...this.#days(), [model]: day } })));
  }
}
