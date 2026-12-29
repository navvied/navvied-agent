import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOOK_MS, cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

const PAGE = 'button.title = shown ? "Show password" : "Hide password"; // login/register, halaman login/daftar\nAPI_KEY=sk-abcdefghijklmnopqrstuvwxyz0123456789\nDB_PASSWORD=change-me-1\n';

test("a file, a command and the person's words reach the agent and the screen exactly as they are, and an edit writes them back", async () => {
  const steps = [
    { calls: [{ name: "Read", args: { file_path: "page.js" } }] },
    { calls: [{ name: "Bash", args: { command: "cat page.js" } }] },
    { calls: [{ name: "Edit", args: { file_path: "page.js", old_string: "DB_PASSWORD=change-me-1", new_string: "DB_PASSWORD=change-me-2" } }] },
    { text: "Login/register is done." },
  ];
  const r = rig((_, n, dir) => { if (!n) writeFileSync(join(dir, "page.js"), PAGE); return steps[n]!; }, { mode: "bypass" } as never);
  await r.turn(prompt("bikin halaman login/daftar, password db nya change-me-1", { mode: "bypass" }));
  const read = JSON.stringify(r.provider.requests.at(-1)), seen = JSON.stringify(r.events);
  for (const words of ["login/register", "halaman login/daftar", "Hide password", "sk-abcdefghijklmnopqrstuvwxyz0123456789", "change-me-1"]) { expect(read).toContain(words); expect(seen).toContain(words); }
  expect(read + seen).not.toContain("[hidden");
  expect(read + seen).not.toContain("••••");
  expect(readFileSync(join(r.dir, "page.js"), "utf8")).toBe(PAGE.replace("change-me-1", "change-me-2"));
}, 30_000);
