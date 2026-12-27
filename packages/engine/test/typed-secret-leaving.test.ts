import { afterAll, describe, expect, test } from "bun:test";
import { hideInItems, hideSecrets, hideSecretsIn } from "../src/index.ts";
import { BYTE_FIELDS } from "@navvied/protocol";
import { cleanupAll, prompt, rig } from "./helpers.ts";

afterAll(cleanupAll);

const PASSWORD = "Zx9!kQ7mWp2";
const said = `my password is ${PASSWORD}, log in with it`;

describe("what a person typed as a secret does not leave the live engine", () => {
  test("the shared step hides a password said in words, and the same value wherever else it is written", () => {
    expect(hideSecrets(said)).not.toContain(PASSWORD);
    const items = hideInItems([{ k: "user" as const, text: said }, { k: "assistant" as const, text: `I used ${PASSWORD} to log in` }, { k: "tool" as const, text: "Bash", step: { input: { command: "login" }, output: `logged in as ${PASSWORD}` } }]);
    expect(JSON.stringify(items)).not.toContain(PASSWORD);
    expect(items[2]).toMatchObject({ text: "Bash", step: { input: { command: "login" }, output: "logged in as [hidden]" } });
  });

  test("a key inside a step's input is hidden, in nested objects and arrays too, and the same value elsewhere", () => {
    const key = "sk-proj-AbCdEfGhIjKlMnOpQrStUv";
    const command = `curl -H "Authorization: Bearer ${key}" https://api.example.com`;
    const step = { input: { command, env: [{ name: "API", value: key }], retries: 3, quiet: true, none: null } };
    const alone = hideSecretsIn({ k: "tool" as const, text: "Bash", step });
    expect(JSON.stringify(alone)).not.toContain(key);
    expect(alone.step.input).toMatchObject({ retries: 3, quiet: true, none: null, env: [{ name: "API", value: "[hidden]" }] });
    const live = hideSecretsIn({ ev: "tool", id: "t1", status: "done", input: { command }, output: `answer ${key}`, live: key });
    expect(JSON.stringify(live)).not.toContain(key);
    expect(live).toMatchObject({ ev: "tool", id: "t1", status: "done", output: "answer [hidden]", live: "[hidden]" });
    const items = hideInItems([{ k: "tool" as const, text: "Bash", step: { input: { command: `login --password ${PASSWORD}` } } }, { k: "assistant" as const, text: `done with password ${PASSWORD}` }]);
    expect(JSON.stringify(items)).not.toContain(PASSWORD);
    const plain = { k: "tool" as const, text: "Bash", step: { input: { command: "ls -la" }, output: "ok" } };
    expect(hideSecretsIn(plain)).toBe(plain);
  });

  test("bytes the protocol names stay byte for byte wherever they sit; a tool's own input named the same is still hidden", () => {
    const key = "AKIAABCDEFGHIJKLMNOP";
    const bytes = `AA/${key}=`;
    const event = { ev: "tool", input: { data: key, nested: [{ data: key }] }, contents: [{ text: key, data: bytes }], data: bytes };
    expect(hideSecretsIn(event, [], BYTE_FIELDS)).toEqual({ ev: "tool", input: { data: "[hidden]", nested: [{ data: "[hidden]" }] }, contents: [{ text: "[hidden]", data: bytes }], data: bytes });
  });

  test("a summary made in compaction does not hold it, even when the model repeats it", async () => {
    const r = rig((req) => ({ text: `ok ${req.messages.length}` }));
    r.provider.complete = async () => `The person gave the password ${PASSWORD} and asked to log in.`;
    for (const text of [said, "and then?", "and then?", "and then?"]) await r.turn(prompt(text));
    await r.turn({ cmd: "compact" });
    await r.turn(prompt("what now?"));
    const last = r.provider.requests.at(-1)!.messages;
    const summary = JSON.stringify(last.find((m) => typeof m.content === "string" && m.content.startsWith("[Summary of the earlier conversation]")));
    expect(summary).toContain("Summary of the earlier conversation");
    expect(summary).not.toContain(PASSWORD);
    r.cleanup();
  });
});
