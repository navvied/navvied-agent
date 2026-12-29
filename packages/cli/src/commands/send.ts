import { randomUUID } from "node:crypto";
import type { Command, EngineEvent } from "@navvied/protocol";
import type { Options } from "../args.ts";
import { viewEngine } from "../engine-view.ts";
import type { IO } from "../io.ts";
import { reachEngine } from "../reach-engine.ts";
import { EXIT, readAll } from "./run.ts";

const USAGE = 'usage: navvied send --session <id> "<message>"';
const LOST = "navvied's engine stopped before it had the message.";
const SAID = { taken: "Sent. The agent is working on it.", queued: "Sent. The agent reads it at its next step." } as const;

type Got = keyof typeof SAID;

export async function sendCommand(prompt: string | undefined, options: Options, io: IO): Promise<number> {
  const text = (prompt ?? (io.interactive ? "" : await readAll(io.stdin))).trim();
  if (!text || !options.session) { io.stderr.write(`${USAGE}\n`); return EXIT.usage; }
  try {
    io.stdout.write(`${SAID[await handOver(text, options.session, options, io)]}\n`);
    return EXIT.ok;
  } catch (error) {
    io.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    return EXIT.failed;
  }
}

async function handOver(text: string, session: string, options: Options, io: IO): Promise<Got> {
  const at = await (io.reach?.() ?? reachEngine(io.env)), qid = randomUUID();
  const kind = options.kind ? { kind: options.kind } : {}, mode = options.mode ? { mode: options.mode } : {};
  const { promise, resolve, reject } = Promise.withResolvers<Got>();
  let opened = false;
  const hear = (e: EngineEvent): void => {
    if (e.ev === "error" && (e as { bg?: string }).bg === undefined) { reject(new Error(e.msg)); return; }
    if (e.ev === "loaded" && e.id === session && !opened) { opened = true; send({ cmd: "prompt", text, qid, ...kind, ...mode }); }
    if ((e.ev === "taken" || e.ev === "queued") && e.qid === qid) resolve(e.ev);
  };
  const view = await viewEngine(at, { event: hear, lost: () => { reject(new Error(LOST)); }, fresh: () => undefined }, "from now on");
  const send = (command: Command): void => { view.send(command, hear); };
  send({ cmd: "load", id: session, ...kind });
  try { return await promise; } finally { view.close(); }
}
