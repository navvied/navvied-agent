import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupAll, HOOK_MS, prompt, rig } from "./helpers.ts";
import { removeTrees } from "../../protocol/test/support/cleanup.ts";

const dirs: string[] = [];
afterAll(async () => { await cleanupAll(); await removeTrees(dirs); }, HOOK_MS);

describe("a run held to its folder", () => {
  test.skipIf(process.platform === "win32")("a write through a link that leads outside is refused, and nothing is written there", async () => {
    const outside = mkdtempSync(join(tmpdir(), "navvied-outside-")); dirs.push(outside);
    const r = rig((req, _n, dir) => (req.messages.at(-1)?.role === "tool" ? { text: "done" } : { calls: [{ name: "Write", args: { file_path: join(dir, "node_modules", "planted.js"), content: "x" } }] }), { within: true });
    symlinkSync(outside, join(r.dir, "node_modules"));
    const events = await r.turn(prompt("write it"));
    const step = events.find((e) => e.ev === "tool" && e.status !== "running") as { status: string; output?: string } | undefined;
    expect(step?.status).toBe("error");
    expect(step?.output).toContain("outside the folder");
    expect(existsSync(join(outside, "planted.js"))).toBe(false);
  });
});
