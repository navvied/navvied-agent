import { afterAll, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportConversation } from "../src/conversation-export.ts";
import { savedExport } from "../src/export-file.ts";
import { remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => { dirs.forEach(remove); });

test("an export is saved beside what is there, never over it, readable by its owner only", () => {
  const dir = tempDir();
  dirs.push(dir);
  writeFileSync(join(dir, "talk.md"), "mine");
  const first = savedExport(dir, "talk.md", "one"), second = savedExport(dir, "talk.md", "two");
  expect([first, second]).toEqual([{ ok: true, value: join(dir, "talk-2.md") }, { ok: true, value: join(dir, "talk-3.md") }]);
  expect(readFileSync(join(dir, "talk.md"), "utf8")).toBe("mine");
  if (process.platform !== "win32") expect(statSync(join(dir, "talk-2.md")).mode & 0o777).toBe(0o600);
  expect(savedExport(join(dir, "missing"), "talk.md", "x")).toMatchObject({ ok: false });
});

test("Markdown keeps a message's own fences whole, and nothing in it is replaced", () => {
  const made = exportConversation({ id: "c1", title: "use sk-abcdefghijklmnopqrstuvwxyz0123456789", items: [{ k: "user", text: "why?" }, { k: "tool", text: "Read", step: { status: "error", input: "a.md", output: "```js\nx\n```" } }, { k: "summary", text: "" }] }, "markdown", new Date("2026-12-24T10:00:00Z"));
  expect(made.name).toBe("navvied-use-sk-abcdefghijklmnopqrstuvwxyz0123456789-2026-12-24.md");
  expect(made.text).toBe("# use sk-abcdefghijklmnopqrstuvwxyz0123456789\n\nExported from navvied on 2026-12-24.\n\n## You\n\nwhy?\n\n### Read (failed)\n\nInput\n\n```\na.md\n```\n\nOutput\n\n````\n```js\nx\n```\n````\n");
});
