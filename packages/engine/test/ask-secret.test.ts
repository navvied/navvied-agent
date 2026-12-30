import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAll, HOOK_MS, prompt, rig, type Rig } from "./helpers.ts";
import { exitNote } from "../src/tools/shell-notes.ts";

afterAll(cleanupAll, HOOK_MS);

const PASSWORD = "Tangerine-41-boat";
const PROGRAM = `printf 'Password: '; IFS= read -r p; printf '%s' "$p" > got; echo "echoed $p"; sleep 5`;
const steps = (dir: string, n: number): { calls: { name: string; args: unknown }[] } | { text: string } =>
  [{ calls: [{ name: "Bash", args: { command: PROGRAM, interactive: true } }] }, { calls: [{ name: "BashInput", args: { job_id: "job1", ask_person: "Password for the server" } }] }, { calls: [{ name: "Bash", args: { command: `cat ${join(dir, "got")}` } }] }][n] ?? { text: "done" };

const asked = (r: Rig) => r.of("question")[0];
async function whenAsked(r: Rig, then: (id: string) => void): Promise<void> {
  const turn = r.turn(prompt("log in", { mode: "bypass" }));
  while (!asked(r)) await new Promise((go) => setTimeout(go, 5));
  then(asked(r)!.id);
  await turn;
}

describe.if(process.platform !== "win32")("a password only the person knows", () => {
  for (const [what, PASSWORD] of [["a password", "Tangerine-41-boat"], ["a short code", "4821"], ["one with spaces", "blue boat 41"]] as const) test(`${what} goes to the program, and neither the model nor any event carries it`, async () => {
    const r = rig((_, n, dir) => steps(dir, n), { mode: "bypass", attended: () => true } as never);
    await whenAsked(r, (id) => r.engine.handle({ cmd: "answer", id, answers: [[PASSWORD]] }));
    expect(asked(r)!.questions).toEqual([{ question: `Password for the server\n${PROGRAM}`, secret: true }]);
    expect(readFileSync(join(r.dir, "got"), "utf8")).toBe(PASSWORD);
    expect(JSON.stringify(r.provider.requests)).not.toContain(PASSWORD);
    expect(JSON.stringify(r.events)).not.toContain(PASSWORD);
    expect(JSON.stringify(r.provider.requests)).toContain("••••");
  }, 30_000);

  test("skipped: nothing is typed, and the model is told not to ask again", async () => {
    const r = rig((_, n, dir) => steps(dir, n), { mode: "bypass", attended: () => true } as never);
    await whenAsked(r, (id) => r.engine.handle({ cmd: "answer", id, answers: [[]] }));
    expect(existsSync(join(r.dir, "got"))).toBe(false);
    expect(JSON.stringify(r.provider.requests.at(-1))).toContain("The person did not type it");
  }, 30_000);

  test("skipped and asked again in the same turn: the person is not asked a second time", async () => {
    const again = { name: "BashInput", args: { job_id: "job1", ask_person: "Password for the server" } };
    const r = rig((_, n) => (n === 0 ? { calls: [{ name: "Bash", args: { command: PROGRAM, interactive: true } }] } : n < 3 ? { calls: [again] } : { text: "done" }), { mode: "bypass", attended: () => true } as never);
    await whenAsked(r, (id) => r.engine.handle({ cmd: "answer", id, answers: [[]] }));
    expect(r.of("question")).toHaveLength(1);
    expect(existsSync(join(r.dir, "got"))).toBe(false);
  }, 30_000);

  test("nobody there: the model is told so at once", async () => {
    const r = rig((_, n, dir) => steps(dir, n), { mode: "bypass", attended: () => false } as never);
    await r.turn(prompt("log in", { mode: "bypass" }));
    expect(asked(r)).toBeUndefined();
    expect(JSON.stringify(r.provider.requests.at(-1))).toContain("Nobody can type it now");
  }, 30_000);

  test("one that comes too late is not turned into a message", async () => {
    const r = rig((_, n, dir) => steps(dir, n), { mode: "bypass", attended: () => true, askWaitMs: 50 } as never);
    await r.turn(prompt("log in", { mode: "bypass" }));
    const before = r.provider.requests.length;
    r.engine.handle({ cmd: "answer", id: asked(r)!.id, answers: [[PASSWORD]] });
    await new Promise((go) => setTimeout(go, 50));
    expect(r.provider.requests.length).toBe(before);
    expect(JSON.stringify(r.events)).not.toContain(PASSWORD);
  }, 30_000);
});

test("a command that stopped for a password says how to go on", () => {
  expect(exitNote("sudo ls", 1, "sudo: a terminal is required to read the password; either use the -S option")).toContain("ask_person");
  expect(exitNote("git clone x", 128, "fatal: could not read Username for 'https://example.com': terminal prompts disabled")).toContain("ask_person");
});
