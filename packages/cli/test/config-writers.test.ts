import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-config-writers-"));
afterAll(hook("config-writers removes what it made", async () => { await removeTree(dir); }), HOOK_MS);

const WRITERS = 6, EACH = 15;

describe("several programs change one configuration at the same moment", () => {
  test("every model each of them saves is there afterwards, and the file is whole", async () => {
    const config = join(dir, "config.json"), script = join(dir, "writer.ts");
    writeFileSync(script, `import { saveModel } from ${JSON.stringify(join(import.meta.dir, "..", "src", "config.ts"))};\nfor (let i = 0; i < ${EACH}; i++) { const r = saveModel(${JSON.stringify(config)}, \`m\${process.argv[2]}-\${i}\`, { baseUrl: "http://127.0.0.1:1/v1", model: "x" }); if (!r.ok) { console.error(r.error); process.exit(1); } }\n`);
    const runs = Array.from({ length: WRITERS }, (_, w) => Bun.spawn([process.execPath, script, String(w)], { stdout: "pipe", stderr: "pipe", env: process.env }));
    expect(await Promise.all(runs.map((r) => r.exited))).toEqual(Array(WRITERS).fill(0));
    const read = loadConfig(config);
    expect(read.ok && Object.keys(read.value!.models).length).toBe(WRITERS * EACH);
  }, 60_000);
});
