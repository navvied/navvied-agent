import { describe, expect, test } from "bun:test";
import type { EngineEvent } from "@navvied/protocol";
import { HubLink } from "../src/providers/link.ts";
import { computer, lists } from "./providers-helpers.ts";

const setup = () => {
  const sent: object[] = [], replies: ((e: EngineEvent) => void)[] = [], shown: EngineEvent[] = [];
  return { link: new HubLink((cmd, reply) => { sent.push(cmd); replies.push(reply); }, (e) => shown.push(e)), sent, replies, shown };
};

describe("the link between a screen and the hub", () => {
  test("a command is answered by the next event of its name", async () => {
    const { link, sent } = setup();
    const answer = link.call("providers", { cmd: "providers" });
    expect(sent).toEqual([{ cmd: "providers" }]);
    expect(link.onEvent({ ev: "providers", items: [] })).toBe(true);
    expect(await answer).toEqual({ ev: "providers", items: [] });
  });
  test("an error answers the oldest command that waits, as a sentence, and the conversation does not repeat it", async () => {
    const { link } = setup();
    const first = link.call("providers", { cmd: "provider.save" });
    const second = link.call("endpoints", { cmd: "endpoints" });
    expect(link.onEvent({ ev: "error", msg: "No." })).toBe(true);
    expect(await first).toBe("No.");
    link.onEvent({ ev: "endpoints", items: [] });
    expect(await second).toEqual({ ev: "endpoints", items: [] });
  });
  test("a call that is never answered ends with a sentence, and a later answer is not taken for it", async () => {
    const sent: object[] = [];
    const link = new HubLink((cmd) => { sent.push(cmd); }, () => undefined, 20);
    expect(await link.call("providers", { cmd: "providers" })).toBe("No answer came back. Try again.");
    const next = link.call("providers", { cmd: "providers" });
    link.onEvent({ ev: "providers", items: [] });
    expect(await next).toEqual({ ev: "providers", items: [] });
  });
  test("a refusal in reply answers the command that sent it, not the oldest one, and is not said twice", async () => {
    const { link, replies, shown } = setup();
    const first = link.call("providers", { cmd: "providers" });
    const second = link.call("endpoints", { cmd: "endpoints" });
    replies[1]!({ ev: "error", msg: "No." });
    expect(await second).toBe("No.");
    expect(shown).toEqual([]);
    link.onEvent({ ev: "providers", items: [] });
    expect(await first).toEqual({ ev: "providers", items: [] });
  });
  test("a refusal of a command nobody waits for goes past the screens that wait", async () => {
    const { link, replies, shown } = setup();
    const waiting = link.call("providers", { cmd: "providers" });
    link.send({ cmd: "remove", id: "a" });
    replies[1]!({ ev: "error", msg: "Not removed." });
    expect(shown).toEqual([{ ev: "error", msg: "Not removed." }]);
    link.onEvent({ ev: "providers", items: [] });
    expect(await waiting).toEqual({ ev: "providers", items: [] });
  });
  test("any other reply to a command goes on as it came", () => {
    const { link, replies, shown } = setup();
    void link.call("providers", { cmd: "providers" });
    replies[0]!({ ev: "providers", items: [] });
    expect(shown).toEqual([{ ev: "providers", items: [] }]);
  });
  test("an error with no command waiting is the conversation's", () => {
    expect(setup().link.onEvent({ ev: "error", msg: "Boom." })).toBe(false);
  });
  test("events that belong to the screens are not shown in the conversation; the others are", () => {
    const { link } = setup();
    for (const e of [{ ev: "local.file", repo: "r", file: "f", state: "idle" }, { ev: "machine", os: "linux", arch: "x64", gpus: [], ramMb: 1 }, { ev: "endpoint.models", api: "chat", items: [] }, { ev: "provider.models", id: "x", models: [] }] as EngineEvent[]) expect(link.onEvent(e), e.ev).toBe(true);
    expect(link.onEvent({ ev: "done" } as EngineEvent)).toBe(false);
  });
  test("a watcher sees every event until it stops", () => {
    const { link } = setup();
    const seen: string[] = [];
    const off = link.watch((e) => seen.push(e.ev));
    link.onEvent({ ev: "local.file", repo: "r", file: "f", state: "done" });
    off();
    link.onEvent({ ev: "local.file", repo: "r", file: "f", state: "idle" });
    expect(seen).toEqual(["local.file"]);
  });
  test("a refused ask is over: the refusal is the conversation's, and a later event of that name runs nothing", () => {
    const { link, replies, shown } = setup();
    const ran: string[] = [];
    link.ask("forked", { cmd: "fork", id: "a" }, (e) => ran.push(e.id));
    replies[0]!({ ev: "error", msg: "Not saved." });
    expect(shown).toEqual([{ ev: "error", msg: "Not saved." }]);
    link.onEvent({ ev: "forked", id: "of-another-window", ok: true, newId: "b" });
    expect(ran).toEqual([]);
  });
});

describe("a screen that waits for the hub", () => {
  test("is not answered by the refusal of another command", async () => {
    let letGo = (): void => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    const c = computer((async () => { await held; return Response.json({ data: [{ id: "small" }] }); }) as unknown as typeof fetch);
    try {
      const waiting = c.link.call("endpoint.models", { cmd: "endpoint.models", baseUrl: "http://model.test/v1", api: "chat" });
      c.link.send({ cmd: "rename", id: "a", title: "x".repeat(201) });
      expect(c.events.filter((e) => e.ev === "error")).toHaveLength(1);
      letGo();
      expect(await waiting).toMatchObject({ ev: "endpoint.models" });
    } finally { await c.hub.stop(); }
  });
  test("still takes a refusal the hub tells every window, as that of removing a conversation it does not have", async () => {
    let letGo = (): void => {};
    const held = new Promise<void>((resolve) => { letGo = resolve; });
    const c = computer((async () => { await held; return Response.json({ data: [{ id: "small" }] }); }) as unknown as typeof fetch);
    try {
      const waiting = c.link.call("endpoint.models", { cmd: "endpoint.models", baseUrl: "http://model.test/v1", api: "chat" });
      c.link.send({ cmd: "remove", id: "not a conversation" });
      expect(await waiting).toBe("That conversation was not found.");
    } finally { letGo(); await c.hub.stop(); }
  });
  test("is answered by the refusal of its own command, also of one the hub cannot read", async () => {
    const c = computer(lists([]));
    try {
      expect(await c.link.call("endpoint.models", { cmd: "endpoint.models", baseUrl: "not an address", api: "chat" })).toStartWith("bad command:");
    } finally { await c.hub.stop(); }
  });
});
