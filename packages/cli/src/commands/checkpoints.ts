import type { Command, EngineEvent } from "@navvied/protocol";
import type { Options } from "../args.ts";
import { openConversation } from "../conversation.ts";
import type { IO } from "../io.ts";
import { Renderer } from "../render.ts";
import { EXIT } from "./run.ts";

async function withEngine(options: Options, io: IO, act: (send: (command: Command) => Promise<void>) => Promise<void>): Promise<number> {
  if (!options.session) { io.stderr.write("error: --session <id> is required (the id is printed by /session, and by --json runs)\n"); return EXIT.usage; }
  const renderer = new Renderer(io, { thinking: false });
  let failed = false;
  const emit = (e: EngineEvent): void => { renderer.handle(e); if (e.ev === "error") failed = true; };
  const opened = await openConversation(options, io, emit);
  if (!opened.ok) { io.stderr.write(`error: ${opened.error}\n`); return EXIT.usage; }
  const engine = opened.value;
  await act(async (command) => { engine.handle(command); await engine.idle(); });
  await engine.leave();
  return failed ? EXIT.failed : EXIT.ok;
}

export const checkpointsCommand = (options: Options, io: IO): Promise<number> =>
  withEngine(options, io, async (send) => { await send({ cmd: "checkpoints" }); });

export const restoreCommand = (id: string | undefined, options: Options, io: IO): Promise<number> => {
  if (!id) { io.stderr.write("error: give the checkpoint id: navvied restore <id> --session <session>\n"); return Promise.resolve(EXIT.usage); }
  return withEngine(options, io, async (send) => {
    await send({ cmd: "restore", id, preview: true });
    if (options.yes) await send({ cmd: "restore", id });
    else io.stderr.write("preview only. Run again with --yes to restore.\n");
  });
};
