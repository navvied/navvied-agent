import { A2aRelay } from "../a2a-relay.ts";
import type { Options } from "../args.ts";
import { configPath, loadConfig } from "../config.ts";
import type { IO } from "../io.ts";
import { startA2a } from "./a2a.ts";
import { startEngine } from "./engine.ts";
import { EXIT } from "./run.ts";

const USUAL_PORT = 8787;

export async function serveHttpCommand(options: Options, io: IO): Promise<number> {
  const started = await startEngine({ ...options, port: options.port ?? USUAL_PORT }, io);
  if (!started.ok) { io.stderr.write(`error: ${started.error}\n`); return EXIT.usage; }
  const { server } = started;
  const cfg = loadConfig(configPath(io.env, options.config), io.env);
  const a2a = options.a2a || (cfg.ok && cfg.value?.a2a?.serve) ? startA2a(options, io, cfg.ok ? cfg.value?.a2a?.port ?? 8788 : 8788) : undefined;
  if (a2a && !a2a.ok) io.stderr.write(`error: agent-to-agent calls did not start: ${a2a.error}\n`);
  if (a2a?.ok) {
    io.stderr.write(`Other agents can ask this computer at ${a2a.server.url}/ in ${a2a.config.mode} mode.\n`);
    const { tokens } = a2a;
    server.a2a(new A2aRelay({ handle: tokens.handle(), server: a2a.server, hashes: () => tokens.list().map((t) => t.hash) }));
  }
  if (options.readyLine) io.stderr.write(`navvied-ready ${JSON.stringify({ port: server.port })}\n`);
  else {
    io.stderr.write(`navvied is listening.\n\n  ${server.url}\n\nOpen that address in a browser. The token in it is the key; keep it private.\n`);
    if (!server.connected()) io.stderr.write("\nNo model is connected yet. Run `navvied init` in another terminal; this server picks it up by itself.\n");
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(options.host ?? "127.0.0.1")) io.stderr.write("Warning: this server can be reached from your network. Anyone with the token has full control of the agent.\n");
  }
  const interrupted = new Promise<void>((resolveStop) => {
    const off = io.onInterrupt(() => { off(); resolveStop(); });
  });
  await Promise.race([interrupted, started.asked]);
  if (a2a?.ok) { server.a2a(undefined); await a2a.server.stop(); }
  await started.stop();
  return EXIT.ok;
}
