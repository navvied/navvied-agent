import { resolve } from "node:path";
import { SMALL_WINDOW, homeFrom, standingInstructions, touchedPaths } from "@navvied/engine";

export interface TurnLayers { instructions: string; notes?: string }

export interface TurnRequest { userText: string; touched: readonly string[]; small: boolean }

export type TurnSource = (request: TurnRequest) => Promise<TurnLayers | undefined>;

const NOTHING_SENT: TurnLayers = { instructions: "" };

export class TurnContext {
  readonly #touched = new Set<string>();
  readonly #small: boolean;
  #sent = NOTHING_SENT;

  constructor(private readonly source: TurnSource | undefined, private readonly cwd: string, window: number) {
    this.#small = window <= SMALL_WINDOW;
  }

  touch(tool: string, input: unknown): void {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return;
    for (const path of touchedPaths(tool, input as Record<string, unknown>, { cwd: this.cwd, home: homeFrom() })) this.touchFile(path);
  }

  touchFile(path: string): void { this.#touched.add(resolve(this.cwd, path)); }

  forget(): void { this.#sent = NOTHING_SENT; }

  async changed(userText: string): Promise<string | undefined> {
    const now = await this.#read(userText);
    if (!now) return undefined;
    const parts = [now.instructions !== this.#sent.instructions ? standingInstructions(now.instructions) : "", now.notes && now.notes !== this.#sent.notes ? now.notes : ""].filter(Boolean);
    this.#sent = now;
    return parts.length ? parts.join("\n\n") : undefined;
  }

  async whole(userText: string): Promise<string | undefined> {
    this.forget();
    return this.changed(userText);
  }

  async #read(userText: string): Promise<TurnLayers | undefined> {
    try { return await this.source?.({ userText, touched: [...this.#touched], small: this.#small }); } catch (e) {
      process.emitWarning(`the instructions and notes for this message could not be read: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }
}
