import { expandCommand, findCommand, type PackCommand } from "@navvied/engine";
import type { Command } from "@navvied/protocol";
import { SLASH_COMMANDS } from "./slash.ts";

const ENGINE_COMMANDS: Readonly<Record<string, Command>> = { init: { cmd: "init" }, compact: { cmd: "compact" } };

export type SlashTarget =
  | { to: "engine"; command: Command }
  | { to: "prompt"; text: string }
  | { to: "screen"; name: string; arg: string }
  | { to: "unknown"; name: string };

export function slashTarget(line: string, commands: () => readonly PackCommand[]): SlashTarget {
  const body = line.trim().slice(1).trim();
  const name = body.split(/\s+/, 1)[0] ?? "";
  const rest = body.slice(name.length).trim();
  const engine = Object.hasOwn(ENGINE_COMMANDS, name) ? ENGINE_COMMANDS[name] : undefined;
  if (engine) return { to: "engine", command: engine };
  if (SLASH_COMMANDS.some((c) => c.name === name) || name === "quit") return { to: "screen", name, arg: rest.split(/\s+/, 1)[0] ?? "" };
  const custom = findCommand(commands(), name);
  return custom ? { to: "prompt", text: expandCommand(custom, rest) } : { to: "unknown", name };
}
