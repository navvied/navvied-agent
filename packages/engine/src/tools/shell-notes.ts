import { programName, shellView } from "../shell-scan.ts";

const ANSWERS: [RegExp, string][] = [[/^(grep|egrep|fgrep|rg|ag)$/, "no matches"], [/^(diff|cmp)$/, "the files differ"], [/^(test|\[)$/, "the condition is false"]];

const SIGNALS: Record<string, string> = { SIGHUP: "its terminal closed", SIGINT: "interrupted", SIGABRT: "it aborted", SIGKILL: "killed, often because the machine ran out of memory", SIGSEGV: "it crashed (segmentation fault)", SIGPIPE: "something it wrote to closed early", SIGTERM: "asked to stop" };
const CODES: Record<number, string> = { 129: "SIGHUP", 130: "SIGINT", 134: "SIGABRT", 137: "SIGKILL", 139: "SIGSEGV", 141: "SIGPIPE", 143: "SIGTERM" };

export function exitNote(command: string, code: number | null, output: string, signal?: string): string {
  if (code === null) return signal ? `: ${SIGNALS[signal] ?? "ended by a signal"}` : "";
  if (code === 127) {
    const name = /(\S+): (?:command )?not found/.exec(output)?.[1]?.replace(/^.*[:/]/, "") ?? "";
    return `: ${name ? `"${name}"` : "a program in it"} is not installed or not on PATH`;
  }
  if (code === 126) return ": found, but it cannot be run (no permission, or not a program)";
  if (code === 124) return ": it ran out of its time (timeout)";
  const named = CODES[code];
  if (named) return `, ${named}: ${SIGNALS[named]}`;
  if (NEEDS_A_PASSWORD.test(output)) return ": it needs a password only the person knows. Start it again with interactive:true, then BashInput with ask_person";
  if (code !== 1) return "";
  const last = shellView(command).cmds.at(-1);
  const hit = last && ANSWERS.find(([re]) => re.test(programName(last.words[0] ?? "")));
  return hit ? `: ${hit[1]}, not a failure` : "";
}

const NEEDS_A_PASSWORD = /\b(?:sudo|doas): (?:a (?:terminal|password|tty) is required|no password was provided|a tty is required)|could not read (?:Password|Username) for .*(?:terminal prompts disabled|No such device)/i;

const FILTERS = /\|\s*(?:tail|head|tee|cat|wc|sort|uniq|cut|tr|less|more)\b[^|;&]*$/;
const FAILED = /\b(?:error|failed|failure|fatal|traceback|exception|panic)\b|npm ERR!|FAIL\b/i;

export function maskedNote(command: string, code: number | null, output: string): string {
  if (code !== 0 || !FILTERS.test(command.trimEnd()) || /pipefail/.test(command) || !FAILED.test(output)) return "";
  return '[exit 0 is the exit of the last program in the pipe, which hides a failure before it. Run again with "set -o pipefail; " first to get the real code]';
}
