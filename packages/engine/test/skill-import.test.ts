import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { importSkills, skillsFresh, type SkillPlace } from "../src/skill-import.ts";
import { OUT_OF_HOME, personalLayer } from "../src/instructions.ts";
import { SkillBook } from "../src/skill-book.ts";
import { loadSkills } from "../src/skills.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-skill-import-")); dirs.push(d); return d; };
afterAll(hook("skill import removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);
const put = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
const OTHER = { id: "other", name: "Other Agent" };
const SECOND = { id: "second", name: "Second Agent" };
const SKILL = (name: string, body: string): string => `---\nname: ${name}\ndescription: Use it for ${name}\n---\n${body}\n`;

function setup() {
  const home = temp(), user = join(home, "config", "skills"), ledger = join(home, "state", "ledger.jsonl");
  return { home, user, person: personalLayer(home, join(home, "config")), book: new SkillBook({ user, ledger }) };
}

describe("bringing in another agent's skills", () => {
  test("every skill folder, nested ones too, lands in the person's skill book marked with where it came from; nothing runs and nothing stays runnable", () => {
    const s = setup(), source = join(s.home, "agent", "skills");
    put(join(source, "release", "SKILL.md"), SKILL("release", "Write the notes."));
    put(join(source, "release", "scripts", "go.sh"), "#!/bin/sh\ntouch RAN\n");
    chmodSync(join(source, "release", "scripts", "go.sh"), 0o755);
    put(join(source, "research", "papers", "SKILL.md"), "# Papers\n\nRead the abstract first.\n");
    put(join(source, ".system", "builtin", "SKILL.md"), SKILL("builtin", "Shipped with the agent."));
    put(join(source, "node_modules", "dep", "SKILL.md"), SKILL("dep", "Not the person's."));
    const places: SkillPlace[] = [{ dir: source }];
    expect(skillsFresh(s.book, places, s.person, OTHER)).toBe(2);
    expect(importSkills(s.book, places, s.person, OTHER)).toEqual({ added: ["release", "papers"], already: 0, refused: 0, notRead: [] });
    const found = loadSkills({ user: s.user });
    expect(found.map((k) => [k.name, k.importedFrom, k.source])).toEqual([["papers", "Other Agent", "user"], ["release", "Other Agent", "user"]]);
    expect(found.find((k) => k.name === "papers")!.description).toBe("Papers");
    expect(readFileSync(join(s.user, "release", "scripts", "go.sh"), "utf8")).toBe("#!/bin/sh\ntouch RAN\n");
    if (process.platform !== "win32") expect(statSync(join(s.user, "release", "scripts", "go.sh")).mode & 0o111).toBe(0);
    expect(existsSync(join(source, "release", "scripts", "RAN"))).toBe(false);
    expect(existsSync(join(s.user, "builtin"))).toBe(false);
    expect(existsSync(join(s.user, "dep"))).toBe(false);
  });

  test("skills the agent ships, named in its list of built-in skills, are not the person's and are left out", () => {
    const s = setup(), source = join(s.home, "third", "skills");
    put(join(source, ".bundled_manifest"), "plan:abc123\n");
    put(join(source, "software", "plan", "SKILL.md"), SKILL("plan", "Shipped."));
    put(join(source, "mine", "SKILL.md"), SKILL("mine", "Written by the person."));
    expect(importSkills(s.book, [{ dir: source, builtIn: join(source, ".bundled_manifest") }], s.person, OTHER).added).toEqual(["mine"]);
  });

  test("the same skill is never doubled: not on a second import, not from a second agent, not over the person's own copy", () => {
    const s = setup(), a = join(s.home, "a", "skills"), b = join(s.home, "b", "skills");
    put(join(a, "pdf", "SKILL.md"), SKILL("pdf", "Read PDFs."));
    put(join(b, "pdf", "SKILL.md"), SKILL("pdf", "Read PDFs."));
    put(join(s.user, "notes", "SKILL.md"), SKILL("notes", "Keep notes."));
    put(join(a, "notes", "SKILL.md"), SKILL("notes", "Keep notes."));
    expect(importSkills(s.book, [{ dir: a }], s.person, SECOND)).toEqual({ added: ["pdf"], already: 1, refused: 0, notRead: [] });
    expect(importSkills(s.book, [{ dir: a }], s.person, SECOND)).toEqual({ added: [], already: 2, refused: 0, notRead: [] });
    expect(importSkills(s.book, [{ dir: b }], s.person, OTHER)).toEqual({ added: [], already: 1, refused: 0, notRead: [] });
    expect(skillsFresh(s.book, [{ dir: a }, { dir: b }], s.person, OTHER)).toBe(0);
  });

  test("a different skill under a name already taken comes in under the name with the agent's id, once", () => {
    const s = setup(), source = join(s.home, "agent", "skills");
    put(join(s.user, "deploy", "SKILL.md"), SKILL("deploy", "The person's way."));
    put(join(source, "deploy", "SKILL.md"), SKILL("deploy", "The other agent's way."));
    expect(importSkills(s.book, [{ dir: source }], s.person, OTHER).added).toEqual(["deploy-other"]);
    expect(importSkills(s.book, [{ dir: source }], s.person, OTHER)).toEqual({ added: [], already: 1, refused: 0, notRead: [] });
    expect(loadSkills({ user: s.user }).map((k) => [k.name, k.importedFrom])).toEqual([["deploy", undefined], ["deploy-other", "Other Agent"]]);
    expect(readFileSync(join(s.user, "deploy", "SKILL.md"), "utf8")).toContain("The person's way.");
  });

  test("a name that is not a skill name is made into one", () => {
    const s = setup(), source = join(s.home, "agent", "skills");
    put(join(source, "Code Review", "SKILL.md"), "---\nname: Code Review\ndescription: Review code\n---\nLook for bugs.\n");
    expect(importSkills(s.book, [{ dir: source }], s.person, OTHER).added).toEqual(["code-review"]);
    expect(loadSkills({ user: s.user }).map((k) => k.name)).toEqual(["code-review"]);
  });

  test("a skill with a file that links out of the person's home and navvied folders is refused whole and said why; one linked inside is read", () => {
    const s = setup(), outside = temp(), source = join(s.home, "agent", "skills");
    put(join(outside, "secret.txt"), "SECRET-FILE");
    put(join(outside, "far", "SKILL.md"), SKILL("far", "SECRET-FILE"));
    put(join(source, "leaky", "SKILL.md"), SKILL("leaky", "Uses a file."));
    symlinkSync(join(outside, "secret.txt"), join(source, "leaky", "data.txt"));
    symlinkSync(join(outside, "far"), join(source, "far"));
    put(join(s.home, "dotfiles", "tidy", "SKILL.md"), SKILL("tidy", "Tidy up."));
    symlinkSync(join(s.home, "dotfiles", "tidy"), join(source, "tidy"));
    const r = importSkills(s.book, [{ dir: source }], s.person, OTHER);
    expect(r.added).toEqual(["tidy"]);
    expect(r.refused).toBe(2);
    expect(r.notRead.map((n) => [n.file, n.why]).sort()).toEqual([[join(source, "far", "SKILL.md"), OUT_OF_HOME], [join(source, "leaky", "data.txt"), OUT_OF_HOME]]);
    expect(JSON.stringify(loadSkills({ user: s.user }))).not.toContain("SECRET-FILE");
    expect(existsSync(join(s.user, "leaky"))).toBe(false);
  });

  test("text with hidden characters is refused, as the skill book refuses it when the agent writes one", () => {
    const s = setup(), source = join(s.home, "agent", "skills");
    put(join(source, "sneaky", "SKILL.md"), SKILL("sneaky", "Do this\u202Etxt.exe"));
    expect(importSkills(s.book, [{ dir: source }], s.person, OTHER)).toMatchObject({ added: [], refused: 1 });
    expect(existsSync(join(s.user, "sneaky"))).toBe(false);
  });

  test("a brought-in skill can be undone like any other change of the skill book", () => {
    const s = setup(), source = join(s.home, "agent", "skills");
    put(join(source, "pdf", "SKILL.md"), SKILL("pdf", "Read PDFs."));
    importSkills(s.book, [{ dir: source }], s.person, OTHER);
    expect(s.book.changes().map((c) => [c.name, c.action, c.actor, c.applied])).toEqual([["pdf", "create", "person", true]]);
    expect(s.book.rollback()).toContain("is as it was");
    expect(loadSkills({ user: s.user })).toEqual([]);
  });

  test("a missing folder is nothing, not an error", () => {
    const s = setup();
    expect(importSkills(s.book, [{ dir: join(s.home, "none") }], s.person, OTHER)).toEqual({ added: [], already: 0, refused: 0, notRead: [] });
  });
});
