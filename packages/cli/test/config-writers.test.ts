import { afterAll, describe, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOOK_MS, hook, removeTree } from "../../protocol/test/support/cleanup.ts";
import { TELLING_WRITER, expectSavingContract, writersTold } from "../../protocol/test/support/saving-contract.ts";
import { STATE_WORDS } from "../../engine/src/state-words.ts";
import { loadConfig } from "../src/config.ts";

const dir = mkdtempSync(join(tmpdir(), "navvied-config-writers-"));
afterAll(hook("config-writers removes what it made", async () => { await removeTree(dir); }), HOOK_MS);

const WRITERS = 6, EACH = 15;

describe("several programs change one configuration at the same moment", () => {
  test("the file stays whole, every model a program was told is saved is there exactly once, and every other save was refused with words", async () => {
    const config = join(dir, "config.json"), script = join(dir, "writer.ts");
    writeFileSync(script, `import { saveModel } from ${JSON.stringify(join(import.meta.dir, "..", "src", "config.ts"))};\n${TELLING_WRITER}for (let i = 0; i < ${EACH}; i++) { const name = \`m\${process.argv[2]}-\${i}\`; tell(name, () => { const r = saveModel(${JSON.stringify(config)}, name, { baseUrl: "http://127.0.0.1:1/v1", model: "x" }); return r.ok ? undefined : r.error; }); }\n`);
    const told = await writersTold(script, (w) => [String(w)], WRITERS);
    const read = loadConfig(config);
    if (!read.ok) throw new Error(read.error);
    expectSavingContract(told, Object.keys(read.value?.models ?? {}), WRITERS * EACH, STATE_WORDS.notSaved("config.json", STATE_WORDS.anotherIsSaving));
  }, 60_000);
});
