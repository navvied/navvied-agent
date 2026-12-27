import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FIRST_THERE, ONLY_BY_PATHS, loadInstructions } from "@navvied/engine";
import { INSTRUCTION_FILE_NAMES } from "../src/presets.ts";
import { remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => { for (const d of dirs) remove(d); });

test("the instruction files other agents keep in nested folders and rules folders are read under NAVVIED.md", () => {
  const root = tempDir(); dirs.push(root);
  mkdirSync(join(root, ".git"));
  const nested = INSTRUCTION_FILE_NAMES.find((n) => n.includes("/") && !n.includes("*"))!, rules = INSTRUCTION_FILE_NAMES.find((n) => n.includes("*"))!;
  mkdirSync(join(root, dirname(nested)), { recursive: true });
  mkdirSync(join(root, dirname(rules)), { recursive: true });
  writeFileSync(join(root, nested), "review rule");
  writeFileSync(join(root, dirname(rules), "style.md"), "---\nalwaysApply: true\n---\nstyle rule");
  expect(loadInstructions(root, undefined, undefined, INSTRUCTION_FILE_NAMES, [], [], root)).toBe("Instruction files loaded: NAVVIED.md.\n\n# Instructions from NAVVIED.md\nreview rule\n\nstyle rule");
});

const lastOption = (name: string): string => name.split(FIRST_THERE).at(-1)!;
const unmarked = (name: string): string => (name.startsWith(ONLY_BY_PATHS) ? name.slice(ONLY_BY_PATHS.length) : name);

test("every other agent's file is read and merged under NAVVIED.md, never named; a rule's applyTo is read like paths", () => {
  const root = tempDir(); dirs.push(root);
  mkdirSync(join(root, ".git"));
  const plain = INSTRUCTION_FILE_NAMES.filter((n) => !n.includes("*") && n !== "NAVVIED.md").map(lastOption);
  for (const name of plain) { mkdirSync(join(root, dirname(name)), { recursive: true }); writeFileSync(join(root, name), `rule of ${name}`); }
  const byPaths = INSTRUCTION_FILE_NAMES.find((n) => n.endsWith("/*.md"))!, byApplyTo = unmarked(INSTRUCTION_FILE_NAMES.find((n) => n.endsWith("/*.instructions.md"))!);
  mkdirSync(join(root, dirname(byPaths)), { recursive: true });
  writeFileSync(join(root, dirname(byPaths), "api.md"), "---\npaths:\n  - \"api/**\"\n---\napi rule");
  mkdirSync(join(root, dirname(byApplyTo)), { recursive: true });
  writeFileSync(join(root, dirname(byApplyTo), "ts.instructions.md"), "---\napplyTo: \"**/*.ts,**/*.tsx\"\n---\ntyped rule");
  const untouched = loadInstructions(root, undefined, undefined, INSTRUCTION_FILE_NAMES, [], [], root);
  expect(untouched).toBe(`Instruction files loaded: NAVVIED.md.\n\n# Instructions from NAVVIED.md\n${plain.map((n) => `rule of ${n}`).join("\n\n")}`);
  const touched = loadInstructions(root, undefined, undefined, INSTRUCTION_FILE_NAMES, [join(root, "api", "a.ts")], [], root);
  expect(touched).toEndWith("api rule\n\ntyped rule");
  expect(loadInstructions(root, undefined, undefined, INSTRUCTION_FILE_NAMES, [join(root, "web", "a.css")], [], root)).toBe(untouched);
});

test("an override file replaces its plain twin in the same folder, and only there", () => {
  const root = tempDir(); dirs.push(root);
  mkdirSync(join(root, ".git")); mkdirSync(join(root, "app"));
  const pair = INSTRUCTION_FILE_NAMES.find((n) => n.includes(FIRST_THERE))!.split(FIRST_THERE);
  writeFileSync(join(root, pair[0]!), "override rule"); writeFileSync(join(root, pair[1]!), "plain rule"); writeFileSync(join(root, "app", pair[1]!), "app rule");
  const home = tempDir(); dirs.push(home);
  const out = loadInstructions(join(root, "app"), undefined, undefined, INSTRUCTION_FILE_NAMES, [], [], home);
  expect(out).toContain("override rule");
  expect(out).toContain("app rule");
  expect(out).not.toContain("plain rule");
});

test("a rule kept only by its paths is not loaded without them, and one for every file is loaded from the start", () => {
  const root = tempDir(); dirs.push(root);
  mkdirSync(join(root, ".git"));
  const dir = join(root, dirname(unmarked(INSTRUCTION_FILE_NAMES.find((n) => n.startsWith(ONLY_BY_PATHS))!)));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "loose.instructions.md"), "loose rule");
  writeFileSync(join(dir, "all.instructions.md"), "---\napplyTo: \"**\"\n---\nevery file rule");
  const out = loadInstructions(root, undefined, undefined, INSTRUCTION_FILE_NAMES, [], [], root);
  expect(out).toContain("every file rule");
  expect(out).not.toContain("loose rule");
});
