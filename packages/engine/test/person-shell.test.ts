import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askShell, pathWith, takePersonShell, type PersonNames } from "../src/person-shell.ts";
import { ChildEnv, spawnSync } from "../src/process-start.ts";
import { onlyLooks, riskOf } from "../src/risk.ts";
import { knowAliases } from "../src/shell-scan.ts";

const POSIX = process.platform !== "win32";
const dir = mkdtempSync(join(tmpdir(), "nv-person-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => knowAliases(new Map()));

const path = "/usr/bin:/bin";
type Kind = "bash" | "zsh" | "fish";
const RC: Record<Kind, string> = { bash: ".bash_profile", zsh: ".zshrc", fish: ".config/fish/config.fish" };
let homes = 0;

async function person(kind: Kind, rc: string): Promise<{ names: PersonNames | undefined; run: (command: string) => { out: string; code: number | null }; home: string; env: NodeJS.ProcessEnv }> {
  const home = join(dir, `home-${++homes}`), folder = join(home, "kept"), shell = Bun.which(kind)!;
  mkdirSync(join(home, ".config/fish"), { recursive: true });
  mkdirSync(folder);
  mkdirSync(join(home, "work/app"), { recursive: true });
  writeFileSync(join(home, RC[kind]), rc);
  const env: NodeJS.ProcessEnv = { SHELL: shell, PATH: path, HOME: home };
  const handed = ChildEnv.forNavvied({ ...env, TERM: "dumb" });
  const names = await takePersonShell(env, "linux", (s) => askShell(s, handed, 20_000), () => folder);
  const run = (command: string): { out: string; code: number | null } => {
    const r = spawnSync("bash", ["-c", names?.before(command) ?? command], { env: handed, cwd: home, encoding: "utf8" });
    return { out: `${r.stdout}${r.stderr}`.trimEnd(), code: r.status };
  };
  return { names, run, home, env };
}

describe.if(POSIX)("the names of the person's own shell", () => {
  const BODY = 'PROJECTS=$HOME/work\nMY_API_TOKEN=do-not-keep\nalias hello="echo hi there"\nalias ls="echo not ls"\n_help() { echo "helped $1"; }\ngo_to() { cd "$PROJECTS/$1" && export AT="$1"; _help "$1"; return 3; }\nrm() { echo not rm; }\nuses_secret() { echo "[$MY_API_TOKEN]"; }\n';

  for (const kind of ["bash", "zsh"] as const) test.if(Bun.which(kind) !== null)(`${kind}: aliases and functions work, and hand back folder, variables and exit code`, async () => {
    const { run, names, home } = await person(kind, BODY);
    expect(run("hello you").out).toBe("hi there you");
    expect(run('go_to app; echo "$? $AT $PWD"').out).toBe(`helped app\n3 app ${home}/work/app`);
    expect(run("echo one two | go_to app").code).toBe(3);
    expect(names!.has("_help")).toBe(false);
  }, 30_000);

  for (const kind of ["bash", "zsh"] as const) test.if(Bun.which(kind) !== null)(`${kind}: what the system provides stays the system's, and a secret is not written down`, async () => {
    const { names, run, home } = await person(kind, BODY);
    expect([names!.has("rm"), names!.has("ls")]).toEqual([false, false]);
    writeFileSync(join(home, "x"), "");
    expect(run("hello; ls x; rm x; ls x").out).not.toMatch(/not (ls|rm)/);
    expect(existsSync(join(home, "x"))).toBe(false);
    expect(run("uses_secret").out).toBe("[]");
    expect(readFileSync(names!.file, "utf8")).not.toContain("do-not-keep");
    expect(statSync(names!.file).mode & 0o777).toBe(0o600);
  }, 30_000);

  test.if(Bun.which("fish") !== null)("fish: a function runs in fish and hands back what it changed", async () => {
    const { run, names, home } = await person("fish", 'alias hello "echo hi there"\nfunction go_to\n cd $HOME/work/$argv[1]\n set -gx AT $argv[1]\n return 3\nend\nfunction rm\n echo not rm\nend\n');
    expect(run("hello you").out).toBe("hi there you");
    expect(run('go_to app; echo "$? $AT $PWD"').out).toBe(`3 app ${home}/work/app`);
    expect(names!.has("rm")).toBe(false);
  }, 30_000);

  test("a command that uses none of the names is left as it is", async () => {
    const { names } = await person("bash", BODY);
    expect(names!.before("git status && npm test")).toBe("git status && npm test");
  }, 30_000);

  test("a shell with no names of its own leaves nothing behind", async () => {
    let made = 0;
    expect(await takePersonShell({ SHELL: "/bin/bash", PATH: path }, "linux", async () => [{ kind: "path", name: "PATH", value: path }], () => { made++; return dir; })).toBeUndefined();
    expect(made).toBe(0);
  });
});

describe("what an alias stands for is what is judged", () => {
  test("a risky one is asked about, a looking one is not", () => {
    knowAliases(new Map([["clean", "rm -rf ~"], ["gs", "git status"], ["again", "again -x"], ["both", "cd /tmp && clean"]]));
    expect(riskOf("Bash", { command: "clean" }, "/w")?.key).toBe(riskOf("Bash", { command: "rm -rf ~" }, "/w")!.key);
    expect(riskOf("Bash", { command: "echo a; both" }, "/w")).toBeDefined();
    expect(onlyLooks("gs --short")).toBe(true);
    expect(riskOf("Bash", { command: "again" }, "/w")).toBeUndefined();
  });
});

describe("the person's own programs are found", () => {
  const said = async () => [{ kind: "path", name: "PATH", value: "/opt/tools/bin:/usr/bin:relative" }, { kind: "exported", name: "TOOLS_HOME", value: "/opt/tools" }, { kind: "exported", name: "A_SECRET_TOKEN", value: "x" }, { kind: "exported", name: "SHLVL", value: "1" }];

  test("their folders always, their other values only when navvied was not started from a terminal, and the present folders stay first", async () => {
    const app: NodeJS.ProcessEnv = { SHELL: "/bin/zsh", PATH: path }, terminal: NodeJS.ProcessEnv = { ...app, SHLVL: "1" }, odd: NodeJS.ProcessEnv = { ...app, SHELL: "/usr/sbin/nologin" };
    for (const env of [app, terminal, odd]) await takePersonShell(env, "darwin", said);
    if (POSIX) expect(terminal).toEqual({ SHELL: "/bin/zsh", PATH: `${path}:/opt/tools/bin`, SHLVL: "1" });
    expect(odd.PATH).toBe(path);
    if (POSIX) expect(app).toEqual({ SHELL: "/bin/zsh", PATH: `${path}:/opt/tools/bin`, TOOLS_HOME: "/opt/tools" });
    expect(pathWith("/a", "/a")).toBe("/a");
  });

  test.if(POSIX)("a shell that prints a greeting is understood, one that hangs is given up", async () => {
    const shell = (body: string): string => { const folder = mkdtempSync(join(dir, "s-")), file = join(folder, "bash"); writeFileSync(file, `#!/bin/bash\n${body}\n`, { mode: 0o755 }); return file; };
    expect((await askShell(shell('echo welcome; PATH=/mine/bin:$PATH; shift 3; eval "$1"')))![0]!.value).toStartWith("/mine/bin:");
    expect(await askShell(shell("sleep 300"), undefined, 200)).toBeUndefined();
    expect(await askShell(join(dir, "none/bash"))).toBeUndefined();
  });
});
