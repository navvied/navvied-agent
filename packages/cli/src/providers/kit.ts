import type { EngineEvent } from "@navvied/protocol";
import type { Choice, Frame, IO } from "../io.ts";
import { paint } from "../render.ts";
import type { Link } from "./link.ts";

const LIVE_EVERY_MS = 500;
const framedWith = (frame: Frame, body: string[] | undefined): Frame => { if (body === undefined) return frame; const { body: _was, ...rest } = frame; return body.length ? { ...rest, body } : rest; };

export type Caps = Extract<EngineEvent, { ev: "caps" }>;
export type Result = "back" | "switched";

export interface Live { rows: Choice[]; body?: string[]; auto?: number }
export class Kit {
  note: string[] = [];

  constructor(readonly io: IO, readonly link: Link, readonly say: (text: string) => void, readonly switching: (handover: boolean) => void) {}

  get color(): boolean { return this.io.color; }
  dim = (t: string): string => paint(this.io.color, "dim", t);
  heading(text: string): string[] { return [paint(this.io.color, "cyan", paint(this.io.color, "bold", text))]; }
  frame(heading: string, ...body: string[]): Frame {
    return { ...(heading ? { heading: this.heading(heading) } : {}), ...(body.length ? { body } : {}), ...(this.note.length ? { notice: this.note.splice(0) } : {}) };
  }
  async choose(title: string, heading: string, rows: Choice[], o: { at?: number; body?: string[]; live?: () => Live | undefined; pushed?: (redraw: () => void) => () => void } = {}): Promise<number | undefined> {
    if (!this.io.choose) return undefined;
    const frame = this.frame(heading === title ? "" : heading, ...(o.body ?? []));
    const watch = o.live ? {
      ...(o.pushed ? { pushed: o.pushed } : { everyMs: LIVE_EVERY_MS }),
      next: async () => {
        const now = o.live?.();
        if (!now) return undefined;
        return { items: now.rows, frame: framedWith(frame, now.body), ...(now.auto !== undefined ? { auto: now.auto } : {}) };
      },
    } : undefined;
    const answer = await this.io.choose(title, rows, o.at ?? 0, frame, watch);
    return typeof answer === "number" ? answer : undefined;
  }

  async text(title: string, frame: Frame, initial = ""): Promise<string | undefined> {
    const got = await this.io.text?.(title, initial, frame);
    return typeof got === "string" ? got.trim() : undefined;
  }

  async secret(title: string, frame: Frame): Promise<string | undefined> {
    const got = await this.io.secret?.(title, frame);
    return typeof got === "string" ? got : undefined;
  }
  async confirm(title: string, heading: string, yes: string, no: string): Promise<boolean> {
    return (await this.choose(title, heading, [{ label: no }, { label: yes }])) === 1;
  }
}
