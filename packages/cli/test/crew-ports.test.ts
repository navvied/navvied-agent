import { describe, expect, test } from "bun:test";
import type { EngineEvent } from "@navvied/protocol";
import { awayPorts, type RemotePorts } from "../src/crew-ports.ts";

type Talked = { send: object[]; until: (e: Record<string, unknown>) => unknown; signal?: AbortSignal; end: () => void };

function remote() {
  const talks: Talked[] = [];
  const p: RemotePorts = {
    computers: async () => [{ id: "b", name: "Computer B" } as never],
    talk: (_computer, send, until, _ms, signal) => new Promise((resolve) => {
      const t: Talked = { send, until: until as Talked["until"], ...(signal ? { signal } : {}), end: () => resolve({ ok: false, msg: "no-answer" }) };
      signal?.addEventListener("abort", () => resolve({ ok: true }), { once: true });
      talks.push(t);
    }),
    pause: async () => undefined,
  };
  return { p, talks };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("following a computer of the account", () => {
  test("every pushed event of the kind reaches the screen until it stops following, and the link is closed", async () => {
    const { p, talks } = remote();
    const [port] = await awayPorts(p);
    const seen: EngineEvent[] = [];
    const stop = port!.follow!("agents.feed", { cmd: "agents.feed" }, (e) => seen.push(e));
    await settle();
    expect(talks.map((t) => t.send)).toEqual([[{ cmd: "agents.feed" }]]);
    expect(talks[0]!.until({ ev: "agents.feed", items: [] })).toBeUndefined();
    talks[0]!.until({ ev: "notice", msg: "x" });
    talks[0]!.until({ ev: "agents.feed", items: [{ at: 1, from: "Ken", to: "you", kind: "answer" }], added: true });
    expect(seen.map((e) => (e as { added?: true }).added ?? false)).toEqual([false, true]);
    stop();
    expect(talks[0]!.signal!.aborted).toBe(true);
    await settle();
    expect(talks).toHaveLength(1);
  });

  test("a link that ends on its own is opened again, and asks for the whole list again", async () => {
    const { p, talks } = remote();
    const [port] = await awayPorts(p);
    const stop = port!.follow!("team.conversation", { cmd: "team.conversation", team: "web" }, () => undefined);
    await settle();
    talks[0]!.end();
    await settle(); await settle();
    expect(talks.map((t) => t.send)).toEqual([[{ cmd: "team.conversation", team: "web" }], [{ cmd: "team.conversation", team: "web" }]]);
    stop();
  });
});
