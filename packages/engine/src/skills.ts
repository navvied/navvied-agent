import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { SKILL_NAME } from "@navvied/protocol";
import { scanText } from "./text-scan.ts";
import { parseYaml, type YamlValue } from "./yaml-lite.ts";

export interface SkillInfo {
  name: string;
  description: string;
  dir: string;
  source: "user" | "project";
  modelInvocable: boolean;
  userInvocable: boolean;
  trusted: boolean;
  hash: string;
  findings: string[];
  importedFrom?: string;
}

export const IMPORTED_FROM = "imported-from";
const DESCRIPTION = 300;

export const skillHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

export function parseFrontmatter(text: string): { meta: Record<string, YamlValue>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  return match ? { meta: parseYaml(match[1]!), body: match[2]! } : { meta: {}, body: text };
}

const asText = (v: YamlValue | undefined): string => (Array.isArray(v) ? v.join(", ") : typeof v === "string" ? v : "");

function fromDir(root: string, source: SkillInfo["source"], trusted: (s: SkillInfo) => boolean): SkillInfo[] {
  if (!existsSync(root)) return [];
  const found: SkillInfo[] = [];
  let names: string[];
  try { names = readdirSync(root); } catch { return []; }
  for (const folder of names.sort()) {
    const dir = join(root, folder), file = join(dir, "SKILL.md");
    try {
      if (!statSync(dir).isDirectory() || !statSync(file).isFile()) continue;
      const text = readFileSync(file, "utf8");
      const { meta, body } = parseFrontmatter(text);
      const name = asText(meta.name) || folder;
      if (!SKILL_NAME.test(name)) continue;
      const first = body.split(/\r?\n/).find((l) => l.trim())?.replace(/^#+\s*/, "") ?? "";
      const description = [asText(meta.description) || first, asText(meta.when_to_use)].filter(Boolean).join(" ").replace(/\s+/g, " ").slice(0, DESCRIPTION);
      const info: SkillInfo = { name, description, dir, source, modelInvocable: meta["disable-model-invocation"] !== true, userInvocable: meta["user-invocable"] !== false, trusted: true, hash: skillHash(text), findings: source === "project" ? scanText(text) : [], ...(asText(meta[IMPORTED_FROM]) ? { importedFrom: asText(meta[IMPORTED_FROM]) } : {}) };
      found.push({ ...info, trusted: source === "user" || trusted(info) });
    } catch { continue; }
  }
  return found;
}

export function loadSkills(dirs: { user?: string; project?: string[]; plugins?: string[]; trusted?: (s: SkillInfo) => boolean }): SkillInfo[] {
  const byName = new Map<string, SkillInfo>();
  const trusted = dirs.trusted ?? (() => false);
  for (const root of dirs.plugins ?? []) for (const s of fromDir(root, "user", trusted)) byName.set(s.name, s);
  if (dirs.user) for (const s of fromDir(dirs.user, "user", trusted)) byName.set(s.name, s);
  for (const root of dirs.project ?? []) for (const s of fromDir(root, "project", trusted)) byName.set(s.name, s);
  return [...byName.values()];
}
export function readSkill(skill: SkillInfo): string {
  const body = parseFrontmatter(readFileSync(join(skill.dir, "SKILL.md"), "utf8")).body.trim();
  const others = readdirSync(skill.dir).filter((f) => f !== "SKILL.md");
  return `# Skill: ${skill.name}\n\n${body}${others.length ? `\n\nFiles next to this skill, in ${skill.dir}: ${others.join(", ")}` : ""}`;
}
export const modelSkills = (skills: readonly SkillInfo[]): SkillInfo[] => skills.filter((s) => s.modelInvocable && s.trusted);
export function skillsPrompt(skills: readonly SkillInfo[], small: boolean): string | undefined {
  if (!skills.length) return undefined;
  const budget = small ? 700 : 3_000, cut = small ? 90 : 160;
  const lines: string[] = [];
  let used = 0;
  for (const s of skills) {
    const line = `- ${s.name}${s.description ? `: ${s.description.length > cut ? `${s.description.slice(0, cut - 1)}…` : s.description}` : ""}`;
    if (used + line.length > budget && lines.length) break;
    lines.push(line);
    used += line.length + 1;
  }
  return `Skills you can load with the Skill tool when a task matches one:\n${lines.join("\n")}${skills.length > lines.length ? `\n(and ${skills.length - lines.length} more: name one to load it)` : ""}`;
}
