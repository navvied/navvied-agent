import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { KEPT_HERE_SAID } from "@navvied/protocol";
import { createHub } from "../src/commands/hub.ts";
import { configPath, devicesPath } from "../src/config.ts";
import { DeviceStore } from "../src/devices.ts";
import { endHub, fakeIO, remove, startMockModel, tempDir, until } from "./helpers.ts";

let mock: ReturnType<typeof startMockModel>;
const dirs: string[] = [];
beforeAll(() => { mock = startMockModel(); });
afterAll(() => { mock.stop(); dirs.forEach(remove); });

type Ev = { ev: string; msg?: string; said?: string; kind?: string; items?: { name: string; addedBy?: string }[] };

describe("a device of the account works with Your model like the computer itself", () => {
  test("it saves a model provider, the computer is told which device did, and the record names it", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const devices = new DeviceStore(devicesPath(env));
    devices.add({ id: "phone-1", kind: "relay", label: "Phone", publicKey: "phone-public-key", createdAt: Date.now() });
    const grant = devices.grant("phone-1");
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false, devices });
    const atHome: Ev[] = [], onPhone: Ev[] = [];
    hub.attach({ owner: true, send: (line) => { atHome.push(JSON.parse(String(line))); } }, 0);
    const phone = hub.attach({ leaves: true, grant, send: (line) => { onPhone.push(JSON.parse(String(line))); } }, 0);
    phone.command(JSON.stringify({ cmd: "endpoint.save", name: "Raphael", baseUrl: "http://127.0.0.1:4000/v1", api: "chat", models: [{ id: "raphael" }] }));
    await until(() => onPhone.some((e) => e.ev === "endpoints" && e.items?.some((x) => x.name === "Raphael")) || onPhone.some((e) => e.ev === "error"));
    expect(onPhone.filter((e) => e.ev === "error").map((e) => e.msg)).not.toContain(KEPT_HERE_SAID);
    expect(onPhone.find((e) => e.ev === "endpoints")!.items!.find((x) => x.name === "Raphael")!.addedBy).toBe("Phone");
    expect(atHome.some((e) => e.ev === "computer.notice" && /saved the model provider "Raphael"/.test(e.said ?? ""))).toBe(true);
    expect(readFileSync(configPath(env), "utf8")).toContain('"addedBy": "Phone"');
    await endHub(hub);
  });

  test("it still may not let new devices in: that is decided at the computer", async () => {
    const state = tempDir(), work = tempDir();
    dirs.push(state, work);
    const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: state, NAVVIED_BASE_URL: mock.url, NAVVIED_MODEL: "mock-model", NAVVIED_WINDOW: "100000" };
    const devices = new DeviceStore(devicesPath(env));
    devices.add({ id: "phone-1", kind: "relay", label: "Phone", publicKey: "phone-public-key", createdAt: Date.now() });
    const grant = devices.grant("phone-1");
    const hub = createHub({ json: false, yes: false, thinking: false, cwd: work } as never, fakeIO({ env }).io, { watch: false, devices });
    const onPhone: Ev[] = [];
    const phone = hub.attach({ leaves: true, grant, send: (line) => { onPhone.push(JSON.parse(String(line))); } }, 0);
    phone.command(JSON.stringify({ cmd: "device.answer", id: "someone", choice: "always" }));
    await until(() => onPhone.some((e) => e.ev === "error"));
    expect(onPhone.find((e) => e.ev === "error")!.msg).toBe(KEPT_HERE_SAID);
    await endHub(hub);
  });
});
