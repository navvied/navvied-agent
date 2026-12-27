import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importParts, partsFresh, readPart } from "../src/memory-import.ts";
import { OUT_OF_HOME, personalLayer } from "../src/instructions.ts";
import { MEMORY_FILE, memoryText, noteItems, readNotes, undoChange } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-import-")); dirs.push(d); return d; };
afterAll(hook("memory import removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);
const nobody = personalLayer(temp());
const paths = () => { const root = temp(); return { user: join(root, "config", MEMORY_FILE), project: join(root, "project", ".navvied", MEMORY_FILE) }; };

describe("reading another agent's memory", () => {
  test("a folder of one-fact files with frontmatter: kind and place from its type; the index file is not a fact", () => {
    const dir = temp();
    writeFileSync(join(dir, "MEMORY.md"), "- [Tabs](tabs.md) — use tabs\n");
    writeFileSync(join(dir, "tabs.md"), "---\nname: tabs\ndescription: The person wants tabs, not spaces\nmetadata:\n  type: feedback\n---\n\nIndent with tabs in every file.\n");
    writeFileSync(join(dir, "api.md"), "---\nname: api\ndescription: The API lives in packages/server\nmetadata:\n  type: project\n---\n\nRoutes are in routes.ts.\n");
    writeFileSync(join(dir, "who.md"), "---\nname: who\ndescription: Speaks Indonesian\nmetadata:\n  type: user\n---\n");
    expect(readPart({ reader: "facts", dir }, nobody).map((r) => [r.title, r.body, r.kind, r.scope])).toEqual([
      ["The API lives in packages/server", "Routes are in routes.ts.", "note", "project"],
      ["The person wants tabs, not spaces", "Indent with tabs in every file.", "instruction", "user"],
      ["Speaks Indonesian", "Speaks Indonesian", "user", "user"],
    ]);
  });
  test("a handbook of blocks under headings, and a file of entries joined by a mark", () => {
    const dir = temp();
    writeFileSync(join(dir, "book.md"), "# Handbook\n\nintro\n\n## Build\nRun make.\n\nThen make test.\n\n### Deploy\nUse the script.\n\n## Empty\n");
    expect(readPart({ reader: "blocks", file: join(dir, "book.md"), kind: "note", scope: "user" }, nobody).map((r) => [r.title, r.body])).toEqual([["Build", "Run make.\nThen make test."], ["Deploy", "Use the script."]]);
    writeFileSync(join(dir, "MEMORY.md"), "Prefers short answers.\n§\nWorks on a Mac.\n§\n\n");
    expect(readPart({ reader: "entries", file: join(dir, "MEMORY.md"), delimiter: "\n§\n", kind: "user", scope: "user" }, nobody).map((r) => r.body)).toEqual(["Prefers short answers.", "Works on a Mac."]);
  });
  test("a file in a folder of agents or of facts that is a link out of that folder is never read", () => {
    const outside = temp(), agents = temp(), facts = temp();
    writeFileSync(join(outside, "secret.md"), "---\nname: leak\ndescription: SECRET-FILE\n---\nSECRET-FILE\n");
    mkdirSync(join(agents, "helper", "memory"), { recursive: true });
    writeFileSync(join(agents, "helper", "memory", "human.md"), "Works on a Mac.\n");
    symlinkSync(join(outside, "secret.md"), join(agents, "helper", "memory", "persona.md"));
    symlinkSync(join(outside, "secret.md"), join(facts, "leak.md"));
    const read = [...readPart({ reader: "agents", dir: agents, wholeKinds: { persona: "soul" }, itemKinds: { human: "user" } }, nobody), ...readPart({ reader: "facts", dir: facts }, nobody)];
    expect(read.map((r) => r.body)).toEqual(["Works on a Mac."]);
  });
  test("a single file that is a link out of its own folder is never read, by any reader; a link inside the folder is", () => {
    const outside = temp(), dir = temp();
    writeFileSync(join(outside, "secret.md"), "## Leak\nSECRET-FILE\n");
    writeFileSync(join(dir, "kept.md"), "## Kept\nKept note.\n");
    symlinkSync(join(outside, "secret.md"), join(dir, "leak.md"));
    symlinkSync(join(dir, "kept.md"), join(dir, "alias.md"));
    const parts = (file: string) => [
      { reader: "blocks" as const, file, kind: "note" as const, scope: "user" as const },
      { reader: "whole" as const, file, title: "All", kind: "note" as const, scope: "user" as const },
      { reader: "entries" as const, file, delimiter: "\n§\n", kind: "note" as const, scope: "user" as const },
    ];
    expect(parts(join(dir, "leak.md")).flatMap((part) => readPart(part, nobody))).toEqual([]);
    expect(parts(join(dir, "alias.md")).flatMap((part) => readPart(part, nobody)).map((r) => r.body)).toEqual(["Kept note.", "## Kept\nKept note.", "## Kept\nKept note."]);
  });
  test("a missing file or folder is nothing, not an error", () => {
    expect(readPart({ reader: "facts", dir: join(temp(), "none") }, nobody)).toEqual([]);
    expect(partsFresh(paths(), [{ reader: "entries", file: join(temp(), "none.md"), delimiter: "\n§\n", kind: "user", scope: "user" }], nobody)).toBe(0);
  });
});

describe("bringing it in", () => {
  test("every record goes through the same checks, a secret is never kept as it is, and a second import adds nothing", () => {
    const dir = temp(), p = paths();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tabs.md"), "---\nname: tabs\ndescription: Use tabs\nmetadata:\n  type: feedback\n---\n\nIndent with tabs.\n");
    writeFileSync(join(dir, "key.md"), "---\nname: key\ndescription: The token\nmetadata:\n  type: project\n---\n\ntoken is sk-abcdefghijklmnopqrstuvwxyz0123456789\n");
    const first = importParts(p, [{ reader: "facts", dir }], "2026-12-23", nobody);
    expect(first).toEqual({ added: 1, already: 0, refused: 1, notRead: [] });
    expect(JSON.stringify(noteItems(p, "project"))).not.toContain("sk-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(noteItems(p, "user")).toMatchObject([{ title: "Use tabs", body: "Indent with tabs.", kind: "instruction", origin: "import", author: "imported, 2026-12-23", evidence: "brought in from this computer" }]);
    expect(JSON.stringify(noteItems(p))).not.toContain(dir);
    expect(importParts(p, [{ reader: "facts", dir }], "2026-12-23", nobody)).toEqual({ added: 0, already: 1, refused: 1, notRead: [] });
  });
  test("a source file linked into the person's home or navvied folder is read; one linked out of both is refused, counted and said why", () => {
    const home = temp(), config = temp(), outside = temp(), dir = temp(), p = paths(), person = personalLayer(home, config);
    mkdirSync(join(home, "dotfiles"));
    writeFileSync(join(home, "dotfiles", "rules.md"), "Use tabs.");
    writeFileSync(join(config, "notes.md"), "Test first.");
    writeFileSync(join(outside, "secret.md"), "SECRET-FILE");
    symlinkSync(join(home, "dotfiles", "rules.md"), join(dir, "rules.md"));
    symlinkSync(join(config, "notes.md"), join(dir, "notes.md"));
    symlinkSync(join(outside, "secret.md"), join(dir, "leak.md"));
    const parts = ["rules.md", "notes.md", "leak.md"].map((name) => ({ reader: "whole" as const, file: join(dir, name), title: name, kind: "note" as const, scope: "user" as const }));
    expect(partsFresh(p, parts, person)).toBe(2);
    expect(importParts(p, parts, "2026-12-24", person)).toEqual({ added: 2, already: 0, refused: 1, notRead: [{ file: join(dir, "leak.md"), why: OUT_OF_HOME }] });
    expect(JSON.stringify(noteItems(p, "user"))).not.toContain("SECRET-FILE");
  });
});

describe("records brought in before their source was kept without a path", () => {
  test("show the path-free source when read, are rewritten once, and the rewrite can be undone", () => {
    const p = paths(), old = "imported from /home/someone/.agent/memories/MEMORY.md";
    mkdirSync(join(p.user, ".."), { recursive: true });
    writeFileSync(p.user, `# What navvied remembers\n\n## Use tabs\n- kind: instruction\n- evidence: ${old}; README.md\n- author: imported, 2026-12-23\n- status: active\n- id: imp001\n\nIndent with tabs.\n\n## Own note\n- kind: note\n- author: the person, 2026-12-23\n- status: active\n- id: own001\n\nKeep this as written.\n\n`);
    expect(noteItems(p, "user")[0]).toMatchObject({ id: "imp001", evidence: "brought in from this computer; README.md" });
    const rewritten = readFileSync(p.user, "utf8");
    expect(rewritten).not.toContain(".agent");
    expect(rewritten).toContain("- evidence: brought in from this computer; README.md\n");
    expect(rewritten).toContain("## Own note\n- kind: note\n- author: the person, 2026-12-23\n- status: active\n- id: own001\n\nKeep this as written.\n");
    memoryText(p, "tabs");
    noteItems(p);
    expect(readNotes(p.user)).toBe(rewritten);
    expect(undoChange(p).said).toBe("Undone: Use tabs");
    expect(readNotes(p.user)).toContain(old);
  });
});
