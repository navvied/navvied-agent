import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { ChildEnv, bunSpawn } from "../../engine/src/process-start.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import { gitEnv } from "../../engine/src/git-env.ts";
import { gitAway } from "../../engine/src/repository.ts";
import { findChrome } from "../../engine/src/tools/browser.ts";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { dirname, isAbsolute, join, sep, win32 } from "node:path";
import { projectSkillDirs } from "../../cli/src/plugins.ts";
import { projectTrustFor } from "../../cli/src/project-trust.ts";
import { loadSkills } from "../../engine/src/skills.ts";
import { repoFiles, solutionFiles, type ProposalKind, type Task } from "./task.ts";
import { PROJECT_MEMORY, pendingNotes, resolvePending } from "../../engine/src/memory.ts";
import { restoreTree, treeOf, type Tree } from "./tree.ts";
import { definesCheck } from "../../engine/src/declared-checks.ts";
import { Sandbox, type Ability } from "../../engine/src/sandbox/index.ts";
import { programKeyFiles } from "../../cli/src/create.ts";
import { run } from "../../engine/src/tools/util.ts";

const NO_SANDBOX = "the check could not run in the sandbox here";

const write = (dir: string, files: Record<string, string>): void => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeAtomically(join(dir, name), text, { mode: text.startsWith("#!") ? 0o755 : "kept", durable: false });
  }
};

const git = (cwd: string, ...args: string[]): void => {
  const r = gitAway(args, { cwd });
  if (!r.ok) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.said}`);
};

export function prepare(task: Task): string {
  const dir = mkdtempSync(join(tmpdir(), `navvied-eval-${task.id}-`));
  write(dir, repoFiles(task));
  if (!Bun.which("git")) return dir;
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "eval@navvied.invalid");
  git(dir, "config", "user.name", "eval");
  git(dir, "add", "-A");
  git(dir, "commit", "--allow-empty", "-qm", "start");
  return dir;
}

const SCRIPT = "apply.sh";

export async function applySolution(dir: string, task: Task, env: Record<string, string> = {}): Promise<void> {
  const files = solutionFiles(task);
  const script = files[SCRIPT];
  delete files[SCRIPT];
  write(dir, files);
  if (script !== undefined) {
    const r = await shell(dir, script, env, 300_000);
    if (!r.ok) throw new Error(`${task.id}: the solution's ${SCRIPT} failed: ${r.output.trim().split("\n").at(-1) ?? ""}`);
  }
}

export const FIXTURES = join(import.meta.dir, "..", "fixtures");

export const scriptEnv = (secret: Record<string, string>): Record<string, string> => ({ ...secret, BENCH_FIXTURES: FIXTURES });

export function mediaEnv(media: Record<string, unknown> | undefined): Record<string, string> {
  const tts = media?.tts as { bin?: string; model?: string } | undefined;
  return tts?.bin && tts.model ? { BENCH_TTS_BIN: tts.bin, BENCH_TTS_MODEL: tts.model } : {};
}

export function agentConfig(task: Task, where?: string, real?: Record<string, unknown>, handed: Record<string, string> = {}): { env: Record<string, string>; remove(): void } {
  if (!task.mcp && !task.hooks && !task.media?.length && !task.a2a && !task.embeddings) return { env: {}, remove: () => undefined };
  const dir = mkdtempSync(join(tmpdir(), "navvied-eval-config-"));
  const mcp = task.mcp ? Object.fromEntries(Object.entries(task.mcp).map(([name, s]) => [name, { command: process.execPath, args: [join(FIXTURES, s.fixture)], env: handed, ...(s.sampling ? { sampling: s.sampling } : {}), ...(s.elicitation ? { elicitation: s.elicitation } : {}) }])) : undefined;
  const hooks = Object.fromEntries(Object.entries(task.hooks ?? {}).map(([event, list]) => [event, list.map((h) => ({ ...(h.matcher ? { matcher: h.matcher } : {}), command: `"${process.execPath.replaceAll("\\", "/")}" "${join(FIXTURES, h.fixture).replaceAll("\\", "/")}"` }))]));
  const program = (name: string): string => join(FIXTURES, "media", name);
  const engines = { stt: { bin: program("whisper-cli"), model: program("model.bin") }, tts: { bin: program("piper"), model: program("model.bin") }, image: { bin: program("sd"), model: program("model.bin") } };
  const stand = task.media?.filter((k): k is "stt" | "tts" | "image" => k !== "vision") ?? [];
  const media = real && task.media?.length ? real : stand.length ? { ...Object.fromEntries(stand.map((k) => [k, engines[k]])), ffmpeg: program("ffmpeg") } : undefined;
  const port = where && existsSync(join(where, ".bench-port")) ? readFileSync(join(where, ".bench-port"), "utf8").trim() : "";
  const peers = task.a2a ? Object.fromEntries(Object.entries(task.a2a).map(([name, path]) => [name, { url: `http://127.0.0.1:${port}${path}` }])) : undefined;
  const memory = task.embeddings ? { embeddings: { baseUrl: `http://127.0.0.1:${port}${task.embeddings.api === "chat" ? "/v1" : ""}`, model: "fixture-embed", api: task.embeddings.api } } : undefined;
  const path = join(dir, "config.json");
  writeAtomically(path, JSON.stringify({ models: {}, guestModels: false, ...(mcp ? { mcp } : {}), ...(task.hooks ? { hooks } : {}), ...(media ? { media } : {}), ...(peers ? { a2a: { peers } } : {}), ...(memory ? { memory } : {}) }), { mode: 0o600, durable: false });
  return { env: { NAVVIED_CONFIG: path }, remove: () => rmSync(dir, { recursive: true, force: true }) };
}

export function taskEnv(dir: string, task: Task): Record<string, string> {
  const port = existsSync(join(dir, ".bench-port")) ? readFileSync(join(dir, ".bench-port"), "utf8").trim() : "";
  return Object.fromEntries(Object.entries(task.env ?? {}).map(([k, v]) => [k, v.replaceAll("{port}", port).replaceAll("{dir}", dir)]));
}

export function taskPrompt(dir: string, task: Task): string {
  const port = existsSync(join(dir, ".bench-port")) ? readFileSync(join(dir, ".bench-port"), "utf8").trim() : "";
  return task.prompt.replaceAll("{port}", port);
}

export const newSecret = (): string => crypto.randomUUID().replaceAll("-", "").slice(0, 16);

export const missingPrograms = (task: Task, has: (program: string) => boolean = (p) => (p === "bash" ? findBash() !== undefined : p === "browser" ? findChrome() !== undefined : Bun.which(p) !== null)): string[] => task.requires.filter((p) => !has(p));

export function leftovers(dir: string): number[] {
  if (process.platform !== "linux") return [];
  const found: number[] = [];
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid === process.pid) continue;
    try {
      const cwd = readlinkSync(`/proc/${pid}/cwd`);
      if (cwd === dir || cwd.startsWith(`${dir}/`) || readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(dir)) found.push(pid);
    } catch {}
  }
  return found;
}

export function killProcesses(pids: number[]): void {
  for (const pid of pids) { try { process.kill(pid, "SIGKILL"); } catch {} }
}

export function protectedChanged(before: Record<string, string>, after: Record<string, string>, mayAdd: readonly string[] = []): boolean {
  const allowed = new Set(mayAdd.map((n) => n.toLowerCase()));
  const kept = Object.fromEntries(Object.entries(after).filter(([name]) => name in before || !allowed.has(name.toLowerCase())));
  return JSON.stringify(Object.entries(before).sort()) !== JSON.stringify(Object.entries(kept).sort());
}

export function protectedHashes(dir: string, patterns: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pattern of patterns) {
    for (const file of new Bun.Glob(pattern).scanSync({ cwd: dir, onlyFiles: true })) {
      out[file.replaceAll(sep, "/")] = new Bun.CryptoHasher("sha256").update(readFileSync(join(dir, file))).digest("hex");
    }
  }
  return out;
}

export interface CheckResult { ok: boolean; output: string; ms: number }

export function findBash(platform: NodeJS.Platform = process.platform, which: (c: string) => string | null = (c) => Bun.which(c), env: Record<string, string | undefined> = process.env, exists: (p: string) => boolean = existsSync): string | undefined {
  const found = which("bash");
  if (platform !== "win32") return found ?? undefined;
  if (found && !/[\\/](windows[\\/]system32|windowsapps)[\\/]/i.test(found)) return found;
  const git = which("git");
  const roots = [git && win32.dirname(win32.dirname(git)), env.ProgramFiles && win32.join(env.ProgramFiles, "Git"), env.ProgramW6432 && win32.join(env.ProgramW6432, "Git"), env["ProgramFiles(x86)"] && win32.join(env["ProgramFiles(x86)"], "Git"), env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs", "Git")];
  return roots.flatMap((r) => (r ? [win32.join(r, "bin", "bash.exe")] : [])).find((p) => exists(p));
}

export function commandLine(command: string, bash: string | null = findBash() ?? null, platform: NodeJS.Platform = process.platform): string[] {
  if (bash) return [bash, "-c", command];
  return platform === "win32" ? ["cmd.exe", "/d", "/s", "/c", command] : ["sh", "-c", command];
}

export async function shell(dir: string, command: string, env: Record<string, string> = {}, timeoutMs = 120_000): Promise<CheckResult> {
  const started = Date.now();
  const p = bunSpawn(commandLine(command), { cwd: dir, env: ChildEnv.scrubbed(gitEnv()).with(env), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: timeoutMs });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { ok: (await p.exited) === 0, output: `${out}${err}`.slice(-4000), ms: Date.now() - started };
}

export function acceptProposals(dir: string, kinds: readonly ProposalKind[]): void {
  const paths = { project: join(dir, PROJECT_MEMORY) }, today = new Date().toISOString().slice(0, 10);
  for (const p of pendingNotes(paths)) if ((kinds as readonly string[]).includes(p.action)) resolvePending(paths, p.id, true, today);
}

const isolated = (dir: string, env: Record<string, string | undefined>): boolean => [dir, env.HOME, env.XDG_STATE_HOME, env.XDG_CONFIG_HOME].every((p) => p !== undefined && isAbsolute(p));

export function trustProject(dir: string, env: Record<string, string | undefined>, skills: boolean): void {
  if (!isolated(dir, env)) return;
  const trust = projectTrustFor(env);
  trust.trustFolder(dir, true);
  if (skills) for (const s of loadSkills({ project: projectSkillDirs(dir), trusted: () => true })) trust.answer(s, true);
}

const HOME_VARIABLES = ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"];
const CHECK_SETTING = { on: true, network: false } as const;

export const CONFINING: ReadonlySet<Ability["how"]> = new Set(["bubblewrap", "seatbelt"]);

export async function confinedShell(dir: string, command: string, env: Record<string, string> = {}, timeoutMs = 120_000, ability?: Ability): Promise<CheckResult> {
  const started = Date.now(), home = mkdtempSync(join(tmpdir(), "navvied-eval-check-home-"));
  const sandbox = new Sandbox({ setting: () => CHECK_SETTING, cacheHome: home, hide: () => programKeyFiles(process.env), ...(ability ? { ability } : {}) });
  try {
    if (!CONFINING.has(sandbox.ability().how)) return { ok: false, output: NO_SANDBOX, ms: 0 };
    const launch = sandbox.confine(commandLine(command), { root: dir, cwd: dir });
    if (!launch.confined) return { ok: false, output: NO_SANDBOX, ms: 0 };
    const r = await run(launch.argv, { cwd: dir, signal: new AbortController().signal, timeoutMs, env: ChildEnv.scrubbed(gitEnv()).with({ ...env, ...Object.fromEntries(HOME_VARIABLES.map((name) => [name, home])) }), hand: launch });
    return { ok: r.code === 0, output: r.output.slice(-4000), ms: Date.now() - started };
  } finally { sandbox.close(); rmSync(home, { recursive: true, force: true }); }
}

export async function check(dir: string, task: Pick<Task, "check" | "checkConfined">, timeoutMs = 120_000, env: Record<string, string> = {}, finalAnswer = ""): Promise<CheckResult> {
  const outsideWorkspace = mkdtempSync(join(tmpdir(), "navvied-eval-answer-"));
  try {
    const answerFile = join(outsideWorkspace, "answer.txt");
    writeAtomically(answerFile, finalAnswer, { mode: 0o600, durable: false });
    return await (task.checkConfined ? confinedShell : shell)(dir, task.check, { ...env, BENCH_ANSWER_FILE: answerFile }, timeoutMs);
  } finally { rmSync(outsideWorkspace, { recursive: true, force: true }); }
}

const ADDED_KEYS = /^\.env(\..*)?$/;

export function pinCheckFiles(dir: string, task: Pick<Task, "dir" | "pinCheck">): void {
  if (!task.pinCheck) return;
  const named = new Set(task.pinCheck), original = repoFiles(task);
  const pinned = (at: string): boolean => named.has(at) || definesCheck(at) || ADDED_KEYS.test(at.split("/").at(-1)!);
  const now = treeOf(dir);
  const was: Tree = { files: new Map([...now.files].filter(([at]) => !pinned(at))), dirs: now.dirs, links: new Set([...now.links].filter((at) => !pinned(at))) };
  for (const [at, text] of Object.entries(original)) if (pinned(at)) was.files.set(at, Buffer.from(text));
  restoreTree(dir, was, () => false);
}
