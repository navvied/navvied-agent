import { randomBytes } from "node:crypto";
import type { LentTools } from "@navvied/engine";
import type { Served, Ticket, ToolDesk } from "./tool-desk.ts";

export const TOOL_CALL_MS = 3_600_000;

export interface Lend { desk: ToolDesk; tools: LentTools; persona?: string }

export interface Lent extends Ticket { server: string }

export class Lending {
  readonly #server = `navvied_${randomBytes(4).toString("hex")}`;
  #lent: Lent | undefined;

  constructor(private readonly lend: Lend | undefined, private readonly refusal: () => string | undefined) {}

  get tools(): LentTools | undefined { return this.lend?.tools; }

  persona(own: string | undefined): string | undefined {
    return this.#lent ? this.lend?.persona ?? own : own;
  }

  open(): Lent | undefined {
    this.close();
    const ticket = this.lend?.desk.open(this.#served());
    this.#lent = ticket && { ...ticket, server: this.#server };
    return this.#lent;
  }

  close(): void {
    this.#lent?.close();
    this.#lent = undefined;
  }

  isLent(askedByHook: string): boolean {
    return this.#lent !== undefined && askedByHook.startsWith(`mcp__${this.#server}__`);
  }

  shownByNavvied(stepName: string): boolean {
    return stepName.startsWith(`mcp__${this.#server}__`) || stepName.startsWith(`${this.#server}:`);
  }

  #served(): Served {
    return {
      list: () => this.lend!.tools.programTools(),
      call: async (name, args, gone) => {
        const refused = this.refusal();
        return refused ? { text: refused, images: [], failed: true } : this.lend!.tools.programCall(name, args, gone);
      },
    };
  }
}
