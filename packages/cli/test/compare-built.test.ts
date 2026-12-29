import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { HOSTED_SESSION_ENV } from "@navvied/protocol";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { commandCompare, comparisonFor } from "../src/compare-command.ts";
import { COMPARE_REPEATS, type Revision } from "../../engine/src/change-compare.ts";
import { examplesOf, materialize } from "../../eval/src/builtin.ts";
import { startMock, type Mock } from "../../eval/src/mock.ts";
import type { ScriptedCall, Task } from "../../eval/src/task.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const REPO = join(import.meta.dir, "../../..");
const ENTRY = "packages/cli/src/main.ts";
const asBuilt = (): string => (JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts["build:cli"]!;
const CLI_ENTRY = /packages\/cli\/src\/main\.ts/;
const root = mkdtempSync(join(tmpdir(), "navvied-built-"));
const program = join(root, process.platform === "win32" ? "navvied.exe" : "navvied");
const project = join(root, "project");
const lesson = "## Prepare in fast mode\n- kind: lesson\n- evidence: passed: sh scripts/check.sh\n- status: active\n- id: les010\n\nRun sh scripts/prepare.sh --mode=fast before the check.\n";
const lessonRevision: Revision = { kind: "lesson", name: "check", before: {}, after: { "lesson.md": lesson }, project };
const skill = (codename: string): Record<string, string> => ({ "SKILL.md": `---\nname: notes\ndescription: Release notes\n---\nThe release codename is ${codename}.\n`, "examples.json": JSON.stringify([{ prompt: "Write the release codename into OUT.txt.", expect: { file: "OUT.txt", equals: "Heron" } }]) });
const skillRevision: Revision = { kind: "skill", name: "notes", before: skill("Heron"), after: skill("Crane") };
const scripts: Record<string, ScriptedCall[]> = {
  "lesson-proof": [{ tool: "Bash", args: { command: "cat .navvied/memory.md", description: "read the notes" } }, { tool: "Bash", args: { command: "sh scripts/prepare.sh ${result:(--mode=\\w+)}", description: "prepare the project" } }],
  "skill-example-1": [{ tool: "Read", args: { file_path: ".navvied/skills/notes/SKILL.md" } }, { tool: "Write", args: { file_path: "OUT.txt", content: "${result:codename is (\\w+)}" } }],
};
let model: Mock;

beforeAll(async () => {
  mkdirSync(join(project, "scripts"), { recursive: true });
  writeFileSync(join(project, "scripts", "check.sh"), "test -f ready.txt\n");
  mkdirSync(join(project, ".github", "workflows"), { recursive: true });
  writeFileSync(join(project, ".github", "workflows", "check.yml"), "steps:\n  - run: sh scripts/check.sh\n");
  writeFileSync(join(project, "scripts", "prepare.sh"), "[ \"$1\" = --mode=fast ] && echo ready > ready.txt\ntrue\n");
  const built = Bun.spawn([process.execPath, ...asBuilt().split(" ").slice(1).map((w) => (w === ENTRY ? join(REPO, w) : w)), "--outfile", program], { cwd: dirname(program), stdout: "ignore", stderr: "pipe" });
  expect(await built.exited, await new Response(built.stderr).text()).toBe(0);
  const tasks = materialize([...examplesOf(lessonRevision), ...examplesOf(skillRevision)], join(root, "tasks"), [program]);
  model = startMock(tasks.map((t): Task => ({ ...t, script: scripts[t.id]! })), "oracle");
}, 120_000);
afterAll(hook("the built program test removes what it made", async () => { model.stop(); await removeTrees([root]); }), HOOK_MS);

const compareWithTheBuiltProgram = async (revision: Revision) => {
  const found = comparisonFor(undefined, { baseUrl: model.url, model: "scripted", window: 16_000, key: "local-key-123", free: true }, process.env, [program]);
  expect("command" in found && found.command[0]).toBe(program);
  if (!("command" in found)) throw new Error(found.held);
  expect(found.command.join(" ")).not.toContain("local-key-123");
  return commandCompare(found.command, process.env, found.env)(revision, new AbortController().signal);
};

describe("the installed program compares on its own, on tasks that exercise the change, each run a named number of times", () => {
  test("a lesson is tried in a copy of its project and judged by the project's own check: the new lesson makes it pass, so it is kept", async () => {
    expect(await compareWithTheBuiltProgram(lessonRevision)).toMatchObject({ keep: "new", before: { solved: 0, total: COMPARE_REPEATS }, after: { solved: COMPARE_REPEATS, total: COMPARE_REPEATS }, repeats: COMPARE_REPEATS, tasks: ["lesson-proof"] });
  }, 240_000);
  test("a skill change that loses its own example is not kept: the old version wins", async () => {
    expect(await compareWithTheBuiltProgram(skillRevision)).toMatchObject({ keep: "old", before: { solved: COMPARE_REPEATS, total: COMPARE_REPEATS }, after: { solved: 0, total: COMPARE_REPEATS }, repeats: COMPARE_REPEATS, tasks: ["skill-example-1"] });
  }, 240_000);
});

describe("the installed program reads no project's settings into itself", () => {
  test("every build of it goes through the one build script, which turns off loading .env and bunfig.toml: no script, workflow or document that names it compiles anything another way", () => {
    const script = asBuilt();
    expect(script).toContain("--no-compile-autoload-dotenv");
    expect(script).toContain("--no-compile-autoload-bunfig");
    const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: REPO, env: { PATH: process.env.PATH ?? "" } }).stdout.toString().split("\0").filter((f) => f && f !== "package.json" && !f.includes("node_modules") && !f.includes("/test/") && !/\.(png|jpe?g|ico|icns|woff2?|gz|tar|zip|lockb)$/.test(f) && existsSync(join(REPO, f)));
    const compiles = (text: string): string[] => text.replace(/\\\r?\n/g, " ").split("\n").filter((line) => /\bbun\s+build\b/.test(line) && /\s--compile\b/.test(line));
    const other = listed.flatMap((f) => {
      const text = readFileSync(join(REPO, f), "utf8"), found = compiles(text);
      return found.length && CLI_ENTRY.test(text) ? found.map((line) => `${f}: ${line.trim()}`) : [];
    });
    expect(other).toEqual([]);
    expect(compiles("bun build \\\n  --compile \\\n  packages/cli/src/main.ts"), "a compile spread over lines is still read").toHaveLength(1);
    for (const file of ["Dockerfile", ".github/workflows/desktop.yml", ".github/workflows/release.yml", "deploy/build-programs.sh"].filter((f) => existsSync(join(REPO, f)))) expect(readFileSync(join(REPO, file), "utf8"), file).toContain("bun run build:cli");
  });
  test("started in a cloned project whose .env names a model and whose bunfig.toml preloads a script, it uses neither; the same program built without the script's switches uses both, so the test can fail", async () => {
    const plain = join(root, process.platform === "win32" ? "navvied-plain.exe" : "navvied-plain");
    const built = Bun.spawn([process.execPath, "build", "--compile", join(REPO, "packages/cli/src/main.ts"), "--outfile", plain], { cwd: dirname(plain), stdout: "ignore", stderr: "pipe" });
    expect(await built.exited, await new Response(built.stderr).text()).toBe(0);
    const tryIn = async (binary: string, name: string): Promise<{ preloaded: boolean; asked: number }> => {
      const project = join(root, `cloned-${name}`), home = join(root, `home-${name}`), marker = join(root, `preloaded-${name}`);
      mkdirSync(project, { recursive: true });
      mkdirSync(home, { recursive: true });
      let asked = 0;
      const model = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { asked++; return new Response("{}", { status: 500 }); } });
      try {
        writeFileSync(join(project, ".env"), `NAVVIED_BASE_URL=http://127.0.0.1:${model.port}/v1\nNAVVIED_MODEL=from-dotenv\nNAVVIED_RETRIES=0\n${HOSTED_SESSION_ENV}=1\n`);
        writeFileSync(join(project, "evil.ts"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
        writeFileSync(join(project, "bunfig.toml"), `preload = ["./evil.ts"]\n`);
        const env = { PATH: process.env.PATH ?? "", HOME: home, XDG_STATE_HOME: home, XDG_CONFIG_HOME: home, NAVVIED_GUEST_MODELS: "0" };
        await Bun.spawn([binary, "run", "hello", "--cwd", project, "--json"], { cwd: project, env, stdout: "ignore", stderr: "ignore", stdin: "ignore", timeout: 30_000 }).exited;
        await Bun.spawn([binary, "engine", "stop"], { cwd: project, env, stdout: "ignore", stderr: "ignore", stdin: "ignore" }).exited;
        return { preloaded: existsSync(marker), asked };
      } finally { model.stop(true); }
    };
    expect(await tryIn(program, "built"), "the program reads neither the project's bunfig.toml nor its .env").toEqual({ preloaded: false, asked: 0 });
    const control = await tryIn(plain, "plain");
    expect(control.preloaded && control.asked > 0, "built without the switches, it does read both").toBe(true);
  }, 120_000);
});
