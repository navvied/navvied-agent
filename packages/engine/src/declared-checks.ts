import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { type Flat, programName, shellView } from "./shell-scan.ts";

export const CHECK_FILES: readonly string[] = [
  "package.json", "Makefile", "makefile", "GNUmakefile", "justfile", "Justfile", ".justfile", "Taskfile.yml", "Taskfile.yaml", ".github/workflows/*.{yml,yaml}",
  "bunfig.toml", "tsconfig.json", "{jest,vitest,playwright}.config.{js,ts,mjs,cjs,mts,cts}", "eslint.config.{js,mjs,cjs,ts}", ".eslintrc", ".eslintrc.{json,js,cjs,yml,yaml}", "biome.json",
  "pytest.ini", "pyproject.toml", "setup.cfg", "tox.ini", "Cargo.toml", "go.mod",
];
export const DECLARED_SCRIPTS: readonly string[] = ["test", "lint", "build", "typecheck", "check"];
export const DECLARED_TARGETS: readonly string[] = ["test", "check", "lint", "build"];

const SCRIPT_CALLS = (script: string): string[] => [`npm run ${script}`, `pnpm run ${script}`, `yarn run ${script}`, `bun run ${script}`, `pnpm ${script}`, ...(script === "check" ? [] : [`yarn ${script}`]), ...(script === "test" ? ["npm test"] : [])];
const TARGET_FILES: readonly { runner: string; files: readonly string[] }[] = [{ runner: "make", files: ["Makefile", "makefile", "GNUmakefile"] }, { runner: "just", files: ["justfile", "Justfile", ".justfile"] }];
const TASK_FILES: readonly string[] = ["Taskfile.yml", "Taskfile.yaml"];
const RUN_LINE = /^\s*-?\s*run:\s*(?![|>])(.+?)\s*$/gm;
const WORKFLOWS = /^\.github\/workflows\//;
const ASSIGNS = /(^|[\s;&|(])[A-Za-z_][A-Za-z0-9_]*=/;
const NOT_PLAIN_PROGRAMS: ReadonlySet<string> = new Set(["exec", "hash", "env", "eval", "source", ".", "command", "builtin", "enable", "shopt", "sudo", "doas", "alias", "export", "declare", "typeset", "readonly", "local", "set", "unset", "trap", "ulimit", "umask", "exit", "return", "logout", "kill", "pushd", "popd"]);
const NOT_PLAIN_WORDS = /\b(BASH_ENV|ENV|PATH|LD_PRELOAD|LD_LIBRARY_PATH|MAKEFLAGS|MAKEFILES|GNUMAKEFLAGS|[A-Z_]*_OPTIONS)\b/;
const FILE_CHANGERS: ReadonlySet<string> = new Set(["cp", "mv", "ln", "chmod", "chown", "install", "rsync", "tee", "touch", "truncate"]);
const RUNNERS: readonly string[] = ["sh", "bash", "node", "npx", "bunx", "deno", "python", "python3"];
const NOT_LITERAL = /[$`*?]|(?:^|[\s=:])~/;
const DEFINES_A_NAME = /\(\s*\)|\bfunction\s/;
const LAST_STEP = /^(.*?\S)\s*(?:&&|;)\s*([^;&|]+)$/;

export interface CheckStart { readonly root: string; readonly commands: readonly string[]; readonly defining: readonly string[]; readonly print: string; readonly runs?: Readonly<Record<string, string>> }

export const squeezed = (t: string): string => t.replace(/\s+/g, " ").trim();
const OUTPUT_ONLY = /\s+2>&1\s*$/;
const DISCARDED = "/dev/null";
const MISSING = "\0missing";

export const checkCommand = (command: string): string => squeezed(command).replace(OUTPUT_ONLY, "");
const unquoted = (t: string): string => t.replace(/^(["'])(.*)\1$/, "$2");
const textOf = (file: string): string => { try { return readFileSync(file, "utf8"); } catch { return ""; } };
const slashed = (p: string): string => p.split("\\").join("/");
const insideOf = (root: string, path: string): string | undefined => { const rel = relative(root, path); return rel && !rel.startsWith("..") && !isAbsolute(rel) ? slashed(rel) : undefined; };

const namesIn = (dir: string): readonly string[] => { try { return readdirSync(dir); } catch { return []; } };
const namedSo = (root: string, file: string): boolean => namesIn(dirname(join(root, file))).includes(basename(file));
const checkFilesIn = (root: string): string[] => [...new Set(CHECK_FILES.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: root, dot: true, onlyFiles: true })].map(slashed)))].filter((f) => namedSo(root, f)).sort();

interface Declared { command: string; definition: string }

function fromScripts(root: string): Declared[] {
  try {
    const scripts = (JSON.parse(textOf(join(root, "package.json")) || "{}") as { scripts?: Record<string, unknown> }).scripts ?? {};
    return DECLARED_SCRIPTS.flatMap((s) => { const body = scripts[s]; return typeof body === "string" ? SCRIPT_CALLS(s).map((command) => ({ command, definition: body })) : []; });
  } catch { return []; }
}

function recipeOf(text: string, target: string): string | undefined {
  const lines = text.split(/\r?\n/), at = lines.findIndex((l) => new RegExp(`^${target}\\s*:(?!=)`).test(l));
  if (at < 0) return undefined;
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) { if (!/^\s+\S/.test(line)) break; body.push(line.trim()); }
  return body.join("\n");
}

const fromTargets = (root: string): Declared[] => TARGET_FILES.flatMap(({ runner, files }) => files.flatMap((f) => { const text = textOf(join(root, f)); return DECLARED_TARGETS.flatMap((t) => { const recipe = recipeOf(text, t); return recipe === undefined ? [] : [{ command: `${runner} ${t}`, definition: recipe }]; }); }));

const fromTasks = (root: string): Declared[] => TASK_FILES.flatMap((f) => { const text = textOf(join(root, f)); return DECLARED_TARGETS.filter((t) => new RegExp(`^\\s{2}${t}:\\s*$`, "m").test(text)).map((t) => ({ command: `task ${t}`, definition: text })); });

const TOOL_CHECKS: readonly { command: string; when: (root: string) => boolean }[] = [
  { command: "bun test", when: (root) => { try { return squeezed(String((JSON.parse(textOf(join(root, "package.json")) || "{}") as { scripts?: Record<string, unknown> }).scripts?.test ?? "")) === "bun test"; } catch { return false; } } },
  { command: "cargo test", when: (root) => existsSync(join(root, "Cargo.toml")) },
  { command: "go test ./...", when: (root) => existsSync(join(root, "go.mod")) },
  { command: "pytest", when: (root) => existsSync(join(root, "pyproject.toml")) && ["tests", "test"].some((d) => existsSync(join(root, d))) },
];

const fromTools = (root: string): Declared[] => TOOL_CHECKS.filter((t) => t.when(root)).map((t) => ({ command: t.command, definition: t.command }));

const fromWorkflows = (root: string, files: readonly string[]): Declared[] => files.filter((f) => WORKFLOWS.test(f)).flatMap((f) => [...textOf(join(root, f)).matchAll(RUN_LINE)].map((m) => { const line = unquoted(m[1]!); return { command: line, definition: line }; }));

function namedFiles(root: string, definitions: readonly string[]): string[] {
  return [...new Set(definitions.flatMap((d) => shellView(d).cmds.flatMap((c) => c.words.slice(1))).flatMap((w) => { const rel = insideOf(root, resolve(root, w)); try { return rel && statSync(join(root, rel)).isFile() ? [rel] : []; } catch { return []; } }))];
}

function printOf(root: string, files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const f of [...files].sort()) hash.update(`${f}\0${existsSync(join(root, f)) ? textOf(join(root, f)) : MISSING}\0`);
  return hash.digest("hex");
}

export function checkStart(projectRoot: string): CheckStart {
  const root = resolve(projectRoot), files = checkFilesIn(root);
  const declared = [...fromScripts(root), ...fromTargets(root), ...fromTasks(root), ...fromTools(root), ...fromWorkflows(root, files)].filter((d) => plainRun(d.command, root));
  const defining = [...new Set([...files, ...namedFiles(root, declared.map((d) => d.definition))])].sort();
  return { root, commands: [...new Set(declared.map((d) => squeezed(d.command)))], defining, print: printOf(root, defining), runs: Object.fromEntries(declared.map((d) => [squeezed(d.command), squeezed(d.definition)])) };
}

function plainRun(command: string, root: string): boolean {
  if (ASSIGNS.test(command) || NOT_PLAIN_WORDS.test(command)) return false;
  return shellView(command).cmds.every((c) => {
    const program = programName(c.words[0] ?? "");
    if (NOT_PLAIN_PROGRAMS.has(program)) return false;
    return program !== "cd" || (c.words[1] !== undefined && !NOT_LITERAL.test(c.words[1]) && (resolve(root, c.words[1]) === root || insideOf(root, resolve(root, c.words[1])) !== undefined));
  });
}

export function checkFilesUnchanged(start: CheckStart, madeHere: (file: string) => boolean = () => false): boolean {
  const now = [...new Set([...start.defining, ...checkFilesIn(start.root)])];
  return printOf(start.root, now) === start.print && !now.some((f) => madeHere(join(start.root, f)));
}

export interface CheckRun { check: string; before: string; alone: boolean }

const isCd = (c: Flat): boolean => programName(c.words[0] ?? "") === "cd";
const atTheRoot = (before: string, root: string): boolean => shellView(before).cmds.every((c) => !isCd(c) || (c.words.length === 2 && !NOT_LITERAL.test(c.words[1]!) && resolve(root, c.words[1]!) === root));
const onlyMoves = (before: string): boolean => shellView(before).cmds.every(isCd);

export function checkRun(command: string, start: CheckStart): CheckRun | undefined {
  const c = checkCommand(command);
  if (!plainRun(c, start.root) || DEFINES_A_NAME.test(c)) return undefined;
  if (start.commands.includes(c)) return { check: c, before: "", alone: true };
  const last = LAST_STEP.exec(c), check = last?.[2], before = last?.[1] ?? "";
  if (!check || !start.commands.includes(check)) return undefined;
  const words = shellView(check).cmds.map((x) => x.words.join(" ")), all = shellView(c).cmds;
  const ranLast = all.length === shellView(before).cmds.length + words.length && all.slice(-words.length).map((x) => x.words.join(" ")).join("\n") === words.join("\n");
  return ranLast && atTheRoot(before, start.root) && leavesTheCheckAlone(before, start) ? { check, before, alone: onlyMoves(before) } : undefined;
}

function leavesTheCheckAlone(before: string, start: CheckStart): boolean {
  if (NOT_LITERAL.test(before)) return false;
  const runners = new Set([...RUNNERS, ...start.commands.map((c) => programName(c.split(" ")[0]!))]);
  const namedLikeARunner = (w: string): boolean => runners.has(programName(w.includes("=") && w.startsWith("-") ? w.slice(w.indexOf("=") + 1) : w));
  const safeTarget = (w: string): boolean => { const rel = insideOf(start.root, resolve(start.root, w)); return rel !== undefined && !start.defining.includes(rel) && !namedLikeARunner(w); };
  return shellView(before).cmds.every((c) => {
    const operands = c.words.slice(1);
    if (operands.some(namedLikeARunner)) return false;
    if (c.redirects.some((r) => r.op.includes(">") && r.target !== DISCARDED && !safeTarget(r.target))) return false;
    return !FILE_CHANGERS.has(programName(c.words[0] ?? "")) || operands.filter((w) => !w.startsWith("-") && !/^[+=ugoa]*[+-=][rwxXst]+$|^[0-7]{3,4}$/.test(w)).every(safeTarget);
  });
}

export function declaredCheck(projectRoot: string, command: string, start: CheckStart, madeHere: (file: string) => boolean = () => false): string | undefined {
  const run = resolve(projectRoot) === start.root ? checkRun(command, start) : undefined;
  return run && checkFilesUnchanged(start, madeHere) ? run.check : undefined;
}

export const CHECK_DEFINITION_NAMES: readonly RegExp[] = [
  /^(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?|bunfig\.toml|deno\.jsonc?)$/,
  /^(Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|requirements[\w.-]*\.txt|setup\.(py|cfg)|Pipfile(\.lock)?|poetry\.lock|Gemfile(\.lock)?|composer\.(json|lock)|pom\.xml|(build|settings)\.gradle(\.kts)?)$/,
  /^(Makefile|makefile|GNUmakefile|[Jj]ustfile|Taskfile\.ya?ml|CMakeLists\.txt)$/,
  /^(tsconfig[\w.-]*\.json|(jest|vitest|vite|playwright|babel|eslint)\.config\.[\w.]+|karma\.conf\.[\w.]+|\.mocharc[\w.]*|\.babelrc[\w.]*|\.eslintrc[\w.]*|\.prettierrc[\w.]*|biome\.jsonc?|pytest\.ini|tox\.ini|noxfile\.py|conftest\.py|phpunit\.xml(\.dist)?|\.rspec)$/,
  /\.(test|spec)\.[\w.]+$|_test\.[\w.]+$|^test_[\w.-]+\.py$/,
];
export const TEST_FOLDERS: ReadonlySet<string> = new Set(["__tests__", "test", "tests", "spec"]);

export function definesCheck(path: string): boolean {
  const parts = path.replace(/\\/g, "/").split("/"), name = parts.at(-1)!;
  return CHECK_DEFINITION_NAMES.some((re) => re.test(name)) || parts.slice(0, -1).some((part) => TEST_FOLDERS.has(part));
}
