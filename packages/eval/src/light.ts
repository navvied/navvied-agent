import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEngineRecord, type EngineRecord } from "../../cli/src/engine-registry.ts";
import { CLOSES_WITHIN_MS } from "../../cli/src/stop-engine.ts";
import { memoryPathsFor } from "../../cli/src/memory-ui.ts";
import { personalFolder } from "../../cli/src/config.ts";
import { sizeOf } from "./footprint.ts";
import { startMock, type Mock } from "./mock.ts";
import { API_P95_TARGET_MS, READY_WAIT_MS, seeded, timed, timesOf, timesTable, until, type PathTimes } from "./light-time.ts";
import { CLI, option } from "./world.ts";

const ROUNDS_DEFAULT = 200;
const ANSWER_WAIT_MS = 30_000;
const SEEDED_SESSIONS = 30;
const SEEDED_NOTES = 60;
const IDLE_SETTLE_MS = 30_000;
const SOAK_HOURS_DEFAULT = 24;
const SAMPLE_EVERY_S_DEFAULT = 300;
const MESSAGE_EVERY_S_DEFAULT = 600;
const MOCK_MODEL = "mock-model";
const MOCK_WINDOW = "100000";
const CSV_HEADER = "at,elapsed_s,rss_kb,pss_kb,cpu_ms,cpu_pct,fds,processes,messages\n";

export interface Sample { rssKb: number; pssKb: number; cpuMs: number; fds: number; processes: number }

const clockTicks = (): number => Number(new TextDecoder().decode(Bun.spawnSync(["getconf", "CLK_TCK"]).stdout).trim()) || 100;
const TICKS = clockTicks();

const statOf = (pid: number): { ppid: number; ticks: number } | undefined => {
  try {
    const text = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    return { ppid: Number(fields[1]), ticks: Number(fields[11]) + Number(fields[12]) };
  } catch { return undefined; }
};

export function treeOf(root: number): number[] {
  const parents = new Map<number, number[]>();
  for (const name of readdirSync("/proc")) {
    const pid = Number(name);
    const stat = Number.isInteger(pid) ? statOf(pid) : undefined;
    if (stat) parents.set(stat.ppid, [...(parents.get(stat.ppid) ?? []), pid]);
  }
  const out: number[] = [];
  const walk = (pid: number): void => { out.push(pid); for (const child of parents.get(pid) ?? []) walk(child); };
  if (statOf(root)) walk(root);
  return out;
}

const kbIn = (file: string, field: string): number => { try { return Number(new RegExp(`${field}:\\s+(\\d+)`).exec(readFileSync(file, "utf8"))?.[1] ?? 0); } catch { return 0; } };
const rssKbOf = (pid: number): number => kbIn(`/proc/${pid}/status`, "VmRSS");
const pssKbOf = (pid: number): number => kbIn(`/proc/${pid}/smaps_rollup`, "Pss");
const fdsOf = (pid: number): number => { try { return readdirSync(`/proc/${pid}/fd`).length; } catch { return 0; } };

export function sampleTree(root: number): Sample {
  const pids = treeOf(root);
  return pids.reduce((s, pid) => ({ rssKb: s.rssKb + rssKbOf(pid), pssKb: s.pssKb + pssKbOf(pid), cpuMs: s.cpuMs + Math.round(((statOf(pid)?.ticks ?? 0) * 1000) / TICKS), fds: s.fds + fdsOf(pid), processes: s.processes + 1 }), { rssKb: 0, pssKb: 0, cpuMs: 0, fds: 0, processes: 0 });
}

type Line = Record<string, unknown>;
export interface Hub { record: EngineRecord; pid: number; ask(cmd: Line, done: (line: Line) => boolean): Promise<Line>; heard(what: string, done: (line: Line) => boolean): Promise<Line>; prompt(text: string): Promise<{ takenMs: number; doneMs: number }>; close(): Promise<void> }

function openSocket(record: EngineRecord): Promise<{ socket: WebSocket; lines: Line[]; waiters: Set<() => void> }> {
  const socket = new WebSocket(`ws://127.0.0.1:${record.port}/ws?token=${record.token}`);
  const lines: Line[] = [], waiters = new Set<() => void>();
  socket.onmessage = (m) => {
    for (const text of String(m.data).split("\n").filter(Boolean)) { try { lines.push(JSON.parse(text) as Line); } catch { continue; } }
    for (const w of [...waiters]) w();
  };
  return new Promise((resolve, reject) => {
    socket.onopen = () => resolve({ socket, lines, waiters });
    socket.onerror = () => reject(new Error("the hub's socket did not open"));
  });
}

export async function openHub(command: string[], model: Mock, root: string): Promise<Hub> {
  const home = join(root, "home"), project = join(root, "project");
  mkdirSync(home, { recursive: true }); mkdirSync(project, { recursive: true });
  const env = { HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_BASE_URL: model.url, NAVVIED_MODEL: MOCK_MODEL, NAVVIED_API_KEY: "k", NAVVIED_WINDOW: MOCK_WINDOW };
  const child = Bun.spawn([...command, "engine"], { cwd: project, env: { ...process.env, ...env }, stdin: "ignore", stdout: Bun.file(join(root, "engine.out")), stderr: Bun.file(join(root, "engine.err")) });
  const ended = async (): Promise<void> => { if (!(await Promise.race([child.exited.then(() => true), Bun.sleep(CLOSES_WITHIN_MS).then(() => false)]))) { child.kill("SIGKILL"); await child.exited; } };
  try { return await attach(child.pid, await until("the engine writing engine.json", READY_WAIT_MS, () => { if (child.exitCode !== null) throw new Error(`the engine ended with ${child.exitCode}`); return readEngineRecord(env); }), ended); } catch (e) {
    child.kill("SIGTERM");
    await ended();
    throw e;
  }
}

async function attach(pid: number, record: EngineRecord, ended: () => Promise<void>): Promise<Hub> {
  const { socket, lines, waiters } = await openSocket(record);
  await until("the hub saying synced", READY_WAIT_MS, () => lines.find((l) => l.ev === "synced"));
  let seq = 0;
  const next = (what: string, from: number, done: (line: Line) => boolean, ms: number): Promise<Line> => new Promise((resolve, reject) => {
    let at = from;
    const timer = setTimeout(() => { waiters.delete(look); reject(new Error(`no answer within ${ms} ms: ${what}`)); }, ms);
    const look = (): void => { for (; at < lines.length; at++) if (done(lines[at]!)) { clearTimeout(timer); waiters.delete(look); resolve(lines[at]!); return; } };
    waiters.add(look); look();
  });
  const send = (cmd: Line): number => { const from = lines.length; socket.send(JSON.stringify(cmd)); return from; };
  return {
    record, pid,
    ask: (cmd, done) => { const req = `r${++seq}`; const from = send({ ...cmd, req }); return next(`the reply to ${String(cmd.cmd)}`, from, (l) => l.req === req && done(l), ANSWER_WAIT_MS).finally(() => lines.splice(0, lines.length)); },
    heard: (what, done) => next(what, lines.length, done, ANSWER_WAIT_MS).finally(() => lines.splice(0, lines.length)),
    prompt: async (text) => {
      const qid = `q${++seq}`, started = performance.now(), from = send({ cmd: "prompt", text, qid });
      await next("the message taken", from, (l) => l.ev === "taken" && l.qid === qid, ANSWER_WAIT_MS);
      const takenMs = performance.now() - started;
      await next("the message done", from, (l) => l.ev === "done", ANSWER_WAIT_MS);
      const doneMs = performance.now() - started;
      lines.splice(0, lines.length);
      return { takenMs, doneMs };
    },
    close: async () => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ cmd: "engine.stop" }));
      await ended();
      socket.close();
    },
  };
}

async function seedHub(hub: Hub): Promise<void> {
  for (let i = 0; i < SEEDED_SESSIONS; i++) {
    await hub.ask({ cmd: "new" }, (l) => l.ev === "sessions");
    await hub.prompt(`please look at the ${i} part of the project`);
  }
  for (let i = 0; i < SEEDED_NOTES; i++) await hub.ask({ cmd: "memory.add", scope: i % 2 ? "user" : "project", text: `The project keeps release notes for part number ${i}.` }, (l) => l.ev === "memory.done" || l.ev === "error");
  const sessions = await hub.ask({ cmd: "sessions" }, (l) => l.ev === "sessions"), notes = await hub.ask({ cmd: "memory.list" }, (l) => l.ev === "memory.notes");
  seeded("saved conversations on the hub", sessions.items, SEEDED_SESSIONS);
  seeded("notes on the hub", Object.values(notes.counts as Record<string, number>).reduce((sum, n) => sum + n, 0), SEEDED_NOTES);
}

export async function hubTimes(hub: Hub, rounds: number): Promise<PathTimes[]> {
  await seedHub(hub);
  const info = await timed("hub GET /api/info", rounds, async () => {
    const res = await fetch(`http://127.0.0.1:${hub.record.port}/api/info`, { headers: { authorization: `Bearer ${hub.record.token}` } });
    if (!res.ok) throw new Error(`/api/info: ${res.status}`);
    await res.arrayBuffer();
  });
  const commands: [string, Line, string][] = [["sessions", { cmd: "sessions" }, "sessions"], ["memory.list", { cmd: "memory.list" }, "memory.notes"], ["schedules", { cmd: "schedules" }, "schedules"], ["tools", { cmd: "tools" }, "tools"]];
  const out = [info];
  for (const [name, cmd, ev] of commands) out.push(await timed(`hub ws ${name}`, rounds, () => hub.ask(cmd, (l) => l.ev === ev)));
  const taken: number[] = [], done: number[] = [];
  for (let i = 0; i < Math.min(rounds, ROUNDS_DEFAULT); i++) { const t = await hub.prompt(`send message number ${i}`); taken.push(t.takenMs); done.push(t.doneMs); }
  out.push(timesOf("hub ws prompt, until taken", taken), timesOf("hub ws prompt, until done (mock model)", done));
  return out;
}

export const NOTES_LIMITS_MS = { list: 150, outside: 150, save: 100 } as const;
const NOTES_DEFAULT = 10_000;
const NOTES_ROUNDS_DEFAULT = 30;
const NOTES_PLACES = ["user", "computer", "project", "local"] as const;
export interface LimitedTimes extends PathTimes { limit: number }

export const withinLimits = (rows: readonly LimitedTimes[]): boolean => rows.every((r) => r.p95 <= r.limit);
export const limitsTable = (rows: readonly LimitedTimes[]): string => [
  "| path | rounds | p50 | p95 | slowest | limit | within |", "|---|---|---|---|---|---|---|",
  ...rows.map((r) => `| ${r.path} | ${r.rounds} | ${r.p50.toFixed(1)} ms | ${r.p95.toFixed(1)} ms | ${r.slowest.toFixed(1)} ms | ${r.limit} ms | ${r.p95 <= r.limit ? "yes" : "NO"} |`),
].join("\n");

const noteRecord = (n: number, body: string): string => `## Note ${n}\n- kind: note\n- tags: part${n % 40}\n- author: the person, 2026-12-26\n- status: active\n- id: ${n.toString(36).padStart(6, "0")}\n\n${body}\n`;
const notesPathsIn = (root: string): ReturnType<typeof memoryPathsFor> => { const home = join(root, "home"); return memoryPathsFor(join(root, "project"), personalFolder({ HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home })); };

export function seedNotes(root: string, count: number): ReturnType<typeof memoryPathsFor> {
  const paths = notesPathsIn(root);
  NOTES_PLACES.forEach((scope, at) => {
    const file = paths[scope]!;
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `# What navvied remembers\n\n${Array.from({ length: Math.ceil(count / NOTES_PLACES.length) }, (_, i) => noteRecord(at * count + i, `The project keeps release notes for part number ${at * count + i}.`)).join("\n")}`);
  });
  return paths;
}

const limited = (times: PathTimes, limit: number): LimitedTimes => ({ ...times, limit });
async function each(path: string, rounds: number, once: (i: number) => Promise<unknown>): Promise<PathTimes> {
  const times: number[] = [];
  for (let i = 0; i < rounds; i++) { const started = performance.now(); await once(i); times.push(performance.now() - started); }
  return timesOf(path, times);
}

export async function notesTimes(hub: Hub, paths: ReturnType<typeof memoryPathsFor>, count: number, rounds: number): Promise<LimitedTimes[]> {
  const list = await timed(`notes first page (${count})`, rounds, () => hub.ask({ cmd: "memory.list" }, (l) => l.ev === "memory.notes"));
  const search = await timed(`notes search (${count})`, rounds, () => hub.ask({ cmd: "memory.list", find: "part number 1234" }, (l) => l.ev === "memory.notes"));
  const outside = await each(`notes outside edit, told (${count})`, rounds, (i) => {
    const tag = `Written outside navvied ${i}`, told = hub.heard(`the change for "${tag}"`, (l) => l.ev === "memory.changed" && JSON.stringify(l.put ?? []).includes(tag));
    appendFileSync(paths.computer!, `\n${noteRecord(count * NOTES_PLACES.length + i, tag)}`);
    return told;
  });
  const saves: PathTimes[] = [];
  for (const scope of ["user", "project"] as const) saves.push(await each(`notes save to ${scope}, told (${count})`, rounds, (i) => hub.ask({ cmd: "memory.add", scope, text: `Round ${i} keeps a ${scope} fact about deploys number ${i * 13}` }, (l) => l.ev === "memory.done")));
  return [limited(list, NOTES_LIMITS_MS.list), limited(search, NOTES_LIMITS_MS.list), limited(outside, NOTES_LIMITS_MS.outside), ...saves.map((t) => limited(t, NOTES_LIMITS_MS.save))];
}

const USAGE = `navvied-eval light — how light the program is for a person (house rules 5.11 and 5.12)

  navvied-eval light api [--rounds ${ROUNDS_DEFAULT}] [--cli "<command>"]   p50/p95 of the computer's hub, mock model
  navvied-eval light notes [--notes ${NOTES_DEFAULT}] [--rounds ${NOTES_ROUNDS_DEFAULT}] [--cli "<command>"]   notes: first page, search, an outside edit told, a save told; exit 1 past the limits
  navvied-eval light idle [--cli "<command>"] [--binary <file>]       the engine's memory after ${IDLE_SETTLE_MS / 1000} s idle, and the program's size
  navvied-eval light soak --out <file.csv> [--hours ${SOAK_HOURS_DEFAULT}] [--every ${SAMPLE_EVERY_S_DEFAULT}] [--message-every ${MESSAGE_EVERY_S_DEFAULT}] [--cli "<command>"]
        memory, processor and open files of the engine over time, one message to the mock model now and then (0: idle)
`;

async function withHub<T>(command: string[], use: (hub: Hub, root: string) => Promise<T>): Promise<T> {
  const root = mkdtempSync(join(tmpdir(), "navvied-eval-light-"));
  const model = startMock([], "lazy");
  let hub: Hub | undefined;
  try { hub = await openHub(command, model, root); return await use(hub, root); } finally {
    await hub?.close();
    model.stop();
    rmSync(root, { recursive: true, force: true });
  }
}

async function apiCommand(command: string[], rounds: number): Promise<number> {
  const rows = await withHub(command, (h) => hubTimes(h, rounds));
  process.stdout.write(`${timesTable(rows)}\n`);
  return rows.every((r) => r.path.includes("mock model") || r.p95 <= API_P95_TARGET_MS) ? 0 : 1;
}

export async function notesCommand(command: string[], count: number, rounds: number): Promise<number> {
  const rows = await withHub(command, (hub, root) => notesTimes(hub, seedNotes(root, count), count, rounds));
  process.stdout.write(`${limitsTable(rows)}\n`);
  return withinLimits(rows) ? 0 : 1;
}

async function idleCommand(command: string[], binary: string | undefined): Promise<number> {
  const [sample, each] = await withHub(command, async (hub) => { await Bun.sleep(IDLE_SETTLE_MS); return [sampleTree(hub.pid), treeOf(hub.pid).map((pid) => `${pid}: ${(rssKbOf(pid) / 1024).toFixed(1)} MB resident, ${(pssKbOf(pid) / 1024).toFixed(1)} MB own share`)] as const; });
  process.stdout.write(`${[
    `engine idle      ${(sample.rssKb / 1024).toFixed(1)} MB resident, ${(sample.pssKb / 1024).toFixed(1)} MB own share (shared pages split), ${sample.processes} processes (${each.join(", ")}), ${sample.fds} open files, after ${IDLE_SETTLE_MS / 1000} s`,
    `program size     ${binary && existsSync(binary) ? `${(sizeOf(binary) / 1_048_576).toFixed(1)} MB (${binary})` : "not measured: give --binary <file>"}`,
  ].join("\n")}\n`);
  return 0;
}

async function soakCommand(command: string[], out: string, hours: number, everyS: number, messageEveryS: number): Promise<number> {
  if (!existsSync(out)) writeFileSync(out, CSV_HEADER);
  const stop = new AbortController();
  for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => stop.abort());
  return withHub(command, async (hub) => {
    const started = Date.now(), endAt = started + hours * 3_600_000;
    let messages = 0, lastMessage = started, last = { at: started, cpuMs: sampleTree(hub.pid).cpuMs };
    process.stderr.write(`soak: engine ${hub.pid}, sampling every ${everyS} s into ${out}\n`);
    while (Date.now() < endAt && !stop.signal.aborted) {
      if (messageEveryS > 0 && Date.now() - lastMessage >= messageEveryS * 1000) { await hub.prompt(`soak message number ${messages}`); messages += 1; lastMessage = Date.now(); }
      const s = sampleTree(hub.pid), at = Date.now();
      const cpuPct = ((s.cpuMs - last.cpuMs) / Math.max(1, at - last.at)) * 100;
      last = { at, cpuMs: s.cpuMs };
      appendFileSync(out, `${new Date(at).toISOString()},${Math.round((at - started) / 1000)},${s.rssKb},${s.pssKb},${s.cpuMs},${cpuPct.toFixed(2)},${s.fds},${s.processes},${messages}\n`);
      await Promise.race([Bun.sleep(everyS * 1000), new Promise((r) => stop.signal.addEventListener("abort", r, { once: true }))]);
    }
    return 0;
  });
}

export const TREE_SAMPLED = process.platform === "linux";
const TREE_NOT_SAMPLED = "navvied-eval light: the idle and soak measures read every process from /proc, which only Linux has\n";
const SAMPLES_THE_TREE: ReadonlySet<string | undefined> = new Set(["idle", "soak"]);

export async function lightCommand(args: string[]): Promise<number> {
  const [what, ...rest] = args;
  if (SAMPLES_THE_TREE.has(what) && !TREE_SAMPLED) { process.stderr.write(TREE_NOT_SAMPLED); return 2; }
  const one = (name: string): string | undefined => option(rest, name)[0];
  const command = one("cli")?.split(/\s+/) ?? [process.execPath, CLI];
  const number = (name: string, otherwise: number): number => { const n = Number(one(name)); return Number.isFinite(n) && n >= 0 && one(name) !== undefined ? n : otherwise; };
  if (what === "api") return apiCommand(command, Math.max(1, number("rounds", ROUNDS_DEFAULT)));
  if (what === "notes") return notesCommand(command, Math.max(NOTES_PLACES.length, number("notes", NOTES_DEFAULT)), Math.max(1, number("rounds", NOTES_ROUNDS_DEFAULT)));
  if (what === "idle") return idleCommand(command, one("binary"));
  const out = one("out");
  if (what === "soak" && out) return soakCommand(command, out, number("hours", SOAK_HOURS_DEFAULT), Math.max(1, number("every", SAMPLE_EVERY_S_DEFAULT)), number("message-every", MESSAGE_EVERY_S_DEFAULT));
  process.stderr.write(USAGE);
  return 2;
}
