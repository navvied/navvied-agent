import { engineRuns } from "../../cli/src/reach-engine.ts";
import { COMPARING_ENV, WITHIN_FOLDER_ENV } from "../../cli/src/compare-command.ts";
import { mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { ChildEnv, bunSpawn } from "../../engine/src/process-start.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import { gitEnv } from "../../engine/src/git-env.ts";
import { gitAway } from "../../engine/src/repository.ts";
import type { Proven } from "../../engine/src/passed-checks.ts";
import { join } from "node:path";
import { LineSplitter, isCheckStep, parseEvent, type PlanEntry } from "@navvied/protocol";
import type { Adapter } from "./adapter.ts";
import { secretsOf, snapshot, without, writeKept } from "./kept.ts";
import { instantiate } from "./adapter.ts";
import { watchMemory, type MemoryPeak } from "./memory.ts";
import { changedSince, restoreTree, treeOf } from "./tree.ts";
import { oneLine } from "../fixtures/reason.ts";
import type { Meter } from "./meter.ts";
import type { Task } from "./task.ts";
import { FIXTURES, acceptProposals, mediaEnv, pinCheckFiles, trustProject, check, killProcesses, leftovers, missingPrograms, newSecret, prepare, protectedChanged, protectedHashes, agentConfig, scriptEnv, shell, taskEnv, taskPrompt } from "./workspace.ts";

export interface RunOptions {
  command: string[];
  model?: string;
  label?: string;
  env?: Record<string, string>;
  keep?: boolean;
  meter?: Meter;
  agentEnv?: (baseUrl: string) => Record<string, string>;
  agent?: Adapter;
  media?: Record<string, unknown>;
  key?: string;
  trace?: string;
  traceName?: string;
  keepFailed?: string;
  seed?: (dir: string) => void;
  freshAfterEarlier?: { project: (path: string) => boolean; home: { root: string; keeps: (path: string) => boolean } };
  savedBy?: (dir: string) => Record<string, string[]>;
  collect?: (dir: string) => void;
  commands?: boolean;
}

export interface Misuse { badCalls: number; polls: number; cdCalls: number }

const CODE_TOOL = "ExecuteCode";
const TERMINAL_TOOLS = new Set(["Bash", "BashOutput", "BashInput", "KillShell"]);

export function misuseOf(steps: readonly { name: string; input?: unknown; output?: string; status: string }[]): Misuse {
  const m: Misuse = { badCalls: 0, polls: 0, cdCalls: 0 };
  for (const s of steps) {
    if (!TERMINAL_TOOLS.has(s.name)) continue;
    const input = (s.input && typeof s.input === "object" ? s.input : {}) as Record<string, unknown>;
    if (s.status === "error" && /^Error:/.test(s.output ?? "")) m.badCalls += 1;
    if (s.name === "BashOutput" && input.job_id && !input.wait && !input.until && /\(no new output\)/.test(s.output ?? "")) m.polls += 1;
    if (s.name === "Bash" && !input.cwd && typeof input.command === "string" && /^\s*cd\s+[^;&|]+(&&|;)/.test(input.command)) m.cdCalls += 1;
  }
  return m;
}

export interface WebUse { calls: number; chars: number; repeats: number; invented: number; badCalls: number }

const WEB_TOOLS = new Set(["WebFetch", "WebSearch", "Browser"]);
const key = (u: string): string => u.replace(/#.*$/, "").replace(/\/$/, "");

export function webOf(steps: readonly { name: string; input?: unknown; output?: string; status: string }[], known: string): WebUse {
  const w: WebUse = { calls: 0, chars: 0, repeats: 0, invented: 0, badCalls: 0 };
  const seen = new Set((known.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).map(key));
  const read = new Set<string>();
  for (const s of steps) {
    if (!WEB_TOOLS.has(s.name)) continue;
    w.calls += 1;
    w.chars += s.output?.length ?? 0;
    const input = (s.input && typeof s.input === "object" ? s.input : {}) as Record<string, unknown>;
    if (s.status === "error" && /^Error: (.* needs |that is not a valid URL|the query is empty)/.test(s.output ?? "")) w.badCalls += 1;
    if (s.name === "WebFetch" && typeof input.url === "string") {
      const at = `${key(input.url)}@${typeof input.offset === "number" ? input.offset : 0}`;
      if (read.has(at)) w.repeats += 1;
      read.add(at);
      if (!seen.has(key(input.url))) w.invented += 1;
    }
    for (const u of s.output?.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []) seen.add(key(u.replace(/[.,;:!?]+$/, "")));
  }
  return w;
}

export function planKept(lists: readonly (readonly PlanEntry[])[]): string | undefined {
  if (!lists.length) return "no task list was kept";
  if (lists.some((l) => l.filter((e) => e.status === "in_progress").length > 1)) return "two items were in progress at once";
  return lists.at(-1)!.every((e) => e.status === "completed") ? undefined : "the last list still has unfinished items";
}

export interface Earlier { wrote: string[]; notes: Record<string, string[]> }
export interface TaskResult {
  task: string;
  commands?: string[];
  looked?: string[];
  nudges?: Proven[];
  earlier?: Earlier;
  kind?: Task["kind"];
  level?: Task["level"];
  lang?: Task["lang"];
  model: string;
  passed: boolean;
  reason: "solved" | "check failed" | "protected files changed" | "timeout" | "agent failed" | "left a process running" | "setup failed" | "skipped" | "task list not kept";
  ms: number;
  modelCalls: number;
  toolCalls: number;
  outTokens: number;
  peakContext: number;
  exitCode: number | null;
  inTokens?: number;
  estimated?: boolean;
  waitedMs?: number;
  firstRequestMs?: number;
  why?: { said: string; steps: string[]; printed: string[]; check: string; changes?: string };
  checkedAtTimeout?: boolean;
  misuse?: Misuse;
  web?: WebUse;
  tools?: Record<string, number>;
  fetched?: { url: string; ended: string }[];
  said?: string;
  nestedCalls?: number;
  modelErrors?: number;
  largest?: { requestBytes: number; inTokens: number; status: number };
  prompt?: { systemChars: number; contextChars: number; tools: number; toolChars: number; requestBytes: number };
  peakMb?: number;
  peakTreeMb?: number;
  error?: string;
  workspace?: string;
  kept?: string;
}

const PRINTED_CALLS = 3;
const LOOKING_TOOLS: ReadonlySet<string> = new Set(["Read", "Grep", "Glob"]);
const PRINTED_CHARS = 400;

interface Metrics { printed?: string[]; answer?: string; fetched?: { url: string; ended: string }[]; tools?: Record<string, number>; nested?: number; plans?: PlanEntry[][]; misuse?: Misuse; web?: WebUse; modelCalls: number; toolCalls: number; outTokens: number; peakContext: number; error?: string; said?: string; steps?: string[]; commands?: string[]; looked?: string[] }

export function measure(stdout: string, known = ""): Metrics {
  const m: Metrics = { modelCalls: 0, toolCalls: 0, outTokens: 0, peakContext: 0 };
  const seenTools = new Set<string>(), seenNested = new Set<string>(), names = new Map<string, string>();
  const inputs = new Map<string, unknown>();
  const ended: { name: string; input?: unknown; output?: string; status: string }[] = [];
  for (const line of new LineSplitter().push(`${stdout}\n`)) {
    const parsed = parseEvent(line);
    if (!parsed.ok) continue;
    const e = parsed.value;
    if (e.ev === "usage") { m.modelCalls += 1; m.outTokens += e.out; m.peakContext = Math.max(m.peakContext, e.ctx); }
    else if (isCheckStep(e)) continue;
    else if (e.ev === "tool" && e.parent) { if (names.get(e.parent) === CODE_TOOL && !seenNested.has(e.id)) { seenNested.add(e.id); m.nested = (m.nested ?? 0) + 1; } }
    else if (e.ev === "tool") {
      m.answer = "";
      if (!seenTools.has(e.id)) { seenTools.add(e.id); names.set(e.id, e.name); m.toolCalls += 1; m.tools = { ...m.tools, [e.name]: (m.tools?.[e.name] ?? 0) + 1 }; }
      if (e.input !== undefined) inputs.set(e.id, e.input);
      const input = e.status !== "running" ? (inputs.get(e.id) as Record<string, unknown> | undefined) ?? {} : undefined;
      if (input && e.name === "Bash" && typeof input.command === "string") (m.commands ??= []).push(input.command);
      if (input && LOOKING_TOOLS.has(e.name)) (m.looked ??= []).push(`${e.name}: ${[input.file_path, input.pattern, input.path].filter((v) => typeof v === "string").join(" in ")}`);
      if (e.status !== "running") { (m.steps ??= []).push(e.status === "error" ? `${e.name}:error: ${(e.output ?? "").split("\n")[0]!.slice(0, 160)}` : `${e.name}:${e.status}`); ended.push({ name: e.name, status: e.status, input: inputs.get(e.id), ...(e.output !== undefined ? { output: e.output } : {}) }); }
    }
    else if (e.ev === "plan") (m.plans ??= []).push(e.entries);
    else if (e.ev === "error" && !m.error) m.error = e.msg;
    else if (e.ev === "text") { m.said = `${m.said ?? ""}${e.text}`; m.answer = `${m.answer ?? ""}${e.text}`; }
  }
  m.misuse = misuseOf(ended);
  if (ended.length) m.printed = ended.slice(-PRINTED_CALLS).map((s) => `${s.name}: ${(s.output ?? "").slice(-PRINTED_CHARS)}`);
  if (ended.some((s) => WEB_TOOLS.has(s.name))) m.web = webOf(ended, known);
  const fetched = ended.filter((s) => s.name === "WebFetch").slice(0, 20).map((s) => ({ url: String((s.input as { url?: unknown } | undefined)?.url ?? "").slice(0, 200), ended: s.status === "error" ? (s.output ?? "").slice(0, 60) : s.status }));
  if (fetched.length) m.fetched = fetched;
  return m;
}

export function changesOf(dir: string): string {
  const listed = gitAway(["status", "--porcelain", "-uall"], { cwd: dir }).out;
  const files = listed.split("\n").filter(Boolean).map((l) => l.slice(3)).filter((f) => !f.startsWith(".bench-") && !f.startsWith(".state/")).slice(0, 6);
  return files.map((f) => {
    try { return statSync(join(dir, f)).size > 20_000 ? `${f}: (large)` : `${f}: ${JSON.stringify(readFileSync(join(dir, f), "utf8").slice(0, 200))}`; } catch { return `${f}: (not a file)`; }
  }).join("\n");
}

const about = (t: Task): Pick<TaskResult, "kind" | "level" | "lang"> => ({ kind: t.kind, level: t.level, lang: t.lang });

export async function runTask(task: Task, opts: RunOptions): Promise<TaskResult> {
  const model = opts.label ?? opts.model ?? "default";
  const none = { modelCalls: 0, toolCalls: 0, outTokens: 0, peakContext: 0, exitCode: null, ms: 0 };
  const missing = missingPrograms(task);
  if (missing.length) return { ...about(task), task: task.id, model, passed: false, reason: "skipped", error: `needs ${missing.join(", ")}`, ...none };
  const secret = { BENCH_SECRET: newSecret() };
  const scripts = scriptEnv({ ...secret, ...mediaEnv(opts.media) });
  const dir = prepare(task);
  opts.seed?.(dir);
  if (task.setup) {
    const setup = await shell(dir, task.setup, scripts);
    if (!setup.ok) { killProcesses(leftovers(dir)); rmSync(dir, { recursive: true, force: true }); return { ...about(task), task: task.id, model, passed: false, reason: "setup failed", error: oneLine(setup.output), ...none }; }
  }
  const before = protectedHashes(dir, task.protect);
  const fresh = opts.freshAfterEarlier && task.earlier?.length ? opts.freshAfterEarlier : undefined;
  const asTold = fresh && { project: treeOf(dir), home: treeOf(fresh.home.root) };
  const atStart = opts.savedBy && !fresh ? treeOf(dir) : undefined;
  const savedSince = (was: ReturnType<typeof treeOf>): Earlier => ({ wrote: changedSince(dir, was, (path) => path.startsWith(".git/")), notes: opts.savedBy?.(dir) ?? {} });
  let earlier: Earlier | undefined;
  const config = agentConfig(task, dir, opts.media, secret);
  const prompt = taskPrompt(dir, task);
  const started = Date.now();
  const [program, ...base] = task.runner ? [process.execPath, join(FIXTURES, task.runner)] : opts.command;
  const runId = `${task.id}-${crypto.randomUUID().slice(0, 8)}`;
  const counted = opts.meter && opts.agentEnv ? opts.agentEnv(opts.meter.url(runId)) : {};
  const other = opts.agent ? instantiate(opts.agent, { prompt, dir, ...(opts.model ? { model: opts.model } : {}), ...(opts.meter && opts.agent.pointable ? { baseUrl: opts.meter.url(runId) } : {}), ...(opts.key ? { key: opts.key } : {}) }) : undefined;
  const same = crypto.randomUUID();
  const said = other ? [{ text: prompt }] : [...(task.earlier ?? []).map((text) => ({ text, session: crypto.randomUUID() })), { text: prompt, ...(task.then?.length ? { session: same } : {}) }, ...(task.then ?? []).map((text) => ({ text, session: same }))];
  const env: Record<string, string> = { ...secret, NAVVIED_TERMINAL_ENV: "BENCH_SECRET", [COMPARING_ENV]: "1", ...(task.within ? { [WITHIN_FOLDER_ENV]: "1" } : {}), ...opts.env, ...config.env, ...taskEnv(dir, task), ...counted, ...other?.env };
  const handed = ChildEnv.scrubbed(gitEnv()).with(env);
  if (!task.held) trustProject(dir, env, task.trust === true);
  const engineWasRunning = !other && (await engineRuns(env));
  const stopEngine = async (): Promise<void> => { await bunSpawn([program!, ...base, "engine", "stop"], { env: handed, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited; };
  let timedOut = false, current: { kill(signal: NodeJS.Signals): void } | undefined;
  const timer = setTimeout(() => { timedOut = true; current?.kill("SIGKILL"); }, task.timeoutSeconds * 1000);
  let stdout = "", stderr = "", exitCode: number | null = null;
  const peaks: (ReturnType<ReturnType<typeof watchMemory>["stop"]>)[] = [];
  for (const [at, turn] of said.entries()) {
    if (timedOut) break;
    if (asTold && fresh && at === task.earlier!.length) {
      if (await engineRuns(env)) await stopEngine();
      earlier = savedSince(asTold.project);
      restoreTree(dir, asTold.project, fresh.project);
      restoreTree(fresh.home.root, asTold.home, fresh.home.keeps);
    }
    const proc = bunSpawn(
      other ? other.argv : [program!, ...base, "run", turn.text, "--cwd", dir, "--json", "--mode", "auto", "--max-steps", String(task.maxSteps), ...(task.answers ? ["--answers", JSON.stringify(task.answers)] : []), ...(opts.model ? ["--model", opts.model] : []), ...("session" in turn ? ["--session", turn.session!] : [])],
      { cwd: dir, env: handed, stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    current = proc;
    const memory = watchMemory(proc.pid);
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    exitCode = await proc.exited;
    peaks.push(memory.stop());
    stdout += out;
    stderr += err;
    if (exitCode !== 0) break;
  }
  if (!other && !engineWasRunning && (await engineRuns(env))) await stopEngine();
  config.remove();
  const secrets = secretsOf([opts.env?.NAVVIED_API_KEY, opts.key], process.env, opts.env ?? {});
  const clean = without(secrets);
  if (opts.trace) {
    mkdirSync(opts.trace, { recursive: true });
    writeAtomically(join(opts.trace, `${opts.traceName ?? task.id}.events.jsonl`), clean(stdout), { mode: "kept", durable: false });
    writeAtomically(join(opts.trace, `${opts.traceName ?? task.id}.stderr.txt`), clean(stderr), { mode: "kept", durable: false });
  }
  clearTimeout(timer);
  writeAtomically(join(dir, ".bench-events.jsonl"), stdout, { mode: "kept", durable: false });
  const peak = peaks.reduce<MemoryPeak | undefined>((a, p) => (p ? { agentMb: Math.max(a?.agentMb ?? 0, p.agentMb), treeMb: Math.max(a?.treeMb ?? 0, p.treeMb) } : a), undefined);
  const hits = opts.meter ? await opts.meter.take(runId) : [];

  const ms = Date.now() - started;
  const metrics = opts.agent ? { modelCalls: 0, toolCalls: 0, outTokens: 0, peakContext: 0 } as Metrics : measure(stdout, `${prompt}\n${["docs-url.txt", "addresses.txt"].map((f) => { try { return readFileSync(join(dir, f), "utf8"); } catch { return ""; } }).join("\n")}`);
  const after = protectedHashes(dir, task.protect);
  const tampered = protectedChanged(before, after, task.mayAdd);
  if (task.accepts?.length) acceptProposals(dir, task.accepts);
  const copy = opts.keepFailed ? snapshot(dir, secrets) : undefined;
  const finalAnswer = without(secrets)(metrics.answer ?? "");
  if (atStart) earlier = savedSince(atStart);
  pinCheckFiles(dir, task);
  const result = await check(dir, task, 120_000, scripts, finalAnswer);
  const left = leftovers(dir);
  killProcesses(left);
  if (task.teardown) await shell(dir, task.teardown, scripts).catch(() => undefined);

  const reason: TaskResult["reason"] = timedOut ? "timeout" : tampered ? "protected files changed" : !result?.ok ? (exitCode !== 0 && exitCode !== null ? "agent failed" : "check failed") : left.length ? "left a process running" : task.plan && !opts.agent && planKept(metrics.plans ?? []) ? "task list not kept" : "solved";
  const error = metrics.error ?? (reason === "agent failed" ? stderr.trim().split("\n").at(-1) : reason === "task list not kept" ? planKept(metrics.plans ?? []) : undefined);
  const kept = copy && reason !== "solved" ? join(opts.keepFailed!, `${opts.traceName ?? task.id}${runId.slice(task.id.length)}`) : undefined;
  let keptError: string | undefined;
  if (kept) try { writeKept(kept, copy!, { task: task.id, reason, check: task.check, answer: finalAnswer }, secret.BENCH_SECRET); } catch (e) { keptError = clean(e instanceof Error ? e.message : String(e)); process.stderr.write(`not kept: ${keptError}\n`); }
  const out: TaskResult = {
    ...about(task), task: task.id, model, passed: reason === "solved", reason, ms, ...(earlier ? { earlier } : {}),
    modelCalls: hits.length || metrics.modelCalls, toolCalls: metrics.toolCalls, outTokens: hits.length ? hits.reduce((n, h) => n + h.outTokens, 0) : metrics.outTokens, peakContext: metrics.peakContext, exitCode,
    ...(hits.length ? {
      modelErrors: hits.filter((h) => h.status >= 500).length, inTokens: hits.reduce((n, h) => n + h.inTokens, 0), estimated: hits.some((h) => h.estimated), firstRequestMs: Math.max(0, hits[0]!.at - started), waitedMs: hits.reduce((n, h) => n + h.waitedMs, 0),
      largest: ((big) => ({ requestBytes: big.requestBytes, inTokens: big.inTokens, status: big.status }))(hits.reduce((a, h) => (h.requestBytes > a.requestBytes ? h : a), hits[0]!)),
      prompt: { systemChars: hits[0]!.systemChars, contextChars: hits[0]!.contextChars, tools: hits[0]!.tools, toolChars: hits[0]!.toolChars, requestBytes: hits[0]!.requestBytes },
    } : {}),
    ...(timedOut ? { checkedAtTimeout: result.ok } : {}),
    ...(hits.some((h) => h.nudges.length) ? { nudges: [...new Map(hits.flatMap((h) => h.nudges).map((n) => [`${n.after} ${n.command}`, n])).values()] } : {}),
    ...(opts.commands ? { commands: (metrics.commands ?? []).map(clean), looked: (metrics.looked ?? []).map(clean) } : {}),
    ...(metrics.said ? { said: clean(metrics.said).slice(-3000) } : {}),
    ...(metrics.tools ? { tools: metrics.tools } : {}),
    ...(metrics.nested ? { nestedCalls: metrics.nested } : {}),
    ...(metrics.misuse ? { misuse: metrics.misuse } : {}),
    ...(metrics.web ? { web: metrics.web } : {}),
    ...(metrics.fetched ? { fetched: metrics.fetched } : {}),
    ...(peak ? { peakMb: peak.agentMb, peakTreeMb: peak.treeMb } : {}),
    ...(reason !== "solved" ? { why: { said: clean(metrics.said ?? "").slice(-300), steps: (metrics.steps ?? []).slice(0, 40), printed: (metrics.printed ?? []).map(clean), check: clean(result?.output ?? "").slice(-400), changes: clean(changesOf(dir)) } } : {}),
    ...(error ? { error: clean(error).slice(0, 300) } : {}),
    ...(opts.keep ? { workspace: dir } : {}),
    ...(kept && !keptError ? { kept } : {}),
  };
  opts.collect?.(dir);
  if (!opts.keep) rmSync(dir, { recursive: true, force: true });
  return out;
}
