import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FileWriters } from "../src/tools/file-state.ts";
import type { ModelRequest } from "../src/types.ts";
import { HOOK_MS, cleanupAll, prompt, rig, type Rig, type Step } from "./helpers.ts";

afterAll(cleanupAll, HOOK_MS);

const results = (req: ModelRequest): string[] => req.messages.filter((m) => m.role === "tool").map((m) => String(m.content));
const call = (name: string, args: unknown): Step => ({ calls: [{ name, args }] });
const TIME = "\\d\\d:\\d\\d";

describe("who changed a file since it was read", () => {
  const two = (named: Record<string, string>) => {
    const writers = new FileWriters((conversation) => named[conversation]);
    const work = (steps: (file: string) => Step[]) => (req: ModelRequest) => steps(file)[results(req).length] ?? { text: "ok" };
    let file = "";
    const mia = rig(work((f) => [call("Read", { file_path: f }), call("Write", { file_path: f, content: "by Mia\n" })]), { writers, sessionId: "c-mia" });
    file = join(mia.dir, "a.txt");
    writeFileSync(file, "first\n");
    const ken = rig((req) => { const n = req.messages.filter((m) => m.role === "user" && !m.context).length; return results(req).length < n ? (n === 1 ? call("Read", { file_path: file }) : call("Write", { file_path: file, content: "by Ken\n" })) : { text: "ok" }; }, { writers, cwd: mia.dir, sessionId: "c-ken" });
    return { mia, ken, file };
  };
  const last = (r: Rig): string => results(r.provider.requests.at(-1)!).at(-1)!;

  test("another conversation is named with the time, and its change is not written over", async () => {
    const { mia, ken, file } = two({ "c-mia": "Mia" });
    await ken.turn(prompt("read", { mode: "auto" }));
    await mia.turn(prompt("change", { mode: "auto" }));
    await ken.turn(prompt("change"));
    expect(last(ken)).toMatch(new RegExp(`changed after you read it \\(Mia wrote it at ${TIME}\\)`));
    expect(readFileSync(file, "utf8")).toBe("by Mia\n");
  });

  test("what something else wrote after that is not put on it", async () => {
    const { mia, ken, file } = two({ "c-mia": "Mia" });
    await ken.turn(prompt("read", { mode: "auto" }));
    await mia.turn(prompt("change", { mode: "auto" }));
    writeFileSync(file, "by an editor\n");
    await ken.turn(prompt("change"));
    expect(last(ken)).toContain("(something else wrote to it)");
  });

  test("a helper is named by its id", async () => {
    const r = rig((req, _n, dir) => {
      const file = join(dir, "a.txt"), done = results(req).length;
      if (!req.tools.some((t) => t.name === "Agent")) return [call("Read", { file_path: file }), call("Write", { file_path: file, content: "by the helper\n" })][done] ?? { text: "changed" };
      return [call("Read", { file_path: file }), call("Agent", { prompt: "change it" }), call("Write", { file_path: file, content: "mine\n" })][done] ?? { text: "ok" };
    });
    writeFileSync(join(r.dir, "a.txt"), "first\n");
    await r.turn(prompt("go", { mode: "auto" }));
    expect(last(r)).toContain("the helper helper1 wrote it at");
  });
});
