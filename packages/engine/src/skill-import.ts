import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { within, type Layer, type Refused } from "./instructions.ts";
import { readManifest, type Manifest, type SkillBook } from "./skill-book.ts";
import { SKILL_NAME } from "@navvied/protocol";
import { IMPORTED_FROM, parseFrontmatter } from "./skills.ts";

export interface SkillPlace { dir: string; builtIn?: string }
export interface SkillSource { id: string; name: string }
export interface SkillImport { added: string[]; already: number; refused: number; notRead: readonly Refused[] }

type Found = { name: string; files: Manifest } | "refused";
type Step = { kind: "add"; name: string; files: Manifest } | { kind: "already" } | { kind: "refused" };

const SKILL_FILE = "SKILL.md";
const DEEPEST = 4;
const NOT_SKILLS = new Set(["node_modules", "__pycache__", "venv", "site-packages"]);
const NAME_MOST = 64;
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const MARK_LINE = new RegExp(`^(?:name|${IMPORTED_FROM}):`);

const folders = (dir: string): string[] => {
  try { return readdirSync(dir).sort().filter((n) => !n.startsWith(".") && !NOT_SKILLS.has(n) && statSync(join(dir, n)).isDirectory()); } catch { return []; }
};

const skillFolders = (dir: string, depth = 0): string[] =>
  existsSync(join(dir, SKILL_FILE)) ? [dir] : depth >= DEEPEST ? [] : folders(dir).flatMap((n) => skillFolders(join(dir, n), depth + 1));

const builtInNames = (file: string | undefined): Set<string> => {
  if (!file) return new Set();
  try { return new Set(readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.split(":")[0]!.trim()).filter(Boolean)); } catch { return new Set(); }
};

const skillName = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MOST);

const writtenName = (dir: string, text: string): string => {
  const said = parseFrontmatter(text).meta.name;
  return typeof said === "string" && said.trim() ? said.trim() : basename(dir);
};

function marked(text: string, name: string, from?: string): string {
  const front = FRONT.exec(text);
  const kept = (front?.[1] ?? "").split(/\r?\n/).filter((l) => l && !MARK_LINE.test(l));
  return `---\n${[`name: ${name}`, ...kept, ...(from ? [`${IMPORTED_FROM}: ${from}`] : [])].join("\n")}\n---\n${front ? text.slice(front[0].length) : text}`;
}

const comparable = (files: Manifest, name: string): string => {
  const text = files[SKILL_FILE];
  return JSON.stringify(Object.entries(text === undefined ? files : { ...files, [SKILL_FILE]: marked(text, name) }).sort());
};

function found(place: SkillPlace, person: Layer, notRead: Refused[]): Found[] {
  const skip = builtInNames(place.builtIn), roots = [place.dir, ...person.roots];
  return skillFolders(place.dir).filter((dir) => !skip.has(basename(dir))).flatMap((dir): Found[] => {
    const outside: string[] = [];
    const readable = (file: string): boolean => {
      if (within(file, roots) !== undefined) return true;
      outside.push(file);
      return false;
    };
    const files = readManifest(dir, readable);
    const text = files[SKILL_FILE];
    notRead.push(...outside.map((file) => ({ file, why: person.why })));
    if (outside.length) return ["refused"];
    if (text === undefined) return [];
    const said = writtenName(dir, text);
    return skip.has(said) ? [] : [{ name: skillName(said), files }];
  });
}

function stepOf(book: SkillBook, skill: Found, from: SkillSource): Step {
  if (skill === "refused" || !SKILL_NAME.test(skill.name)) return { kind: "refused" };
  for (const name of [skill.name, `${skill.name}-${from.id}`].filter((n) => SKILL_NAME.test(n))) {
    const held = book.held(name);
    if (!Object.keys(held).length) return { kind: "add", name, files: { ...skill.files, [SKILL_FILE]: marked(skill.files[SKILL_FILE]!, name, from.name) } };
    if (comparable(held, name) === comparable(skill.files, name)) return { kind: "already" };
  }
  return { kind: "refused" };
}

const foundIn = (places: readonly SkillPlace[], person: Layer, notRead: Refused[] = []): Found[] => places.flatMap((place) => found(place, person, notRead));

export function skillsFresh(book: SkillBook, places: readonly SkillPlace[], person: Layer, from: SkillSource): number {
  return new Set(foundIn(places, person).map((skill) => stepOf(book, skill, from)).flatMap((s) => (s.kind === "add" ? [s.name] : []))).size;
}

export function importSkills(book: SkillBook, places: readonly SkillPlace[], person: Layer, from: SkillSource): SkillImport {
  const notRead: Refused[] = [];
  const result: SkillImport = { added: [], already: 0, refused: 0, notRead };
  for (const skill of foundIn(places, person, notRead)) {
    const step = stepOf(book, skill, from);
    if (step.kind === "already") result.already++;
    else if (step.kind === "refused" || book.adopt(step.name, step.files) !== undefined) result.refused++;
    else result.added.push(step.name);
  }
  return result;
}
