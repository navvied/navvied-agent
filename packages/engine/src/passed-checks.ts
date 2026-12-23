export const PASSED_CHECKS = "passed-checks";
const MOST_KEPT = 200;

const squeezed = (t: string): string => t.replace(/\s+/g, " ").trim();

export class PassedChecks {
  readonly #commands: string[] = [];
  add(command: string): void {
    const c = squeezed(command);
    if (!c) return;
    this.#commands.push(c);
    if (this.#commands.length > MOST_KEPT) this.#commands.shift();
  }
  proves(evidence: string): string | undefined {
    const e = squeezed(evidence).replace(/^(ran|passed|command):\s*/i, "");
    return e ? this.#commands.find((c) => c === e || c.includes(e) || e.includes(c)) : undefined;
  }
  close(): void { this.#commands.length = 0; }
}
