import type { LentTools } from "@navvied/engine";
import type { EngineEvent } from "@navvied/protocol";
import { obj, type Json } from "./json-shape.ts";

export interface StepCall { name: string; args: Json }
type Expand = (name: string, input: Json) => StepCall[];

export const NO_UNDO_POINTS = "This conversation runs on a program of its own, which keeps no checkpoints here.";
export const turnNotEnded = (error: unknown): string => `navvied could not finish its side of the turn (${error instanceof Error ? error.message : String(error)})`;

const RAN_WHEN_FAILED: ReadonlySet<string> = new Set(["Bash"]);
const NOT_RUN: ReadonlySet<string> = new Set(["denied", "blocked", "skipped"]);

export class ProgramSteps {
  readonly #open = new Map<string, StepCall>();
  readonly #refused = new Set<string>();
  readonly #allowed = new Set<string>();

  constructor(private readonly tools: () => LentTools | undefined, private readonly expand: Expand = (name, args) => [{ name, args }]) {}

  refused(id: string): void { this.#refused.add(id); }

  allowed(id: string): void { this.#allowed.add(id); }

  seen(e: EngineEvent): void {
    if (e.ev !== "tool") return;
    if (e.input !== undefined && !this.#open.has(e.id)) this.#open.set(e.id, { name: e.name, args: obj(e.input) });
    if (e.status === "running") return;
    const step = this.#open.get(e.id), refused = this.#refused.delete(e.id) || (e.outcome !== undefined && NOT_RUN.has(e.outcome)), allowed = this.#allowed.delete(e.id);
    this.#open.delete(e.id);
    const ranAndFailed = e.status === "error" && RAN_WHEN_FAILED.has(step?.name ?? "") && (allowed || typeof e.code === "number");
    if (!step || refused || (e.status !== "done" && !ranAndFailed)) return;
    for (const call of this.expand(step.name, step.args)) this.tools()?.programUsed(call.name, call.args);
  }

  clear(): void { this.#open.clear(); this.#refused.clear(); this.#allowed.clear(); }
}
