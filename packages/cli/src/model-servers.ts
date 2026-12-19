import { join } from "node:path";
import { serverNote } from "./local-entry.ts";
import { reapOrphan, startServer, type RunningServer, type ServerInput } from "./llama-server.ts";
import type { LocalVisionConfig } from "./media-config.ts";
import { LocalVision } from "./media-vision.ts";

const visionNote = (local: string): string => join(local, "vision-server.json");
const STOPPING = "navvied's engine is stopping.";

export type Slot = "chat" | "vision";

export type StartInput = Omit<ServerInput, "pidFile" | "signal">;

export type StartModelServer = (slot: Slot, input: StartInput) => Promise<RunningServer | { error: string }>;

export class ModelServers {
  readonly #closing = new AbortController();
  readonly #started = new Set<Promise<RunningServer | { error: string }>>();
  readonly #visions = new Map<string, LocalVision>();
  readonly #notes: Record<Slot, string>;
  readonly #orphansGone: Promise<unknown>;

  constructor(local: string, run: (argv: string[]) => Promise<{ code: number; output: string }>) {
    this.#notes = { chat: serverNote(local), vision: visionNote(local) };
    this.#orphansGone = Promise.all(Object.values(this.#notes).map((note) => reapOrphan(note, run).catch((error: unknown) => {
      process.emitWarning(`a model server left behind could not be looked for (${error instanceof Error ? error.message : String(error)})`);
    })));
  }

  readonly start: StartModelServer = (slot, input) => {
    const started = this.#orphansGone.then(() => (this.#closing.signal.aborted ? { error: STOPPING } : startServer({ ...input, pidFile: this.#notes[slot], signal: this.#closing.signal })));
    this.#started.add(started);
    const forget = (): void => { this.#started.delete(started); };
    void started.then((server) => { if ("error" in server) forget(); else void server.exited.then(forget); }, forget);
    return started;
  };

  vision(config: LocalVisionConfig): LocalVision | undefined {
    const key = JSON.stringify(config);
    let found = this.#visions.get(key);
    if (!found) this.#visions.set(key, (found = new LocalVision(config, { start: this.start })));
    return found.ready ? found : undefined;
  }

  async stop(): Promise<void> {
    this.#closing.abort();
    await this.#orphansGone;
    await Promise.all([...this.#visions.values()].map((vision) => vision.close()));
    await Promise.all([...this.#started].map(async (started) => {
      const server = await started;
      if (!("error" in server)) await server.stop();
    }));
  }
}
