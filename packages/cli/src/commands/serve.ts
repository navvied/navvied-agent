import { EventEncoder, LineSplitter } from "@navvied/protocol";
import type { Options } from "../args.ts";
import type { IO } from "../io.ts";
import { servePipe } from "../serve-pipe.ts";
import { createHub } from "./hub.ts";
import { EXIT } from "./run.ts";

const EXIT_OF = { done: EXIT.ok, lost: EXIT.failed, "no model": EXIT.usage } as const;

export const serveCommand = async (options: Options, io: IO): Promise<number> => (options.sandboxed ? serveAsTheEngine(options, io) : EXIT_OF[await servePipe(options, io)]);

async function serveAsTheEngine(options: Options, io: IO): Promise<number> {
  const hub = createHub(options, io, { watch: false });
  if (!hub.connected()) {
    const message = hub.error();
    io.stdout.write(new EventEncoder().encode({ ev: "error", msg: message }));
    io.stderr.write(`error: ${message}\n`);
    await hub.stop();
    return EXIT.usage;
  }
  const host = hub.attach({ owner: true, send: (line) => io.stdout.write(`${line}\n`) }, 0);

  const splitter = new LineSplitter();
  const handleLine = (line: string): void => { host.command(line); };

  const off = io.onInterrupt(() => hub.cancel());
  for await (const chunk of io.stdin) {
    try { for (const line of splitter.push(chunk)) handleLine(line); }
    catch (e) { io.stdout.write(`${JSON.stringify({ ev: "error", msg: e instanceof Error ? e.message : String(e) })}\n`); }
  }
  for (const line of splitter.flush()) handleLine(line);

  await hub.stop();
  off();
  return EXIT.ok;
}
