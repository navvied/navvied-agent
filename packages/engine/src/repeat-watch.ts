import type { ToolCall } from "./types.ts";

export const REPEAT_WARN = 3;
export const REPEAT_STOP = 5;

export const repeatNote = `[You took the same step ${REPEAT_WARN} times with the same result. It is not working: try something different, or tell the person what blocks you.]`;
export const repeatStop = `Stopped after the same step ${REPEAT_STOP} times with the same result. Send a message to continue.`;

export type Repeat = "warn" | "stop" | undefined;

export const stepKey = (calls: readonly ToolCall[], outputs: readonly unknown[]): string =>
  JSON.stringify(calls.map((call, i) => [call.name, call.arguments, outputs[i]]));

export class RepeatWatch {
  readonly #seen = new Map<string, number>();

  reset(): void {
    this.#seen.clear();
  }

  see(step: string): Repeat {
    const times = (this.#seen.get(step) ?? 0) + 1;
    this.#seen.set(step, times);
    if (times >= REPEAT_STOP) return "stop";
    return times === REPEAT_WARN ? "warn" : undefined;
  }
}
