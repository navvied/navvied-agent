import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keep } from "@navvied/engine";
import { personalFolder } from "../src/config.ts";
import { createEngine } from "../src/create.ts";
import { memoryPathsFor } from "../src/memory-ui.ts";
import { projectTrustFor } from "../src/project-trust.ts";
import { fakeIO, remove, tempDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach(remove));
const AGENT = join(import.meta.dir, "../../stream-engine/test/fake-agent.ts");

describe("a program that is the model reads memory and instructions through navvied's one path, every turn", () => {
  test("a record kept after the first message and the folder of a file read in it reach the program with the second", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const inputs = join(state, "inputs.log");
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_GUEST_MODELS: "0" };
    mkdirSync(join(state, "navvied"), { recursive: true });
    writeFileSync(join(state, "navvied", "config.json"), JSON.stringify({ default: "helper", models: { helper: { command: "bun", args: [AGENT], window: 100_000, env: { FAKE_INPUT_LOG: inputs } } } }));
    mkdirSync(join(work, ".git"));
    mkdirSync(join(work, "pkg"));
    writeFileSync(join(work, "pkg", "NAVVIED.md"), "Package rule: tabs only.");
    writeFileSync(join(work, "pkg", "a.ts"), "export {};");
    projectTrustFor(env).trustFolder(work, true);
    const created = createEngine({ json: false, yes: false, thinking: false, cwd: work }, fakeIO({ env }).io, () => {});
    if (!created.ok) throw new Error(created.error);
    const { engine } = created.value;
    const turn = async (text: string): Promise<string> => { engine.handle({ cmd: "prompt", text }); await engine.idle(); return readFileSync(inputs, "utf8").trim().split("\n").at(-1)!; };
    const first = await turn("read file: pkg/a.ts");
    expect(first).not.toContain("Package rule: tabs only.");
    keep(memoryPathsFor(work, personalFolder(env)), { action: "add", scope: "project", text: "Deploys go through the blue slot" }, { today: "2026-12-24", origin: "user" });
    const second = await turn("how do deploys work");
    expect(second).toContain("Package rule: tabs only.");
    expect(second).toContain("Deploys go through the blue slot");
    created.value.dispose();
  });
});
