import { readFileSync } from "node:fs";
import { jsonIn, validateJson } from "@navvied/engine";
import { EventEncoder, type Command, type EngineEvent } from "@navvied/protocol";
import type { Options } from "../args.ts";
import { personalFolder, pluginStatePath } from "../config.ts";
import { openConversation, type Conversation, type OpenConversation } from "../conversation.ts";
import { ensureHostedModels } from "../hosted-refresh.ts";
import type { IO } from "../io.ts";
import { customCommands, PluginState } from "../plugins.ts";
import { RUN_UNTRUSTED, TOOL_SHELL, TRUSTED_BY_YOU_ONLY, projectTrustFor } from "../project-trust.ts";
import { Renderer } from "../render.ts";
import { slashTarget } from "../slash-line.ts";
import { FinalAnswer, answerWithNobodyThere } from "../unattended.ts";

export const EXIT = { ok: 0, failed: 1, usage: 2, cancelled: 130 } as const;

type Asked = { command: Command } | { text: string } | { refused: string };

function askedBy(task: string, options: Options, io: IO): Asked {
  if (!task.startsWith("/")) return { text: task };
  const target = slashTarget(task, () => customCommands(new PluginState(pluginStatePath(io.env)), projectTrustFor(io.env, options.trust ? options.cwd ?? process.cwd() : undefined), personalFolder(io.env, options.config), options.cwd ?? process.cwd()));
  if (target.to === "engine") return { command: target.command };
  if (target.to === "prompt") return { text: target.text };
  if (target.to === "screen") return { refused: `/${target.name} needs the terminal app: run navvied and type it there.` };
  return { text: task };
}

export async function readAll(stdin: AsyncIterable<string>): Promise<string> {
  let text = "";
  for await (const chunk of stdin) text += chunk;
  return text;
}

export async function runCommand(prompt: string | undefined, options: Options, io: IO, open: OpenConversation = openConversation): Promise<number> {
  const task = (prompt ?? (io.interactive ? "" : await readAll(io.stdin))).trim();
  if (!task) { io.stderr.write('error: no task given. Usage: navvied run "fix the failing test"\n'); return EXIT.usage; }
  if (options.trust && io.env[TOOL_SHELL]) { io.stderr.write(`error: ${TRUSTED_BY_YOU_ONLY}\n`); return EXIT.usage; }
  const asked = askedBy(task, options, io);
  if ("refused" in asked) { io.stderr.write(`error: ${asked.refused}\n`); return EXIT.usage; }

  let schema: unknown;
  if (options.schema) {
    try { schema = JSON.parse(readFileSync(options.schema, "utf8")); } catch (e) { io.stderr.write(`error: --schema ${options.schema}: ${e instanceof Error ? e.message : "cannot be read"}\n`); return EXIT.usage; }
  }
  const quiet = schema !== undefined || options.last === true;
  const renderer = new Renderer(io, { thinking: options.thinking });
  const answer = new FinalAnswer();
  const encoder = new EventEncoder();
  let failed = false, stop = "end_turn", note = false;
  let conversation: Conversation | undefined;

  const scripted = [...(options.answers ?? [])];
  const emit = (e: EngineEvent): void => {
    answer.take(e);
    if (options.json) io.stdout.write(encoder.encode(e)); else if (!quiet) renderer.handle(e);
    else if (e.ev === "error" || e.ev === "notice") io.stderr.write(`${e.ev === "error" ? "error: " : ""}${e.msg}\n`);
    if (e.ev === "error") failed = true;
    if (e.ev === "done") stop = e.stop;
    if (!conversation) return;
    if (answerWithNobodyThere(conversation, e, { yes: options.yes, answers: scripted }) && !note && !options.json) { note = true; io.stderr.write("denied: no one to ask. Use --yes to allow tool calls, or --mode bypass.\n"); }
  };

  await ensureHostedModels(io, options);
  const opened = await open(options, io, emit);
  if (!opened.ok) { io.stderr.write(`error: ${opened.error}\n`); return EXIT.usage; }
  const engine = conversation = opened.value;
  if (engine.untrusted) io.stderr.write(`${RUN_UNTRUSTED}\n`);

  let interrupts = 0;
  let force!: () => void;
  const forced = new Promise<void>((resolve) => { force = resolve; });
  const off = io.onInterrupt(() => { interrupts += 1; if (interrupts === 1) engine.handle({ cmd: "cancel" }); else force(); });

  const ask = async (text: string): Promise<void> => {
    engine.handle({ cmd: "prompt", text, qid: crypto.randomUUID(), mode: options.mode ?? "auto", ...(options.effort ? { effort: options.effort } : {}) });
    await Promise.race([engine.idle(), forced]);
  };
  const begin = async (): Promise<void> => {
    if ("text" in asked) return ask(schema === undefined ? asked.text : `${asked.text}\n\nWhen you are done, answer with only a JSON value that matches this JSON Schema, and nothing else:\n${JSON.stringify(schema)}`);
    engine.handle({ cmd: "mode", mode: options.mode ?? "auto" });
    if (options.effort) engine.handle({ cmd: "effort", level: options.effort });
    engine.handle(asked.command);
    await Promise.race([engine.idle(), forced]);
  };
  await begin();
  let schemaFailed = false;
  if (schema !== undefined && !failed && interrupts === 0) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const found = jsonIn(answer.text);
      const problems = found.ok ? validateJson(found.value, schema) : [found.error];
      if (problems.length === 0 && found.ok) { io.stdout.write(`${JSON.stringify(found.value)}\n`); break; }
      if (attempt === 1) { schemaFailed = true; io.stderr.write(`error: the answer does not match the schema:\n${problems.slice(0, 8).map((p) => `  ${p}`).join("\n")}\n`); break; }
      await ask(`That answer does not match the schema: ${problems.slice(0, 8).join("; ")}. Answer again with only the corrected JSON.`);
    }
  } else if (options.last && !options.json) io.stdout.write(`${answer.text.trim()}\n`);
  off();
  await engine.leave();

  if (interrupts > 1 || stop === "cancelled") return EXIT.cancelled;
  return failed || schemaFailed || stop === "error" ? EXIT.failed : EXIT.ok;
}
