import { tmpdir } from "node:os";
import { basename, extname } from "node:path";
import { ChildEnv, spawn } from "../process-start.ts";
import { canScan, leftOpen } from "./brackets.ts";

const ANSWER_MS = 5_000;
const KEPT_CHARS = 4_000;

interface Tool { program: string; args: readonly string[]; line: RegExp }

const PYTHON = "import ast,sys\ntry:\n ast.parse(sys.stdin.buffer.read())\nexcept SyntaxError as e:\n print('line %s: %s' % (e.lineno, e.msg), file=sys.stderr); sys.exit(1)";
const TOOLS: Readonly<Record<string, readonly Tool[]>> = {
  ".py": [{ program: "python3", args: ["-I", "-c", PYTHON], line: /line (\d+): (.+)/ }, { program: "python", args: ["-I", "-c", PYTHON], line: /line (\d+): (.+)/ }],
  ".php": [{ program: "php", args: ["-n", "-l"], line: /(?:Parse|Fatal) error: +(.+?) in .+? on line (\d+)/ }],
  ".rb": [{ program: "ruby", args: ["--disable=gems", "-c"], line: /:(\d+): (.+)/ }],
  ".sh": [{ program: "bash", args: ["-n"], line: /line (\d+): (.+)/ }],
  ".bash": [{ program: "bash", args: ["-n"], line: /line (\d+): (.+)/ }],
  ".go": [{ program: "gofmt", args: ["-e"], line: /:(\d+):\d+: (.+)/ }],
  ".rs": [{ program: "rustfmt", args: ["--edition", "2024", "--emit", "stdout"], line: /error: (.+)\n +--> .*?:(\d+):/ }],
  ".lua": [{ program: "luac", args: ["-p", "-"], line: /:(\d+): (.+)/ }],
  ".swift": [{ program: "swiftc", args: ["-parse", "-"], line: /:(\d+):\d+: error: (.+)/ }],
};

type Verdict = { fault: string } | "good" | "no answer";

const read = (tool: Tool, program: string, text: string): Promise<Verdict> => new Promise((resolve) => {
  const child = spawn(program, tool.args, { cwd: tmpdir(), env: ChildEnv.scrubbed(), stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  let said = "";
  const timer = setTimeout(() => { child.kill("SIGKILL"); resolve("no answer"); }, ANSWER_MS);
  child.stderr.on("data", (b: Buffer) => { said = (said + b.toString("utf8")).slice(0, KEPT_CHARS); });
  child.stdin.on("error", () => undefined);
  child.on("error", () => { clearTimeout(timer); resolve("no answer"); });
  child.on("close", (code) => { clearTimeout(timer); resolve(code === 0 ? "good" : code === null ? "no answer" : { fault: said }); });
  child.stdin.end(text);
});

const broken = (file: string, before: string, line: number | string, message: string): string =>
  `\nWarning: ${basename(file)} is broken at line ${line}: ${message.trim().replace(/\.$/, "")}. ${before.trim() ? "It was not before this change. " : ""}Fix it now.`;

export async function brokenForItsLanguage(file: string, before: string, after: string): Promise<string> {
  for (const tool of TOOLS[extname(file).toLowerCase()] ?? []) {
    const program = Bun.which(tool.program, { PATH: process.env.PATH ?? "" });
    if (!program) continue;
    const now = await read(tool, program, after);
    if (now === "good") return "";
    const then = now !== "no answer" && before.trim() ? await read(tool, program, before) : "good";
    if (now === "no answer" || then === "no answer") break;
    const m = tool.line.exec(now.fault);
    if (!m || then !== "good") return "";
    const [line, message] = /^\d+$/.test(m[1]!) ? [m[1], m[2]] : [m[2], m[1]];
    return broken(file, before, line!, message!);
  }
  return leftOpenByThisChange(file, before, after);
}

function leftOpenByThisChange(file: string, before: string, after: string): string {
  if (!canScan(file, after) || (before.trim() && (!canScan(file, before) || leftOpen(file, before)))) return "";
  const fault = leftOpen(file, after);
  return fault ? broken(file, before, fault.line, fault.what) : "";
}
