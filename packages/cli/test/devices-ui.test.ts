import { NOT_ALLOWED_CODE, NOT_ALLOWED_HERE, linkedDeviceName } from "@navvied/protocol";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "bun:test";
import { ACCOUNT_REMOVAL_NOTE, NO_DEVICES, deviceSaid, newDeviceSaid } from "@navvied/protocol";
import type { DeviceDirectory, KnownDevice } from "../src/device-list.ts";
import { showDevices } from "../src/devices-ui.ts";
import type { Choice } from "../src/io.ts";
import { fakeIO } from "./helpers.ts";

const NOW = Date.UTC(2026, 10, 28);
const DEVICES: KnownDevice[] = [
  { id: "old", name: "https://navvied.com", via: "website", added: NOW - 100 },
  { id: "account:k", name: "", via: "account" },
  { id: "new", name: "Ana's phone", via: "link", added: NOW - 200, used: NOW },
];

function screen(answers: number[], devices = DEVICES) {
  const removed: string[] = [], said: string[] = [], asked: { title: string; labels: string[] }[] = [];
  const io = { ...fakeIO({ env: {} }).io, choose: async (title: string, items: readonly Choice[]) => { asked.push({ title, labels: items.map((i) => i.label) }); return answers.shift(); } };
  const directory = { list: () => [...devices], remove: (id: string) => { removed.push(id); return true; } } as unknown as DeviceDirectory;
  return { removed, said, asked, run: () => showDevices(io as never, directory, (t) => said.push(t)) };
}

describe("the devices screen of the terminal", () => {
  test("lists the newest use first, asks before removing, and removes only what was chosen", async () => {
    const s = screen([0, 0]);
    await s.run();
    expect(s.asked[0]).toEqual({ title: "Devices that can use your computer", labels: ["Ana's phone", "https://navvied.com", "Unnamed device"] });
    expect(s.asked[1]!.title).toBe("Remove Ana's phone?");
    expect(s.removed).toEqual(["new"]);
  });
  test("a device of the account is not removed here: the person is told where", async () => {
    const s = screen([2]);
    await s.run();
    expect([s.removed, s.said]).toEqual([[], [ACCOUNT_REMOVAL_NOTE]]);
  });
  test("with no device it says so, and the words say how each came", async () => {
    const s = screen([], []);
    await s.run();
    expect(s.said).toEqual([NO_DEVICES]);
    expect(deviceSaid({ via: "link" })).toBe("Added with a link");
    expect(newDeviceSaid({ name: "  ", via: "account" })).toBe("Unnamed device is signed in to your account.");
  });
});

describe("the words of a refusal and of a linked device", () => {
  test("are written once, in the protocol's device words, and the terminal's code spells none of them", () => {
    const source = (file: string): string => readFileSync(resolve(import.meta.dir, "../src", file), "utf8");
    const spelled = [NOT_ALLOWED_HERE, "It was not allowed on the computer.", "`Device ${"];
    expect(["relay-link.ts", "relay-host.ts", "commands/chat.ts"].flatMap((file) => spelled.filter((words) => source(file).includes(words)).map((words) => `${file}: ${words}`))).toEqual([]);
    expect([NOT_ALLOWED_CODE, NOT_ALLOWED_HERE, linkedDeviceName(3)]).toEqual(["not-allowed", "It was not allowed on your computer.", "Device 3"]);
  });
});
