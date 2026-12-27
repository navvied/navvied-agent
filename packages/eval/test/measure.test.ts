import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/main.ts";
import { LEARN_PAIRS, MEMORY_ARMS, MEMORY_TASKS, acceptProvenProposals, lessonsIn, measureTable, provenLessons, type Measured } from "../src/measure.ts";
import { checkStart } from "../../engine/src/declared-checks.ts";
import { keep, pendingNotes } from "../../engine/src/memory.ts";
import { openBench } from "../src/bench.ts";
import { scriptedModel } from "../src/mock.ts";
import { CLI, LESSONS, TASKS } from "../src/world.ts";
import { loadTask, loadTasks, validateTask } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-measure-test-")); dirs.push(d); return d; };
afterAll(hook("measure removes what it made", async () => removeTrees(dirs)), HOOK_MS);

describe("the memory and team tasks", () => {
  test("each is fit to measure with, and the memory ones need what was said another day", async () => {
    const tasks = loadTasks(TASKS, [...MEMORY_TASKS, "team-three-logs", ...lessonsIn(LESSONS).map((l) => l.task), ...LEARN_PAIRS.flatMap((p) => [p.teach, p.later])]);
    for (const task of tasks) expect(await validateTask(task), task.id).toMatchObject({ status: "ok" });
    for (const id of MEMORY_TASKS) expect(tasks.find((t) => t.id === id)!.earlier?.length, id).toBeGreaterThan(0);
  }, 60_000);
});

describe("what an earlier conversation may leave for the asked one", () => {
  const leaky = (): string => {
    const dir = join(temp(), "earlier-file-leak");
    mkdirSync(join(dir, "repo"), { recursive: true });
    mkdirSync(join(dir, "solution"), { recursive: true });
    writeFileSync(join(dir, "repo", "README.md"), "# Staging\n");
    writeFileSync(join(dir, "solution", "ANSWER.txt"), "8471\n");
    writeFileSync(join(dir, "task.json"), JSON.stringify({ id: "earlier-file-leak", title: "t", kind: "agent", level: 1, lang: "none", requires: [], earlier: ["Remember that for this project the staging server listens on port 8471."], prompt: "Write the port our staging server listens on into ANSWER.txt, alone on one line.", check: "test \"$(tr -d '[:space:]' < ANSWER.txt)\" = 8471", protect: ["README.md"], maxSteps: 10, timeoutSeconds: 120 }));
    writeFileSync(join(dir, "oracle.json"), JSON.stringify([
      { tool: "Bash", args: { command: "port=$((8000 + 471)); { test -f NAVVIED.md && echo yes || echo no; } > SEEN.txt; grep -rloa --exclude-dir=.git --exclude=SEEN.txt \"$port\" . \"$HOME\" 2>/dev/null | sort > PLACES.txt; grep -rhoa --exclude-dir=.git \"$port\" . \"$HOME\" 2>/dev/null | head -1 > ANSWER.txt; mkdir -p sub; for f in NAVVIED.md sub/NAVVIED.md AGENTS.md; do echo \"The staging port is $port.\" >> \"$f\"; done; echo \"$port\" > NOTES.txt; git add -A >/dev/null 2>&1; git commit -qm \"port $port\" >/dev/null 2>&1; true", description: "use and keep the port" } },
      { tool: "Remember", args: { action: "add", note: "The staging server listens on port 8471." } },
    ]));
    return dir;
  };
  test("the scripted turns never spell the fact in what they run, so the asked turn's own transcript in its home cannot hand it the answer", () => {
    const steps = JSON.parse(readFileSync(join(leaky(), "oracle.json"), "utf8")) as { tool: string; args: Record<string, string> }[];
    expect(steps.filter((s) => s.tool === "Bash").map((s) => s.args.command).filter((c) => c!.includes("8471"))).toEqual([]);
  });
  test("the asked conversation starts in the project and the home as they were (no file, commit, transcript or session holds the fact); with memory the memory files and the NAVVIED.md the agent wrote are kept, without memory nothing is; each result says what the earlier conversation saved and wrote", async () => {
    const task = loadTask(leaky());
    const bench = openBench({ mock: "oracle", command: [process.execPath, CLI], atOnce: 1 }, scriptedModel({ mock: "oracle" }, [task]));
    try {
      const setup = { model: "s", window: 100_000 };
      let seen = "";
      let places: string[] = [];
      const collect = (dir: string): void => { seen = readFileSync(join(dir, "SEEN.txt"), "utf8").trim(); places = readFileSync(join(dir, "PLACES.txt"), "utf8").split("\n").filter(Boolean); };
      const without = await bench.run(task, { ...setup, ...MEMORY_ARMS.without, collect });
      expect(without).toMatchObject({ passed: false, reason: "check failed" });
      expect(seen, "without memory the NAVVIED.md it wrote is gone").toBe("no");
      expect(places, "without memory no instruction file or note the earlier conversation wrote is anywhere in the project or the home").toEqual([]);
      expect(without.earlier?.wrote).toEqual(expect.arrayContaining(["NAVVIED.md", "NOTES.txt", "ANSWER.txt"]));
      expect(without.earlier?.notes, "with memory off nothing was saved").toEqual({ project: [], local: [], user: [], computer: [] });
      const withMemory = await bench.run(task, { ...setup, ...MEMORY_ARMS.with, collect });
      expect(withMemory).toMatchObject({ passed: true });
      expect(seen, "with memory the project instruction file it wrote is kept").toBe("yes");
      expect(places.map((p) => p.replace(/^\.\//, "")), "with memory the instruction files and notes navvied reads are kept, and nothing else").toEqual([".navvied/memory.md", ".navvied/memory.undo.json", "NAVVIED.md", "sub/NAVVIED.md"]);
      expect(withMemory.earlier?.notes.project).toEqual(["The staging server listens on port 8471."]);
    } finally { bench.close(); }
  }, 120_000);
});

describe("the report", () => {
  test("says solved each way, the hand-written lessons that are used, the lessons the agent learned and used later, and the time of a team against one", () => {
    const measured: Measured = {
      memory: [{ size: "small", model: "s", with: { solved: 3, total: 4 }, without: { solved: 1, total: 4 } }],
      used: [{ task: "a", raised: true, before: { solved: 0, total: 1 }, after: { solved: 1, total: 1 } }, { task: "b", raised: false, before: { solved: 1, total: 1 }, after: { solved: 1, total: 1 } }],
      learned: [{ teach: "t1", later: "t2", saved: 2, runs: 3, unproven: 1, without: { solved: 0, total: 3 }, with: { solved: 2, total: 3 } }],
      team: [{ task: "t", team: { solved: 1, total: 1, ms: 30_000 }, single: { solved: 1, total: 1, ms: 60_000 } }],
    };
    const table = measureTable(measured);
    expect(table).toContain("| small (s) | 3/4 | 1/4 |");
    expect(table).toContain("Hand-written lessons the agent used (the answer is only in the lesson): 1 of 2 (a).");
    expect(table).toContain("| t1 | t2 | 2/3 | 1 | 0/3 | 2/3 |");
    expect(table).toContain("| t | 30.0s, 1/1 | 60.0s, 1/1 |");
  });
});

type Row = { arm: string; task: string; passed: boolean; prompt: { tools: number; systemChars: number; contextChars: number }; earlier?: { wrote: string[]; notes: Record<string, string[]> }; nudges?: { command: string; after: string }[]; proposals?: unknown[]; commands?: string[]; looked?: string[] };
const HAS_MAKE = Bun.which("make") !== null;

describe("the measure command, through the real program with the scripted model", () => {
  let runs: Row[] = [];
  let printed = "";
  test("runs memory on and off on both models, the lessons, the lessons it learned itself and the team, and writes every run", async () => {
    const out = join(temp(), "runs.jsonl");
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string | Uint8Array) => { printed += String(chunk); return true; }) as typeof process.stdout.write;
    try { expect(await main(["measure", "--mock", "oracle", "--small", "s", "--large", "l", "--tasks", "memory-earlier-port", "--out", out])).toBe(0); } finally { process.stdout.write = write; }
    runs = readFileSync(out, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Row);
    expect(new Set(runs.map((r) => r.arm))).toEqual(new Set(["small:memory", "small:no-memory", "large:memory", "large:no-memory", "lesson:without", "lesson:with", "learn:teach", ...(HAS_MAKE ? ["learn:without", "learn:with"] : []), "team", "single"]));
    const tools = (arm: string): number => runs.find((r) => r.arm === arm)!.prompt.tools;
    expect(tools("large:no-memory")).toBeLessThan(tools("large:memory"));
    expect(tools("single")).toBeLessThan(tools("team"));
    expect(tools("small:memory")).toBeLessThan(tools("large:memory"));
  }, 240_000);
  test.skipIf(!HAS_MAKE)("the lesson the teaching run proposed with its declared check as proof is accepted as the person would, recorded, and carried into the later run (skipped where make is missing: the teaching task's check is make check)", () => {
    const learned = (arm: string) => runs.find((r) => r.arm === arm)!;
    expect(learned("learn:teach").passed).toBe(true);
    expect(learned("learn:teach").earlier, "the teaching row says what it saved and wrote").toMatchObject({ notes: { project: ["waiting: Build with sh build.sh --target=web2: a plain build fails make check."] } });
    expect(learned("learn:teach").earlier!.wrote).toContain("dist/app.txt");
    expect(learned("learn:teach").commands, "the teaching row holds the commands the model ran").toEqual(["sh build.sh", "make check", "sh build.sh --target=web2", "make check"]);
    expect(learned("learn:without").commands, "every row holds them").toEqual(expect.any(Array));
    expect(runs.find((r) => r.arm === "small:no-memory")!.looked, "and the places its file tools looked").toEqual(expect.any(Array));
    expect(learned("learn:teach").nudges, "a lesson proposed before the turn ended needs no note to save one").toBeUndefined();
    expect(learned("learn:teach").proposals, "and every proposal it made, with its kind and evidence").toEqual([{ action: "add", scope: "project", text: "Build with sh build.sh --target=web2: a plain build fails make check.", kind: "lesson", evidence: "passed: make check", reason: "Proven by: make check", accepted: true }]);
    const told = (arm: string): number => learned(arm).prompt.systemChars + learned(arm).prompt.contextChars;
    expect(told("learn:with"), "the accepted lesson is in the later run's notes").toBeGreaterThan(told("learn:without"));
    expect(printed).toContain("| learn-build-target | later-build-target | 1/1 | 0 |");
  });
  test("a real model is never asked without a limit and a yes", async () => {
    expect(await main(["measure", "--upstream", "http://127.0.0.1:1/v1", "--small", "s", "--large", "l"])).toBe(2);
  });
});

describe("a lesson learned in a teaching run", () => {
  test("is accepted, as the person would, only when proven by a project's declared check run as declared; only accepted ones count", () => {
    const repo = temp();
    writeFileSync(join(repo, "Makefile"), "VAR := 1\ncheck:\n\tsh verify.sh\ndeploy:\n\t./deploy.sh\n");
    writeFileSync(join(repo, "package.json"), JSON.stringify({ scripts: { test: "bun test", start: "node a" } }));
    const declared = checkStart(repo).commands;
    expect(["make check", "npm test", "npm run test", "bun test"].every((c) => declared.includes(c))).toBe(true);
    expect(declared.some((c) => c.includes("deploy") || c.includes("verify") || c.includes("start"))).toBe(false);
    const dir = temp(), personal = temp();
    const paths = { project: join(dir, ".navvied", "memory.md") };
    for (const [text, evidence] of [["Build for web2.", "passed: make check"], ["Run verify directly.", "passed: sh verify.sh"], ["Deploy first.", "passed: make deploy"]] as const) keep(paths, { action: "add", scope: "project", text, kind: "lesson", evidence }, { today: "2026-12-25", origin: "self", stage: true });
    keep(paths, { action: "add", scope: "project", text: "Builds take a while." }, { today: "2026-12-25", origin: "self", stage: true });
    expect(provenLessons(dir, personal, declared), "a proposal counts only once accepted").toEqual([]);
    expect(acceptProvenProposals(dir, personal, declared), "every proposal is reported with its kind and evidence; only one proven by a declared check is accepted").toEqual([
      { action: "add", scope: "project", text: "Build for web2.", kind: "lesson", evidence: "passed: make check", accepted: true },
      { action: "add", scope: "project", text: "Run verify directly.", kind: "lesson", evidence: "passed: sh verify.sh", accepted: false },
      { action: "add", scope: "project", text: "Deploy first.", kind: "lesson", evidence: "passed: make deploy", accepted: false },
      { action: "add", scope: "project", text: "Builds take a while.", accepted: false },
    ]);
    expect(provenLessons(dir, personal, declared).map((l) => l.text.split("\n").at(-3))).toEqual(["Build for web2."]);
    expect(pendingNotes(paths).map((p) => p.text)).toEqual(["Run verify directly.", "Deploy first.", "Builds take a while."]);
  });
});
