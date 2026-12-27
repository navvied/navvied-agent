import type { EngineEvent } from "@navvied/protocol";

export type BackgroundNotice = { tone: "done" | "waiting"; text: string };

const SAID = {
  done: (title: string) => `A conversation finished in the background${title}. /resume opens it.`,
  waiting: (title: string) => `A conversation in the background waits for your answer${title}. /resume opens it.`,
} as const;

export class BackgroundNotices {
  readonly #titles = new Map<string, string>();
  readonly #told = new Set<string>();

  learn(e: EngineEvent): void {
    if (e.ev === "sessions") for (const s of e.items) this.#titles.set(s.id, s.title);
    if (e.ev === "session" || e.ev === "loaded") { this.#told.delete(`done:${e.id}`); this.#told.delete(`waiting:${e.id}`); }
  }

  noticeOf(e: EngineEvent, id: string): BackgroundNotice | undefined {
    const tone = e.ev === "done" ? "done" : e.ev === "approval" || e.ev === "question" ? "waiting" : undefined;
    if (!tone || this.#told.has(`${tone}:${id}`)) return undefined;
    this.#told.add(`${tone}:${id}`);
    const title = this.#titles.get(id);
    return { tone, text: SAID[tone](title ? `: ${title}` : "") };
  }
}
