import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createHub } from "../src/commands/hub.ts";
import { fakeIO, remove, tempDir, until } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => { dirs.forEach(remove); });

type Ev = { ev: string; msg?: string };

describe("a command whose work fails after it was taken", () => {
  for (const [what, command, breaksAt] of [
    ["a page's command that answers later", { cmd: "plugin.install", from: "/no/such/folder" }, "plugin.install"],
    ["a command of the hub itself", { cmd: "computer.state" }, "computer.state"],
  ] as const) {
    test(`${what} is logged once and answered in a few plain words`, async () => {
      const state = tempDir(), work = tempDir();
      dirs.push(state, work);
      const env = { HOME: state, XDG_STATE_HOME: state, XDG_CONFIG_HOME: join(state, "config") };
      const logged: string[] = [], heard: Ev[] = [];
      const io = fakeIO({ env }).io;
      const hub = createHub({ json: false, yes: false, thinking: false, cwd: work }, { ...io, stderr: { write: (line: string) => { logged.push(line); return true; } } } as never, { watch: false });
      const window = hub.attach({ owner: true, send: (line) => {
        const event = JSON.parse(String(line)) as Ev;
        if (event.ev === breaksAt) throw new Error("DETAIL-ONLY-FOR-THE-LOG");
        heard.push(event);
      } }, 0);
      try {
        window.command(JSON.stringify(command));
        await until(() => heard.some((e) => e.ev === "error"));
        const said = heard.filter((e) => e.ev === "error").map((e) => /^Something went wrong \(reference ([0-9a-f]{8})\)\.$/.exec(e.msg ?? "")?.[1]);
        const kept = logged.filter((line) => line.includes("DETAIL-ONLY-FOR-THE-LOG"));
        expect([said.length, kept.length]).toEqual([1, 1]);
        expect(kept[0]).toStartWith(`error ${said[0]}: `);
      } finally { await hub.stop(); }
    });
  }
});
