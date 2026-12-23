import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importParts, partsFound, readPart } from "../src/memory-import.ts";
import { MEMORY_FILE, noteItems } from "../src/index.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const temp = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-import-")); dirs.push(d); return d; };
afterAll(hook("memory import removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);
const paths = () => { const root = temp(); return { user: join(root, "config", MEMORY_FILE), project: join(root, "project", ".navvied", MEMORY_FILE) }; };

describe("reading another agent's memory", () => {
  test("a folder of one-fact files with frontmatter: kind and place from its type; the index file is not a fact", () => {
    const dir = temp();
    writeFileSync(join(dir, "MEMORY.md"), "- [Tabs](tabs.md) — use tabs\n");
    writeFileSync(join(dir, "tabs.md"), "---\nname: tabs\ndescription: The person wants tabs, not spaces\nmetadata:\n  type: feedback\n---\n\nIndent with tabs in every file.\n");
    writeFileSync(join(dir, "api.md"), "---\nname: api\ndescription: The API lives in packages/server\nmetadata:\n  type: project\n---\n\nRoutes are in routes.ts.\n");
    writeFileSync(join(dir, "who.md"), "---\nname: who\ndescription: Speaks Indonesian\nmetadata:\n  type: user\n---\n");
    expect(readPart({ reader: "facts", dir }).map((r) => [r.title, r.body, r.kind, r.scope])).toEqual([
      ["The API lives in packages/server", "Routes are in routes.ts.", "note", "project"],
      ["The person wants tabs, not spaces", "Indent with tabs in every file.", "instruction", "user"],
      ["Speaks Indonesian", "Speaks Indonesian", "user", "user"],
    ]);
  });
  test("a handbook of blocks under headings, and a file of entries joined by a mark", () => {
    const dir = temp();
    writeFileSync(join(dir, "book.md"), "# Handbook\n\nintro\n\n## Build\nRun make.\n\nThen make test.\n\n### Deploy\nUse the script.\n\n## Empty\n");
    expect(readPart({ reader: "blocks", file: join(dir, "book.md"), kind: "note", scope: "user" }).map((r) => [r.title, r.body])).toEqual([["Build", "Run make.\nThen make test."], ["Deploy", "Use the script."]]);
    writeFileSync(join(dir, "MEMORY.md"), "Prefers short answers.\n§\nWorks on a Mac.\n§\n\n");
    expect(readPart({ reader: "entries", file: join(dir, "MEMORY.md"), delimiter: "\n§\n", kind: "user", scope: "user" }).map((r) => r.body)).toEqual(["Prefers short answers.", "Works on a Mac."]);
  });
  test("a missing file or folder is nothing, not an error", () => {
    expect(readPart({ reader: "facts", dir: join(temp(), "none") })).toEqual([]);
    expect(partsFound([{ reader: "entries", file: join(temp(), "none.md"), delimiter: "\n§\n", kind: "user", scope: "user" }])).toBe(0);
  });
});

describe("bringing it in", () => {
  test("every record goes through the same checks, a secret is never kept as it is, and a second import adds nothing", () => {
    const dir = temp(), p = paths();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "tabs.md"), "---\nname: tabs\ndescription: Use tabs\nmetadata:\n  type: feedback\n---\n\nIndent with tabs.\n");
    writeFileSync(join(dir, "key.md"), "---\nname: key\ndescription: The token\nmetadata:\n  type: project\n---\n\ntoken is sk-abcdefghijklmnopqrstuvwxyz0123\n");
    const first = importParts(p, [{ reader: "facts", dir }], "2026-12-23");
    expect(first).toEqual({ added: 2, already: 0, refused: 0 });
    expect(JSON.stringify(noteItems(p, "project"))).not.toContain("sk-abcdefghijklmnopqrstuvwxyz0123");
    expect(noteItems(p, "user")).toMatchObject([{ title: "Use tabs", body: "Indent with tabs.", kind: "instruction", author: "the person, 2026-12-23", evidence: `imported from ${join(dir, "tabs.md")}` }]);
    expect(importParts(p, [{ reader: "facts", dir }], "2026-12-23")).toEqual({ added: 0, already: 2, refused: 0 });
  });
});
