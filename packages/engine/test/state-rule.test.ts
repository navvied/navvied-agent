import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OAuthStore, keep, type MemoryPaths } from "../src/index.ts";
import { pendingNotes } from "../src/memory.ts";
import { sweep } from "../src/orphans.ts";
import { HOOK_MS, hook, removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
const folder = (): string => { const d = mkdtempSync(join(tmpdir(), "navvied-state-rule-")); dirs.push(d); return d; };
afterAll(hook("the state rule test removes what it made", async () => { await removeTrees(dirs); }), HOOK_MS);

describe("every store reads by one rule: damaged is refused and left as it is", () => {
  test("the sign-ins to tool servers", () => {
    for (const text of ['{"https://a.example":{"access":', '{"https://a.example":{"access":7}}']) {
      const file = join(folder(), "mcp-auth.json");
      writeFileSync(file, text);
      expect(() => new OAuthStore(file).get("https://a.example")).toThrow("mcp-auth.json is damaged");
      expect(() => new OAuthStore(file).set("https://b.example", { access: "t", clientId: "c", tokenEndpoint: "https://b.example/token" })).toThrow("mcp-auth.json is damaged");
      expect(readFileSync(file, "utf8")).toBe(text);
    }
  });

  test("the notes that wait for the person", () => {
    const d = folder(), project = join(d, "NAVVIED.md");
    const paths = { project, user: undefined } as unknown as MemoryPaths;
    const op = { action: "add", scope: "project", text: "The build runs with the command make." } as const;
    expect(keep(paths, op, { today: "2026-11-29", origin: "user", stage: true })).toStartWith("Not kept yet");
    const waiting = join(d, [...new Bun.Glob("**/*pending*").scanSync({ cwd: d, dot: true })][0]!);
    writeFileSync(waiting, "[{");
    expect(() => pendingNotes(paths)).toThrow("is damaged");
    expect(keep(paths, { ...op, text: "The tests run with the command make test." }, { today: "2026-11-29", origin: "user", stage: true })).toContain("is damaged");
    expect(readFileSync(waiting, "utf8")).toBe("[{");
  });

  test("the record of a left-over process is kept and said, never thrown away", async () => {
    const d = folder(), file = join(d, "orphan-1-2.json");
    mkdirSync(d, { recursive: true });
    writeFileSync(file, '{"pid":');
    const warned: string[] = [];
    const hear = (warning: Error): void => { warned.push(warning.message); };
    process.on("warning", hear);
    try {
      expect(sweep(d)).toEqual([]);
      await new Promise((done) => setImmediate(done));
    } finally { process.off("warning", hear); }
    expect(readFileSync(file, "utf8")).toBe('{"pid":');
    expect(warned.join("\n")).toContain("orphan-1-2.json is damaged");
  });
});
