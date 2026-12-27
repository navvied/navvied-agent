import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ACCOUNT_UNREACHED_SAID } from "@navvied/protocol";
import { addPeer } from "../src/a2a-admin.ts";
import { OWN_TOKEN_FILE_SAID, peerBook } from "../src/a2a-peers.ts";
import { writeAccount } from "../src/account.ts";
import { leaveAccount } from "../src/account-session.ts";
import { createHub } from "../src/commands/hub.ts";
import { accountPath, computerKeyPath, configPath, devicesPath } from "../src/config.ts";
import { DeviceStore } from "../src/devices.ts";
import { fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

const here = (): Record<string, string> => {
  const state = tempDir();
  dirs.push(state);
  return { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: join(state, "config"), NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
};
const ACCOUNT = { server: "https://account.example", token: "nv_test", email: "you@example.com" };

function signedInHub(answer: (method: string, path: string) => Response | Promise<Response>) {
  const env = here();
  writeAccount(accountPath(env), ACCOUNT);
  const base = fakeIO({ env });
  const calls: string[] = [];
  const io = { ...base.io, fetch: (async (url: string, init?: RequestInit) => { const path = new URL(url).pathname; calls.push(`${init?.method ?? "GET"} ${path}`); return answer(init?.method ?? "GET", path); }) as unknown as typeof fetch };
  const hub = createHub({ json: false, yes: false, thinking: false, cwd: tempDir() }, io, { watch: false });
  const got: { ev: string; msg?: string; count?: number }[] = [];
  hub.attach({ owner: true, send: (line) => { got.push(JSON.parse(String(line))); } }, 0);
  return { hub, got, calls, err: base.err };
}
const cloud = { conversations: [{ id: "cloud-1", title: "In the cloud", updated: 5, messages: 2, source: "hosted" }] };
const unreachable = (): never => { throw new TypeError("fetch failed"); };

describe("an account that cannot be reached is said, never answered as if there was nothing", () => {
  test("bringing conversations here, when the list cannot be had", async () => {
    const t = signedInHub(unreachable);
    t.hub.command(JSON.stringify({ cmd: "import" }), () => undefined);
    await until(() => t.got.some((e) => e.msg === ACCOUNT_UNREACHED_SAID));
    expect(t.got.filter((e) => e.ev === "imported")).toEqual([]);
    expect(t.err()).toContain("navvied: conversations could not be brought from the cloud: ");
    await t.hub.stop();
  });

  test("bringing conversations here, when the list comes but a conversation does not", async () => {
    const t = signedInHub((_method, path) => (path === "/api/account/conversations" ? Response.json(cloud) : unreachable()));
    t.hub.command(JSON.stringify({ cmd: "import" }), () => undefined);
    await until(() => t.got.some((e) => e.msg === ACCOUNT_UNREACHED_SAID));
    expect(t.got.filter((e) => e.ev === "imported")).toEqual([]);
    await t.hub.stop();
  });

  test("a deletion the server refuses is written down", async () => {
    const t = signedInHub((method, path) => (method === "DELETE" ? Response.json({ error: { message: "no" } }, { status: 500 }) : path === "/api/account/conversations" ? Response.json(cloud) : Response.json({})));
    t.hub.command(JSON.stringify({ cmd: "remove", id: "cloud-1" }), () => undefined);
    await until(() => t.err().includes("navvied: the conversation could not be deleted from the account: no"));
    await t.hub.stop();
  });

  test("a sign-out the server was not told of is written down, and this computer is still signed out", async () => {
    const env = here();
    writeAccount(accountPath(env), ACCOUNT);
    const lines: string[] = [];
    await leaveAccount((async () => unreachable()) as unknown as typeof fetch, ACCOUNT, { account: accountPath(env), models: join(dirname(accountPath(env)), "hosted.json"), log: (line) => lines.push(line) });
    expect(lines[0]).toStartWith("navvied: the server was not told of the sign-out: ");
    expect(existsSync(accountPath(env))).toBe(false);
  });

  test("a device list that cannot be read when the old secrets are looked for is warned about", async () => {
    const env = here();
    mkdirSync(devicesPath(env), { recursive: true });
    const warned: string[] = [];
    const hear = (warning: Error): void => { warned.push(warning.message); };
    process.on("warning", hear);
    try {
      new DeviceStore(devicesPath(env)).eraseSharedSecrets();
      await until(() => warned.some((w) => w.startsWith("the device list could not be read to look for shared secrets")));
    } finally { process.off("warning", hear); }
  });

  test("none of the files that talk to the account or keep the devices swallows a failure with an empty handler", () => {
    for (const file of ["commands/hub.ts", "account-client.ts", "devices.ts"]) {
      const source = readFileSync(resolve(import.meta.dir, "../src", file), "utf8");
      expect([file, source.match(/catch\s*(\([^)]*\))?\s*\{\s*\}|\.catch\(\(\)\s*=>\s*(undefined|\{\s*\})\)/g) ?? []]).toEqual([file, file === "account-client.ts" ? [".catch(() => undefined)"] : []]);
    }
  });
});

describe("an agent's token file is never one of navvied's own files, whoever names it", () => {
  const own = (env: Record<string, string>): [string, string][] => {
    writeAccount(accountPath(env), ACCOUNT);
    mkdirSync(dirname(configPath(env)), { recursive: true });
    writeFileSync(configPath(env), JSON.stringify({ models: {} }));
    mkdirSync(dirname(computerKeyPath(env)), { recursive: true });
    writeFileSync(computerKeyPath(env), "{}");
    return [["the account", accountPath(env)], ["the computer's key", computerKeyPath(env)], ["the configuration", configPath(env)]];
  };

  test("adding an agent with such a file is refused, through a link to it too, and nothing is saved", () => {
    const env = here();
    const link = join(env.HOME!, "innocent.token");
    const files = own(env);
    symlinkSync(accountPath(env), link);
    for (const [, tokenFile] of [...files, ["a link", link] as const]) expect(addPeer({ env }, { name: "x", url: "https://agent.example", tokenFile })).toEqual({ ok: false, error: OWN_TOKEN_FILE_SAID });
    expect(readFileSync(configPath(env), "utf8")).not.toContain("agent.example");
    const apart = join(tempDir(), "agent.token");
    writeFileSync(apart, "fine");
    expect(addPeer({ env }, { name: "x", url: "https://agent.example", tokenFile: apart })).toEqual({ ok: true, value: null });
  });

  test("with settings kept elsewhere, a token file in that folder is the person's own and is refused, by hand too", async () => {
    const env = here(), folder = tempDir(), flag = join(folder, "settings.json"), tokenFile = join(folder, "agent.token");
    writeFileSync(flag, JSON.stringify({ models: {} }));
    writeFileSync(tokenFile, "secret");
    expect(addPeer({ env, flag }, { name: "x", url: "https://agent.example", tokenFile })).toEqual({ ok: false, error: OWN_TOKEN_FILE_SAID });
    expect(readFileSync(flag, "utf8")).not.toContain("agent.example");
    let sent = 0;
    const book = peerBook({ x: { url: "https://agent.example", tokenFile } }, env, (async () => { sent++; return Response.json({}); }) as unknown as typeof fetch, undefined, flag);
    await expect(book.ask("x", "hello", undefined as never, new AbortController().signal)).rejects.toThrow();
    expect(sent).toBe(0);
  });

  test("an agent written into the configuration by hand with such a file is never sent anything", async () => {
    const env = here();
    for (const [what, tokenFile] of own(env)) {
      let sent = 0;
      const book = peerBook({ x: { url: "https://agent.example", tokenFile } }, env, (async () => { sent++; return Response.json({}); }) as unknown as typeof fetch);
      await expect(book.ask("x", "hello", undefined as never, new AbortController().signal)).rejects.toThrow();
      expect([what, sent]).toEqual([what, 0]);
    }
  });
});
