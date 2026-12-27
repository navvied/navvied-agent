import { expect, test } from "bun:test";
import { hideInItems, hideSecrets, secretsIn } from "../src/redact.ts";

const KEY = "sk-abcdefghijklmnopqrstuvwxyz0123456789";

test("the mark that stands for a hidden secret is never taken for a secret itself, so hiding twice changes nothing", () => {
  const once = hideSecrets(`my key is ${KEY}\nTOKEN=${KEY}\nmy password is Zx9!kQ7mPw2.`);
  expect(once).toBe("my key is [hidden]\nTOKEN=[hidden]\nmy password is [hidden]");
  expect(secretsIn(once)).toEqual([]);
  expect(hideSecrets(once)).toBe(once);
  const items = hideInItems([{ k: "user" as const, text: `token is ${KEY}` }, { k: "tool" as const, text: "Bash", step: { input: { command: `export API_KEY=${KEY}` }, output: "key is [hidden] here" } }]);
  expect(hideInItems(items)).toEqual(items);
});
