import type { Effort, PermMode } from "@navvied/protocol";

export interface ArgvOptions {
  command: string;
  args?: string[];
  model?: string;
  mode: PermMode;
  effort?: Effort;
  resume?: string;
  persona?: string;
  guard?: string;
  mcpConfig?: string;
  trusted?: boolean;
}

const HOOK_SECONDS = 3600;

const PERMISSION: Record<PermMode, string[]> = {
  plan: ["--permission-mode", "plan"],
  ask: ["--permission-mode", "default"],
  edits: ["--permission-mode", "default"],
  auto: ["--permission-mode", "default"],
  bypass: ["--dangerously-skip-permissions"],
};

export function buildArgv(o: ArgvOptions): string[] {
  return [
    o.command,
    ...(o.args ?? []),
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    ...(o.model ? ["--model", o.model] : []),
    ...PERMISSION[o.mode],
    ...(o.effort ? ["--effort", o.effort] : []),
    ...(o.resume ? ["--resume", o.resume] : []),
    ...(o.persona ? ["--append-system-prompt", o.persona] : []),
    ...(o.mcpConfig ? ["--mcp-config", o.mcpConfig] : []),
    ...(o.trusted ? [] : ["--setting-sources", "user"]),
    ...(o.guard ? ["--settings", JSON.stringify({ hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: o.guard, timeout: HOOK_SECONDS }] }] } })] : []),
  ];
}
