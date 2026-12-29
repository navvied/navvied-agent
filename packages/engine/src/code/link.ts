import type { ChildProcess } from "node:child_process";
import { killTree, usesProcessGroups } from "../platform.ts";
import { type ChildEnv, spawn } from "../process-start.ts";
import { type Hand, handChild, handStdio } from "../sandbox/handshake.ts";

const HEADER_END = "\r\n\r\n";
const MOST_MESSAGE_BYTES = 50_000_000;

export interface Started { argv: string[]; cwd: string; env: ChildEnv; hand?: Hand }

export class Link {
  readonly #child: ChildProcess;
  #held: Buffer = Buffer.alloc(0);
  #ended = false;

  constructor(start: Started, private readonly framed: boolean, private readonly on: { message(message: Record<string, unknown>): void; ended(): void }) {
    const [program, ...args] = start.argv;
    this.#child = spawn(program!, args, { cwd: start.cwd, env: start.env, detached: usesProcessGroups(), windowsHide: true, stdio: handStdio(["pipe", "pipe", "ignore"] as const, start.hand) as ["pipe", "pipe", "ignore"] });
    handChild(this.#child, start.hand);
    this.#child.stdin!.on("error", () => this.close());
    this.#child.stdout!.on("data", (bytes: Buffer) => this.#read(bytes));
    this.#child.on("error", () => this.#end());
    this.#child.on("close", () => this.#end());
    this.#child.unref();
  }

  get alive(): boolean { return !this.#ended; }

  send(message: Record<string, unknown>): void {
    if (this.#ended) return;
    const body = JSON.stringify(message);
    this.#child.stdin!.write(this.framed ? `Content-Length: ${Buffer.byteLength(body)}${HEADER_END}${body}` : `${body}\n`);
  }

  close(): void {
    if (this.#ended) return;
    this.#end();
    killTree(this.#child);
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.on.ended();
  }

  #read(bytes: Buffer): void {
    this.#held = this.#held.length ? Buffer.concat([this.#held, bytes]) : bytes;
    for (;;) {
      const head = this.#held.indexOf(HEADER_END);
      if (head < 0) return;
      const length = Number(/Content-Length: *(\d+)/i.exec(this.#held.toString("latin1", 0, head))?.[1]), from = head + HEADER_END.length;
      if (!(length <= MOST_MESSAGE_BYTES)) { this.close(); return; }
      if (this.#held.length < from + length) return;
      const body = this.#held.toString("utf8", from, from + length);
      this.#held = this.#held.subarray(from + length);
      let message: unknown;
      try { message = JSON.parse(body); } catch { continue; }
      if (typeof message === "object" && message !== null) this.on.message(message as Record<string, unknown>);
    }
  }
}
