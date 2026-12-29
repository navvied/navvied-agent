import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { secretNames } from "./child-env.ts";
import { bridge, END, QUESTIONS, quoted, START } from "./person-shell-ask.ts";
import { usesProcessGroups } from "./platform.ts";
import { ChildEnv, spawn } from "./process-start.ts";
import { killFamily } from "./process-table.ts";
import { knowAliases } from "./shell-scan.ts";

const FROM_A_TERMINAL = ["SHLVL", "TERM_PROGRAM"];
const PATIENCE_MS = 5_000;
const MOST_BYTES = 8_000_000;
const NAMEABLE = /^[A-Za-z0-9][A-Za-z0-9_.:+@-]*$/;
const SYSTEM_FOLDERS = ["/bin", "/usr/bin", "/sbin", "/usr/sbin"].join(delimiter);
const WORDS_OF_THE_SHELL = new Set(("alias bg bind break builtin caller case cd command compgen complete compopt continue coproc declare dirs disown do done echo elif else enable esac eval exec exit export false fc fg fi for function getopts hash help history if in jobs kill let local logout mapfile popd printf pushd pwd read readarray readonly return select set shift shopt source suspend test then time times trap true type typeset ulimit umask unalias unset until wait while").split(" "));
const NOT_TAKEN = /^(?:NAVVIED_.*|_|SHLVL|PWD|OLDPWD)$/;

interface Said { kind: string; name: string; value: string }

export function pathWith(own: string, person: string): string {
  const folders = own.split(delimiter).filter(Boolean);
  return [...new Set([...folders, ...person.split(delimiter).filter((f) => f.startsWith("/"))])].join(delimiter);
}

function read(output: string): Said[] | undefined {
  const from = output.lastIndexOf(START), to = output.lastIndexOf(END);
  if (from < 0 || to < from) return undefined;
  const parts = output.slice(from + START.length, to).split("\0"), said: Said[] = [];
  for (let i = 0; i + 2 < parts.length; i += 3) said.push({ kind: parts[i]!, name: parts[i + 1]!, value: parts[i + 2]! });
  return said;
}

export function askShell(shell: string, env: ChildEnv = ChildEnv.scrubbed(), patienceMs: number = PATIENCE_MS): Promise<Said[] | undefined> {
  return new Promise((done) => {
    const child = spawn(shell, ["-i", "-l", "-c", QUESTIONS[basename(shell)]!], { env, detached: usesProcessGroups(), stdio: ["ignore", "pipe", "ignore"] });
    const pieces: Buffer[] = [];
    let size = 0;
    const finish = (): void => { clearTimeout(clock); done(read(Buffer.concat(pieces).toString("utf8"))); };
    const giveUp = (): void => { killFamily(child); finish(); };
    const clock = setTimeout(giveUp, patienceMs);
    child.stdout!.on("data", (d: Buffer) => {
      pieces.push(d);
      if ((size += d.length) > MOST_BYTES) giveUp();
      else if (Buffer.concat(pieces.slice(-2)).includes(END)) finish();
    });
    child.once("error", finish);
    child.once("exit", () => setTimeout(finish, 0));
  });
}

const isSystems = (name: string): boolean => WORDS_OF_THE_SHELL.has(name) || Bun.which(name, { PATH: SYSTEM_FOLDERS }) !== null;

export class PersonNames {
  readonly #names: ReadonlySet<string>;

  constructor(names: Iterable<string>, readonly file: string) { this.#names = new Set(names); }

  before(command: string): string {
    return this.#names.size && command.split(/[\s;&|(){}<>"'`$=\\]+/).some((word) => this.#names.has(word)) ? `shopt -s expand_aliases extglob; . ${quoted(this.file)}\n${command}` : command;
  }

  has(name: string): boolean { return this.#names.has(name); }
}

const mentioned = (said: readonly Said[], bodies: string, hidden: ReadonlySet<string>): string[] => {
  const words = new Set(bodies.split(/[^A-Za-z0-9_]+/));
  return said.filter((s) => s.kind === "variable" && s.value.trim() && words.has(s.name) && !hidden.has(s.name) && !/^declare -\S*[rx]/.test(s.value)).map((s) => s.value.trimEnd());
};

export function namesFrom(shell: string, said: readonly Said[], path: string, folder: () => string): PersonNames | undefined {
  const kind = basename(shell), functions = said.filter((s) => s.kind === "function" && s.value.trim() && !isSystems(s.name));
  const offered = functions.filter((f) => NAMEABLE.test(f.name)), taken = new Set(offered.map((f) => f.name));
  const aliases = said.filter((s) => s.kind === "alias" && NAMEABLE.test(s.name) && !taken.has(s.name) && !WORDS_OF_THE_SHELL.has(s.name) && Bun.which(s.name, { PATH: path }) === null);
  if (!offered.length && !aliases.length) return undefined;
  const bodies = functions.map((f) => f.value.trimEnd()).join("\n"), hidden = new Set(secretNames(Object.fromEntries(said.map((s) => [s.name, s.value]))));
  const own = [...said.filter((s) => s.kind === "setup").map((s) => s.value), ...mentioned(said, bodies, hidden), bodies].join("\n");
  const dir = folder(), file = join(dir, "names"), theirs = join(dir, `names.${kind}`);
  const lines = aliases.map((a) => `alias ${a.name}=${quoted(a.value)}`);
  if (kind === "zsh" || kind === "fish") {
    writeFileSync(theirs, `${own}\n`, { mode: 0o600 });
    if (offered.length) lines.push(bridge(kind, shell, theirs), ...offered.map((f) => `function ${f.name} { __nv_own ${quoted(f.name)} "$@"; }`));
  } else lines.unshift(own);
  writeFileSync(file, `${lines.join("\n")}\n`, { mode: 0o600 });
  knowAliases(new Map(aliases.map((a) => [a.name, a.value])));
  return new PersonNames([...taken, ...aliases.map((a) => a.name)], file);
}

function privateFolder(): string {
  const dir = mkdtempSync(join(tmpdir(), "navvied-names-"));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function takePersonShell(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, ask: typeof askShell = askShell, folder: () => string = privateFolder): Promise<PersonNames | undefined> {
  const shell = env.SHELL ?? "";
  if (platform === "win32" || !QUESTIONS[basename(shell)]) return undefined;
  const said = await ask(shell);
  if (!said) return undefined;
  const path = said.find((s) => s.kind === "path")?.value ?? "";
  if (!FROM_A_TERMINAL.some((name) => env[name])) {
    const exported = said.filter((s) => s.kind === "exported" && env[s.name] === undefined && !NOT_TAKEN.test(s.name)), hidden = new Set(secretNames(Object.fromEntries(exported.map((s) => [s.name, s.value]))));
    for (const s of exported) if (!hidden.has(s.name)) env[s.name] = s.value;
    env.PATH = pathWith(env.PATH ?? "", path);
  }
  return namesFrom(shell, said, pathWith(env.PATH ?? "", path), folder);
}

let taken: Promise<PersonNames | undefined> | undefined;

export const personShell = (): Promise<PersonNames | undefined> => (taken ??= takePersonShell());
