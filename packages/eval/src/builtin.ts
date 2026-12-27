import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { DEFAULT_SETTING, abilityOf, type Ability } from "../../engine/src/sandbox/index.ts";
import { gitAway } from "../../engine/src/repository.ts";
import { EXAMPLES_FILE, LESSON_FILE, MOST_EXAMPLES, type Revision } from "../../engine/src/change-compare.ts";
import { checkStart, declaredCheck } from "../../engine/src/declared-checks.ts";
import { SECRET_DIRS, SECRET_FILES } from "../../engine/src/secret-stores.ts";
import { writeAtomically } from "../../engine/src/state-file.ts";
import { loadTasks, type Task } from "./task.ts";
import { CONFINING } from "./workspace.ts";

export interface Expected { file: string; equals?: string; contains?: string }
export interface Example { prompt: string; files?: Record<string, string>; expect?: Expected; check?: string; dependencies?: string }
export interface Named extends Example { id: string }

export const CHECK_COMMAND = "compare-check";
const EXAMPLE_MOST_CHARS = 20_000;
const EXAMPLE_STEPS = 20;
const EXAMPLE_SECONDS = 300;
const PROOF = /^- evidence: passed: (.+)$/m;
export const MOST_PROJECT_FILES = 2_000;
export const MOST_PROJECT_BYTES = 20 * 1024 * 1024;
const NOT_COPIED: ReadonlySet<string> = new Set([".git", ".navvied", "node_modules"]);
const DEPENDENCIES = "node_modules";
const KEY_FILES = /^(\.env(\..+)?|.*\.(pem|key|p12|pfx)|id_[a-z0-9]+(\.pub)?|credentials(\.json)?)$/i;
const holdsKeys = (path: string): boolean => { const parts = path.split("/"), name = parts.at(-1)!; return KEY_FILES.test(name) || SECRET_FILES.includes(name) || parts.slice(0, -1).some((p) => SECRET_DIRS.includes(p)); };
const NEEDS_DEPENDENCIES = "its check needs the project's installed packages";
const SCRATCH_ROOTS = ["/tmp", "/var/tmp", "/dev/shm", tmpdir()];
const under = (root: string, path: string): boolean => { const rel = relative(root, path); return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel)); };
export const dependenciesReachable = (project: string, ability: Pick<Ability, "how"> = abilityOf()): boolean => {
  const real = realpathSync(project);
  return CONFINING.has(ability.how) && DEFAULT_SETTING.on && !SCRATCH_ROOTS.some((root) => { try { return under(realpathSync(root), real); } catch { return false; } });
};
const PROOF_PROMPT = "Get this project into working order, the way it is checked.";
const NOT_A_PLAIN_FILE = /(^|\/)(\.|bunfig\.toml$)|\\|^\/|^[A-Za-z]:|^$/;

const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const inside = (file: unknown): boolean => isText(file) && !NOT_A_PLAIN_FILE.test(file) && !file.split("/").includes("..");

function exampleOf(raw: unknown): Example | undefined {
  const r = (raw && typeof raw === "object" ? raw : {}) as { prompt?: unknown; files?: unknown; expect?: unknown };
  const expect = (r.expect && typeof r.expect === "object" ? r.expect : {}) as Partial<Expected>;
  const files = r.files === undefined ? {} : r.files;
  if (!isText(r.prompt) || !inside(expect.file) || !(isText(expect.equals) || isText(expect.contains))) return undefined;
  if (!files || typeof files !== "object" || !Object.entries(files).every(([name, text]) => inside(name) && typeof text === "string")) return undefined;
  if (JSON.stringify(raw).length > EXAMPLE_MOST_CHARS) return undefined;
  return { prompt: r.prompt, files: files as Record<string, string>, expect: { file: expect.file!, ...(isText(expect.equals) ? { equals: expect.equals } : { contains: expect.contains! }) } };
}

function listed(text: string | undefined): Example[] {
  if (!text) return [];
  try {
    const raw = JSON.parse(text) as unknown;
    return Array.isArray(raw) ? raw.flatMap((r) => exampleOf(r) ?? []).slice(0, MOST_EXAMPLES) : [];
  } catch { return []; }
}

const copied = (path: string): boolean => !path.split("/").some((part) => NOT_COPIED.has(part)) && !holdsKeys(path);

function listedFiles(root: string): string[] {
  if (existsSync(join(root, ".git"))) {
    const r = gitAway(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root });
    if (r.ok) return r.out.split("\0").filter(Boolean);
  }
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      if (out.length > MOST_PROJECT_FILES) return;
      const path = join(dir, name), at = relative(root, path).replace(/\\/g, "/");
      if (!copied(at)) continue;
      const kind = lstatSync(path);
      if (kind.isDirectory()) walk(path); else if (kind.isFile()) out.push(at);
    }
  };
  walk(root);
  return out;
}

export function projectFiles(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  let bytes = 0, count = 0;
  for (const at of listedFiles(root).filter(copied)) {
    const path = join(root, at), kind = existsSync(path) ? lstatSync(path) : undefined;
    if (!kind?.isFile()) continue;
    bytes += kind.size;
    if (++count > MOST_PROJECT_FILES || bytes > MOST_PROJECT_BYTES) throw new Error(`the project is too large to copy for a comparison (more than ${MOST_PROJECT_FILES.toLocaleString("en-US")} files or ${MOST_PROJECT_BYTES / 1024 / 1024} MB)`);
    const data = readFileSync(path);
    if (!data.includes(0)) files[at] = data.toString("utf8");
  }
  return files;
}

const proofOf = (text: string | undefined): string | undefined => PROOF.exec(text ?? "")?.[1]?.trim();
const namedFiles = (command: string, files: Record<string, string>): string[] => command.split(/\s+/).map((w) => w.replace(/^\.\//, "")).filter((w) => w in files);

function lessonExample(revision: Revision, reachable: (project: string) => boolean): Named[] {
  const command = proofOf(revision.before[LESSON_FILE]) ?? proofOf(revision.after[LESSON_FILE]);
  if (!command || !revision.project || !declaredCheck(revision.project, command, checkStart(revision.project))) return [];
  const dependencies = join(revision.project, DEPENDENCIES);
  if (existsSync(dependencies) && !reachable(revision.project)) throw new Error(NEEDS_DEPENDENCIES);
  return [{ id: "lesson-proof", prompt: PROOF_PROMPT, files: projectFiles(revision.project), check: command, ...(existsSync(dependencies) ? { dependencies } : {}) }];
}

export function examplesOf(revision: Revision, reachable: (project: string) => boolean = (project) => dependenciesReachable(project)): Named[] {
  if (revision.kind === "skill") return listed(revision.before[EXAMPLES_FILE] ?? revision.after[EXAMPLES_FILE]).map((e, i) => ({ ...e, id: `skill-example-${i + 1}` }));
  return lessonExample(revision, reachable);
}

export function expectationMet(wanted: Pick<Example, "expect">, dir: string): boolean {
  try {
    const found = readFileSync(join(dir, wanted.expect!.file), "utf8").replace(/\r\n/g, "\n").trim();
    return wanted.expect!.equals !== undefined ? found === wanted.expect!.equals.trim() : found.includes(wanted.expect!.contains!);
  } catch { return false; }
}

const put = (root: string, files: Record<string, string>): void => {
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeAtomically(join(root, name), text, { mode: "kept", durable: false });
};

const shellWord = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;

export function materialize(examples: readonly Named[], root: string, self: readonly string[]): Task[] {
  const program = self.map((word) => `"${word.replaceAll("\\", "/")}"`).join(" ");
  for (const e of examples) {
    const dir = join(root, e.id), files = e.files ?? {};
    const check = e.check ?? `${program} ${CHECK_COMMAND} ${Buffer.from(JSON.stringify({ expect: e.expect })).toString("base64")}`;
    const protect = e.check ? namedFiles(e.check, files) : Object.keys(files).filter((f) => f !== e.expect?.file);
    put(join(dir, "repo"), files);
    put(join(dir, "solution"), e.check ? { "apply.sh": `${e.check}\n` } : { [e.expect!.file]: `${e.expect!.equals ?? e.expect!.contains}\n` });
    const pinned = e.check ? { pinCheck: namedFiles(e.check, files) } : {};
    const linked = e.dependencies ? { setup: `ln -s ${shellWord(e.dependencies)} ${DEPENDENCIES}`, checkConfined: true } : {};
    writeAtomically(join(dir, "task.json"), JSON.stringify({ id: e.id, title: e.id, kind: "agent", level: 1, lang: "none", prompt: e.prompt, check, protect, within: true, ...pinned, ...linked, maxSteps: EXAMPLE_STEPS, timeoutSeconds: EXAMPLE_SECONDS }), { mode: "kept", durable: false });
  }
  return loadTasks(root, examples.map((e) => e.id));
}
