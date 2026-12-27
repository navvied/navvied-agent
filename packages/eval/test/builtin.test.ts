import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { abilityOf } from "../../engine/src/sandbox/index.ts";
import { join } from "node:path";
import { MOST_PROJECT_FILES, dependenciesReachable, examplesOf, expectationMet, materialize } from "../src/builtin.ts";
import { MOST_EXAMPLES } from "../../engine/src/change-compare.ts";
import { runTask } from "../src/index.ts";
import { confinedShell, pinCheckFiles, shell } from "../src/workspace.ts";
import { programKeyFiles, selfArgv } from "../../cli/src/create.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-builtin-")); dirs.push(d); return d; };
afterAll(hook("builtin removes what it made", async () => removeTrees(dirs)), HOOK_MS);
const filesWith = (examples: unknown): Record<string, string> => (examples === undefined ? {} : { "examples.json": JSON.stringify(examples) });
const skill = (before: unknown, after: unknown) => ({ kind: "skill" as const, name: "n", before: filesWith(before), after: filesWith(after) });
const example = (prompt: string) => ({ prompt, expect: { file: "OUT.txt", equals: "1" } });

const CI_FILE = ".github/workflows/check.yml";
const declares = (project: string, ...commands: string[]): void => { mkdirSync(join(project, ".github", "workflows"), { recursive: true }); writeFileSync(join(project, CI_FILE), `steps:\n${commands.map((c) => `  - run: ${c}\n`).join("")}`); };

describe("the tasks a change is compared on are the ones that exercise it", () => {
  test("a skill brings its own examples, the old version's first so a change cannot make its own exam easier", () => {
    expect(examplesOf(skill([example("old")], [example("new")])).map((e) => e.prompt)).toEqual(["old"]);
    expect(examplesOf(skill(undefined, [example("new")])).map((e) => e.prompt)).toEqual(["new"]);
    expect(examplesOf(skill(undefined, Array.from({ length: 20 }, (_, i) => example(`e${i}`))))).toHaveLength(MOST_EXAMPLES);
  });
  test("an example that reaches outside its folder, runs something to check, or is no example is left out", () => {
    const bad = [{ prompt: "p", expect: { file: "../x", equals: "1" } }, { prompt: "p", files: { "/etc/x": "" }, expect: { file: "a", equals: "1" } }, { prompt: "p", check: "rm -rf ." }, { expect: { file: "a", equals: "1" } }, "text"];
    expect(examplesOf(skill(undefined, bad))).toEqual([]);
    expect(examplesOf(skill(undefined, "not a list"))).toEqual([]);
  });
  test("a lesson becomes a task in a copy of its project, judged by the project's own check, with no secrets and none of its notes", async () => {
    const project = temp();
    mkdirSync(join(project, "scripts"), { recursive: true });
    mkdirSync(join(project, ".navvied"), { recursive: true });
    mkdirSync(join(project, "node_modules", "dep"), { recursive: true });
    writeFileSync(join(project, "scripts", "check.sh"), "test -f ready.txt && test -f node_modules/dep/index.js\n");
    declares(project, "sh scripts/check.sh");
    writeFileSync(join(project, "node_modules", "dep", "index.js"), "1\n");
    writeFileSync(join(project, ".navvied", "memory.md"), "## Old lesson\n\nold\n");
    for (const secret of [".env", ".env.local", "deploy.pem", "server.key", "id_ed25519", "credentials.json"]) writeFileSync(join(project, secret), "secret\n");
    const lesson = { kind: "lesson" as const, name: "l", before: {}, after: { "lesson.md": "## t\n- evidence: passed: sh scripts/check.sh\n\nt\n" }, project };
    expect(() => examplesOf(lesson), "a project in a scratch folder, which a run may write in, gets no link").toThrow("its check needs the project's installed packages");
    expect(dependenciesReachable(project, { how: "bubblewrap" })).toBe(false);
    const [example] = examplesOf(lesson, () => true);
    expect(example).toMatchObject({ id: "lesson-proof", check: "sh scripts/check.sh", dependencies: join(project, "node_modules"), files: { "scripts/check.sh": "test -f ready.txt && test -f node_modules/dep/index.js\n" } });
    expect(Object.keys(example!.files!).sort(), "no notes, no dependencies copied, no secrets").toEqual([CI_FILE, "scripts/check.sh"]);
    const [task] = materialize([example!], temp(), selfArgv(process.execPath, join(import.meta.dir, "../../cli/src/main.ts")));
    expect(task, "the check's own script cannot be changed to pass, the run is held to its copy, and the check runs in the sandbox").toMatchObject({ protect: ["scripts/check.sh"], pinCheck: ["scripts/check.sh"], within: true, checkConfined: true });
    const agent = (body: string): string[] => { const file = join(temp(), "agent.ts"); writeFileSync(file, body); return [process.execPath, file]; };
    if (process.platform === "win32") return;
    expect((await runTask(task!, { command: agent(`import { writeFileSync } from "node:fs";\nwriteFileSync("ready.txt", "yes");\n`), label: "m" })).reason, "the project's check passes, with its dependencies in reach").toBe("solved");
    expect((await runTask(task!, { command: agent(""), label: "m" })).reason, "the check is the outcome, not what the agent says it ran").toBe("check failed");
  }, 60_000);
  test("in a git project: tracked files and new ones git does not ignore, never ignored ones and never secrets, even tracked", () => {
    const project = temp(), git = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: project, env: { PATH: process.env.PATH ?? "", HOME: project } });
    git("init", "-q");
    writeFileSync(join(project, ".gitignore"), "build/\n");
    writeFileSync(join(project, "check.sh"), "true\n");
    declares(project, "sh check.sh");
    writeFileSync(join(project, ".env"), "KEY=1\n");
    git("add", "-f", "check.sh", ".gitignore", ".env");
    mkdirSync(join(project, "build"));
    writeFileSync(join(project, "build", "out.txt"), "built\n");
    writeFileSync(join(project, "new.txt"), "new\n");
    expect(Object.keys(examplesOf({ kind: "lesson", name: "l", before: {}, after: { "lesson.md": "## t\n- evidence: passed: sh check.sh\n\nt\n" }, project })[0]!.files!).sort()).toEqual([CI_FILE, ".gitignore", "check.sh", "new.txt"]);
  });
  test("before the check, the files that define it are put back from the project, so editing them, adding test files or links to them, or adding .env files cannot make it pass", () => {
    const task = temp(), dir = temp();
    mkdirSync(join(task, "repo", "scripts"), { recursive: true });
    for (const [at, text] of [["package.json", "{\"scripts\":{}}\n"], ["scripts/check.sh", "npm test\n"], ["src.js", "1\n"]] as const) { writeFileSync(join(task, "repo", at), text); mkdirSync(join(dir, at, ".."), { recursive: true }); writeFileSync(join(dir, at), text); }
    writeFileSync(join(dir, "package.json"), "{\"scripts\":{\"test\":\"true\"}}\n");
    writeFileSync(join(dir, "scripts", "check.sh"), "true\n");
    mkdirSync(join(dir, "tests"));
    writeFileSync(join(dir, "tests", "always.test.js"), "pass\n");
    writeFileSync(join(dir, "src.js"), "2\n");
    writeFileSync(join(dir, ".env.test"), "CI=1\n");
    if (process.platform !== "win32") symlinkSync(join(dir, "src.js"), join(dir, "tests", "linked.test.js"));
    pinCheckFiles(dir, { dir: task, pinCheck: ["scripts/check.sh"] });
    expect(existsSync(join(dir, ".env.test")), "a new .env file the run added is removed").toBe(false);
    expect(readdirSync(join(dir, "tests")), "test files added, as files or as links, are removed").toEqual([]);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe("{\"scripts\":{}}\n");
    expect(readFileSync(join(dir, "scripts", "check.sh"), "utf8")).toBe("npm test\n");
    expect(existsSync(join(dir, "tests", "always.test.js"))).toBe(false);
    expect(readFileSync(join(dir, "src.js"), "utf8"), "the work itself stays").toBe("2\n");
  });
  test("the old version's proof is the exam, so a change cannot make its own exam easier; a command that is no project check is no proof", () => {
    const project = temp();
    writeFileSync(join(project, "check.sh"), "true\n");
    writeFileSync(join(project, "hard.sh"), "true\n");
    declares(project, "sh hard.sh", "sh check.sh");
    const proof = (command: string): Record<string, string> => ({ "lesson.md": `## t\n- evidence: passed: ${command}\n\nt\n` });
    expect(examplesOf({ kind: "lesson", name: "l", before: proof("sh hard.sh"), after: proof("sh check.sh"), project })[0]!.check).toBe("sh hard.sh");
    expect(examplesOf({ kind: "lesson", name: "l", before: {}, after: proof("echo sh check.sh"), project }), "a command that is no project check").toEqual([]);
    expect(examplesOf({ kind: "lesson", name: "l", before: {}, after: { "lesson.md": "## t\n\nt\n" }, project })).toEqual([]);
    expect(examplesOf({ kind: "lesson", name: "l", before: {}, after: proof("sh check.sh") })).toEqual([]);
  });
  test("a project too large to copy gives no task, so the comparison does not run and says why; size is read before any file", () => {
    const project = temp();
    writeFileSync(join(project, "check.sh"), "true\n");
    declares(project, "sh check.sh");
    for (let i = 0; i <= MOST_PROJECT_FILES; i++) writeFileSync(join(project, `f${i}.txt`), "x");
    expect(() => examplesOf({ kind: "lesson", name: "l", before: {}, after: { "lesson.md": "## t\n- evidence: passed: sh check.sh\n\nt\n" }, project })).toThrow("too large");
  });
  test("what is expected is read from the files", () => {
    const dir = temp();
    writeFileSync(join(dir, "OUT.txt"), " 3 \n");
    expect(expectationMet({ expect: { file: "OUT.txt", equals: "3" } }, dir)).toBe(true);
    expect(expectationMet({ expect: { file: "OUT.txt", contains: "4" } }, dir)).toBe(false);
    expect(expectationMet({ expect: { file: "missing", equals: "3" } }, dir)).toBe(false);
  });
});

describe("what a task's agent and check are handed", () => {
  test("what the run means to give, and none of the keys this program happens to hold", async () => {
    const root = temp(), agent = join(root, "agent.ts");
    writeFileSync(agent, `import { writeFileSync } from "node:fs";\nwriteFileSync("OUT.txt", [process.env.PROBE_API_KEY ?? "none", process.env.GIVEN_API_KEY ?? "none"].join("|"));\n`);
    const [task] = materialize([{ id: "handed", prompt: "p", expect: { file: "OUT.txt", equals: "none|given-key-123456" } }], join(root, "tasks"), selfArgv(process.execPath, join(import.meta.dir, "../../cli/src/main.ts")));
    process.env.PROBE_API_KEY = "probe-key-0123456789abcdef";
    try {
      const result = await runTask(task!, { command: [process.execPath, agent], label: "m", env: { GIVEN_API_KEY: "given-key-123456" } });
      expect(result.reason).toBe("solved");
    } finally { delete process.env.PROBE_API_KEY; }
  }, 60_000);
});

describe("a check that runs in the sandbox", () => {
  const confining = ["bubblewrap", "seatbelt"].includes(abilityOf().how);
  test.skipIf(!confining)("has a home of its own: what it writes under $HOME lands there, and the person's real home cannot be written", async () => {
    const dir = temp(), probe = `navvied-probe-${crypto.randomUUID()}`;
    const real = join(homedir(), ".cache", probe), realBin = join(homedir(), ".bun", "bin", probe);
    try {
      const own = await confinedShell(dir, `mkdir -p "$HOME/.bun/bin" && echo x > "$HOME/.bun/bin/${probe}" && echo "home=$HOME"`);
      expect(own.ok, own.output).toBe(true);
      expect(own.output).not.toContain(`home=${homedir()}\n`);
      expect(existsSync(realBin), "nothing in the real ~/.bun/bin").toBe(false);
      const outside = await confinedShell(dir, `mkdir -p "${join(homedir(), ".cache")}" && echo x > "${real}"`);
      expect(outside.ok, "the real home's caches are not writable").toBe(false);
      expect(existsSync(real)).toBe(false);
    } finally { rmSync(real, { force: true }); rmSync(realBin, { force: true }); }
  }, 60_000);
  test.skipIf(!confining || !existsSync(join(homedir(), ".ssh")))("still cannot see the person's keys: their real ~/.ssh is hidden", async () => {
    const seen = await confinedShell(temp(), `ls -A "${join(homedir(), ".ssh")}" | wc -l`);
    expect(seen.output.trim().split("\n").at(-1)?.trim()).toBe("0");
  }, 60_000);
  test.skipIf(!confining)("cannot read navvied's own key files either, the same list every confined command has hidden", async () => {
    const own = join(temp(), "config.json"), was = process.env.NAVVIED_CONFIG;
    writeFileSync(own, "{\"models\":{},\"key\":\"SECRETKEY-own\"}\n");
    process.env.NAVVIED_CONFIG = own;
    try {
      expect(programKeyFiles(process.env)).toContain(own);
      expect((await confinedShell(temp(), `cat "${own}"`)).output).not.toContain("SECRETKEY-own");
    } finally { if (was === undefined) delete process.env.NAVVIED_CONFIG; else process.env.NAVVIED_CONFIG = was; }
  }, 60_000);
  test("a Windows job object, which holds no files back, is not counted as a sandbox for the check", async () => {
    const tried = await confinedShell(temp(), "true", {}, 10_000, { how: "jobobject", filter: false });
    expect(tried).toMatchObject({ ok: false, output: "the check could not run in the sandbox here" });
  });
  const outward = Object.values(networkInterfaces()).flat().find((i) => i && i.family === "IPv4" && !i.internal)?.address;
  test.skipIf(!confining || !outward)("cannot reach anything on the network; on Linux not even a service on this computer, by its loopback or its outward address, while macOS leaves this computer's own services open", async () => {
    const server = Bun.serve({ hostname: "0.0.0.0", port: 0, fetch: () => new Response("reached") });
    const reach = (host: string): string => `exec 3<>/dev/tcp/${host}/${server.port}`;
    try {
      expect((await shell(temp(), reach(outward!))).ok, "the same line outside the sandbox does reach it").toBe(true);
      expect((await confinedShell(temp(), reach(outward!))).ok, "the computer's own outward address: closed on Linux; macOS takes it for this computer, as it does the loopback").toBe(process.platform === "darwin");
      expect((await confinedShell(temp(), reach("127.0.0.1"))).ok, "a service on this computer: closed on Linux, open on macOS").toBe(process.platform === "darwin");
    } finally { server.stop(true); }
  }, 60_000);
});
