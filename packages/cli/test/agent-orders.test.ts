import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DESK_WORDS, atClock } from "../src/desk-words.ts";
import { HOOK_MS } from "../../protocol/test/support/cleanup.ts";
import { Computer, pair, place, removePlaces, settled } from "./desk-rig.ts";

afterAll(removePlaces, HOOK_MS);

const OLDER = "Lap has an older navvied that cannot do this. Update navvied on Lap.";
const three = (): Computer => new Computer("Desk", ["Ann", "Bob", "Cid"]);
const open = (c: Computer): string[] => c.desk.view().items.map((a) => `${a.name}: ${a.doing ?? (a.busy ? "working" : "-")}`);

describe("an answer goes out when the work is done, not when a turn ends", () => {
  test("an agent that hands on part of its work answers once, after the part is back, with all it said", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "The page is built, Cid draws the logo.");
    expect(c.texts("Ann")).toEqual([]);
    expect(open(c)).toEqual(["Ann: waits for Bob", "Bob: waits for Cid", "Cid: working"]);
    c.end("Cid", "logo.png");
    expect(c.texts("Bob").at(-1)).toBe("logo.png");
    c.end("Bob", "The logo is in.");
    expect(c.texts("Ann")).toEqual(["The page is built, Cid draws the logo.\n\nThe logo is in."]);
    expect(open(c)).toEqual(["Ann: working", "Bob: -", "Cid: -"]);
  });

  test("the person's talk with it in between is never sent as the answer", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "");
    c.personWrites("Bob");
    c.end("Bob", "my bank pin is 1234");
    expect(c.texts("Ann")).toEqual([]);
    c.end("Cid", "logo.png");
    c.end("Bob", "All built.");
    expect(c.texts("Ann")).toEqual(["All built."]);
  });

  test("a helper of its own that still works holds the answer; one that worked before does not", () => {
    const c = three();
    c.helpersOf("Bob", ["helper1"]);
    c.message("Ann", "Bob", "count the files");
    c.helpersOf("Bob", ["helper1", "helper2"]);
    c.end("Bob", "A helper counts.");
    expect(c.texts("Ann")).toEqual([]);
    c.helpersOf("Bob", ["helper1"]);
    c.personWrites("Bob");
    c.end("Bob", "42 files, and your pin is 1234");
    expect([c.texts("Ann"), c.texts("Bob").at(-1)]).toEqual([[], DESK_WORDS.answerNow]);
    c.end("Bob", "42 files");
    expect(c.texts("Ann")).toEqual(["A helper counts.\n\n42 files"]);
  });

  test("a command that still ran when it answered gives the asker its outcome once it ends, once", () => {
    const c = three();
    c.commands.set("Bob", 1);
    c.message("Ann", "Bob", "build the app");
    c.end("Bob", "The build runs.");
    c.end("Ann", "Bob builds it.");
    c.desk.commandEnded(c.idOf("Bob"), "The build failed: 2 errors.");
    c.desk.commandEnded(c.idOf("Bob"), "again");
    expect(c.texts("Ann")).toEqual(["The build runs.", DESK_WORDS.afterTheAnswer("The build failed: 2 errors.")]);
    c.end("Ann", "ok");
    expect(c.texts("Bob")).toHaveLength(1);
  });

  test("a restart in the middle keeps the order open: nothing is started again, and the answer still comes", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "The page is built.");
    c.desk.stopAll();
    const next = new Computer("Desk", ["Ann", "Bob", "Cid"], c.dir);
    next.desk.resume();
    expect(next.texts("Bob")).toEqual([]);
    expect(next.texts("Cid")[0]).toContain("draw the logo");
    next.end("Cid", "logo.png");
    next.end("Bob", "The logo is in.");
    expect(next.texts("Ann")).toEqual(["The page is built.\n\nThe logo is in."]);
  });

  test("a crash while the part's answer was being read loses nothing", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "The page is built.");
    c.end("Cid", "logo.png");
    const next = new Computer("Desk", ["Ann", "Bob", "Cid"], c.dir);
    next.desk.resume();
    expect(next.texts("Bob")[0]).toContain("logo.png");
    next.end("Bob", "The logo is in.");
    expect(next.texts("Ann")).toEqual(["The page is built.\n\nThe logo is in."]);
  });
});

describe("who an agent can ask when the person is not here", () => {
  test("is the one it works for now, not one whose answer it reads, and nobody in the person's own turn", () => {
    const c = three(), asker = (name: string): string | undefined => c.desk.controlFor({ id: c.idOf(name), person: false }).asker!();
    c.message("Ann", "Bob", "build the page");
    expect([asker("Bob"), asker("Ann")]).toEqual(["Ann", undefined]);
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "");
    c.end("Cid", "logo.png");
    expect(asker("Bob")).toBe("Ann");
    c.end("Bob", "built");
    c.personWrites("Bob");
    expect(asker("Bob")).toBeUndefined();
  });
});

describe("a question back", () => {
  test("stays inside the order: the asker answers it, and the result still arrives", () => {
    const c = three();
    c.message("Ann", "Bob", "fix the footer");
    expect(c.message("Bob", "Ann", "Which footer? There are two.")).toBe(DESK_WORDS.askedInside("Ann"));
    c.end("Bob", "I wait for Ann.");
    expect([c.texts("Ann"), c.kinds("Ann")]).toEqual([["Which footer? There are two."], ["message"]]);
    expect(c.handed.at(-1)!.note).toBeUndefined();
    c.end("Ann", "The blue one.");
    expect(c.texts("Bob").at(-1)).toBe("The blue one.");
    c.end("Bob", "Footer fixed.");
    expect(c.texts("Ann").at(-1)).toBe("I wait for Ann.\n\nFooter fixed.");
  });

  for (const [script, words] of [["Arabic", "أي تذييل؟"], ["Chinese", "哪个页脚？"], ["Greek", "Ποιο υποσέλιδο\u037e"]] as const) test(`is known by its mark in ${script}`, () => {
    const c = three();
    c.message("Ann", "Bob", "fix the footer");
    expect(c.message("Bob", "Ann", words)).toBe(DESK_WORDS.askedInside("Ann"));
  });

  test("an address with a question mark in it is no question", () => {
    const c = three();
    c.message("Ann", "Bob", "where is it");
    expect(c.message("Bob", "Ann", "It is at https://example.com/a?b=1")).toBe(DESK_WORDS.keptAsAnswer("Ann"));
  });

  test("works between two computers", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]);
    await here.actAway("Ann", { action: "message", to: "Bob", text: "fix the footer" });
    await lap.actAway("Bob", { action: "message", to: "Ann on Desk", text: "Which one?" });
    lap.end("Bob", "");
    await settled();
    expect(here.texts("Ann")).toEqual(["Which one?"]);
    here.end("Ann", "The blue one.");
    await settled();
    expect(lap.texts("Bob").at(-1)).toBe("The blue one.");
    lap.end("Bob", "Footer fixed.");
    await settled();
    expect(here.texts("Ann").at(-1)).toBe("Footer fixed.");
  });
});

describe("Stop reaches what was handed on, and only that", () => {
  test("the orders of the stopped request end, theirs too; what was given for an earlier request goes on and its answer still comes", () => {
    const c = new Computer("Desk", ["Ann", "Bob", "Cid", "Dan"]);
    c.personWrites("Ann");
    c.message("Ann", "Dan", "count the files");
    c.end("Ann", "Dan counts.");
    c.personWrites("Ann");
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Ann", "stopped", { stopped: true });
    expect(c.cancelled.map((x) => [x.name, x.by])).toEqual([["Cid", { name: "Bob" }], ["Bob", { name: "Ann" }]]);
    c.end("Cid", "half a logo", { stopped: true });
    c.end("Bob", "half a page", { stopped: true });
    expect([c.texts("Ann"), c.texts("Bob")]).toEqual([[], ["build the page"]]);
    expect(open(c)).toEqual(["Ann: waits for Dan", "Bob: -", "Cid: -", "Dan: working"]);
    c.end("Dan", "42 files");
    expect(c.texts("Ann")).toEqual(["42 files"]);
  });

  test("an agent that also works for someone else is told not to go on with it, and answers the other", () => {
    const c = three();
    c.message("Cid", "Bob", "check the links");
    c.message("Ann", "Bob", "build the page");
    c.step("Bob");
    expect(c.act("Ann", { action: "withdraw", to: "Bob" })).toBe(DESK_WORDS.tookBack("Bob", 1));
    expect(c.cancelled).toEqual([]);
    expect(c.texts("Bob").at(-1)).toBe(DESK_WORDS.takenBack("Ann", "build the page"));
    c.step("Bob");
    c.end("Bob", "The links are fine.");
    expect([c.texts("Ann"), c.texts("Cid")]).toEqual([[], ["The links are fine."]]);
  });

  test("one not read yet is taken off, and the agent never sees it", () => {
    const c = three();
    c.message("Cid", "Bob", "check the links");
    c.message("Ann", "Bob", "build the page");
    c.act("Ann", { action: "withdraw", to: "Bob" });
    expect(c.unsent).toEqual([c.handed[1]!.qid]);
    expect(c.act("Ann", { action: "withdraw", to: "Bob" })).toBe(DESK_WORDS.noOrder("Bob"));
    c.end("Bob", "fine");
    expect(c.texts("Ann")).toEqual([]);
  });

  test("reaches another computer, and an older one that cannot take it back sends an answer that is not delivered", async () => {
    const [here, lap] = pair(["Ann"], ["Bob", "Cid"]);
    here.personWrites("Ann");
    await here.actAway("Ann", { action: "message", to: "Bob", text: "build the page" });
    lap.message("Bob", "Cid", "draw the logo");
    here.end("Ann", "", { stopped: true });
    await settled();
    expect(lap.cancelled.map((x) => x.name)).toEqual(["Cid", "Bob"]);
    lap.end("Bob", "half", { stopped: true });
    await settled();
    expect(here.texts("Ann")).toEqual([]);
  });

  test("an answer that was waiting to be read when the person stopped starts nothing; it is read with the next message", () => {
    const c = three();
    c.personWrites("Ann");
    c.message("Ann", "Bob", "build the page");
    c.end("Bob", "The page is built.");
    c.end("Ann", "", { stopped: true });
    expect(c.isAtWork("Ann")).toBe(false);
    c.personWrites("Ann");
    expect([c.kinds("Ann").at(-1), c.texts("Ann").at(-1)]).toEqual(["answer", "The page is built."]);
  });

  test("a stopped agent that waited for a part is not started again by its answer, and who asked is told", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "The frame is done.", { stopped: true });
    expect(c.texts("Ann")).toEqual([DESK_WORDS.stopped("person", "The frame is done.")]);
    c.end("Cid", "logo.png", { stopped: true });
    expect(c.isAtWork("Bob")).toBe(false);
    expect(c.texts("Bob")).toHaveLength(1);
  });

  test("turning an agent off ends its orders, tells who waits, and starts nothing again but what the person gave it", () => {
    const c = three();
    c.message("Ann", "Bob", "build the page");
    c.message("Bob", "Cid", "draw the logo");
    c.end("Bob", "The frame is done.");
    c.desk.screenStop(c.idOf("Bob"), "agent");
    expect(c.texts("Ann")).toEqual([`The frame is done.\n\n${DESK_WORDS.stopped("person", "")}`]);
    expect(c.cancelled.map((x) => x.name)).toEqual(["Cid"]);
    c.message("Cid", "Bob", "hello");
    expect(c.texts("Bob").slice(1)).toEqual(["hello"]);
  });
});

describe("an agent that is gone", () => {
  test("tells whoever waits for it, here and on another computer, and its own orders end", async () => {
    const [here, lap] = pair(["Ann", "Bob"], ["Cid"]);
    here.message("Ann", "Bob", "build the page");
    await lap.actAway("Cid", { action: "message", to: "Bob", text: "check the links" });
    here.conversations.splice(1, 1);
    here.desk.conversationsChanged();
    here.desk.conversationRemoved(here.idOf("Bob"));
    await settled();
    expect(here.texts("Ann")).toEqual([DESK_WORDS.gone]);
    expect(lap.texts("Cid")).toEqual([DESK_WORDS.gone]);
    expect(open(here)).toEqual(["Ann: working"]);
  });
});

describe("what another agent is doing", () => {
  test("an approval or a question it waits with is in the list and told once to who asked; the answer follows", () => {
    const c = three();
    c.message("Ann", "Bob", "clean the folder");
    c.end("Ann", "Bob cleans it.");
    c.desk.waitsForPerson(c.idOf("Bob"), "approval", "Run rm -r build");
    c.desk.waitsForPerson(c.idOf("Bob"), "approval", "Run rm -r dist");
    expect(open(c)[1]).toBe("Bob: waits for the person's approval");
    expect(c.texts("Ann")).toEqual([DESK_WORDS.waitsForPerson("approval", "Run rm -r build")]);
    c.end("Ann", "Bob asks for your approval.");
    expect(c.texts("Bob")).toHaveLength(1);
    expect(c.message("Cid", "Bob", "hello")).toBe("Sent to Bob. It waits for the person's approval.");
    c.desk.waitsForPerson(c.idOf("Bob"), undefined);
    c.end("Bob", "Clean.");
    expect(c.texts("Ann").at(-1)).toBe("Clean.");
  });

  test("a person who looks at that conversation sees the approval there, so nobody is told", () => {
    const c = three();
    c.message("Ann", "Bob", "clean the folder");
    c.desk.waitsForPerson(c.idOf("Bob"), "approval", "Run rm -r build", true);
    expect(c.texts("Ann")).toEqual([]);
  });

  test("is known on the other computer too", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]);
    await here.actAway("Ann", { action: "message", to: "Bob", text: "clean the folder" });
    lap.desk.waitsForPerson(lap.idOf("Bob"), "question", "Which folder?");
    await settled();
    expect(here.texts("Ann")).toEqual([DESK_WORDS.waitsForPerson("question", "Which folder?")]);
    expect(await here.actAway("Ann", { action: "list" })).toContain("Bob on Lap: waits for the person's answer");
  });

  test("a limit is shown with its end", async () => {
    const c = three(), until = Date.parse("2026-12-30T15:00:00Z");
    c.desk.limited(c.idOf("Bob"), until);
    expect(await c.actAway("Ann", { action: "list" })).toContain(`Bob on Desk: waits for the end of its model's limit, ${atClock(until)}`);
    c.desk.limited(c.idOf("Bob"), undefined);
    expect(await c.actAway("Ann", { action: "list" })).toContain("Bob on Desk: asleep, a message wakes it");
  });

  test("being told once it is free: at once when it is, else when its work ends, also from another computer", async () => {
    const [here, lap] = pair(["Ann", "Cid"], ["Bob"]);
    expect(here.act("Ann", { action: "watch", to: "Cid" })).toBe("Cid is free now.");
    here.message("Ann", "Cid", "count");
    expect(here.act("Ann", { action: "watch", to: "Cid" })).toBe(DESK_WORDS.toldWhenFree("Cid", "is working"));
    here.end("Cid", "42");
    expect(here.texts("Ann")).toEqual(["42", "I am free now."]);
    lap.personWrites("Bob");
    await here.actAway("Cid", { action: "watch", to: "Bob on Lap" });
    await settled();
    expect(here.texts("Cid")).toEqual(["count"]);
    lap.end("Bob", "done");
    await settled();
    expect(here.texts("Cid").at(-1)).toBe("I am free now.");
  });
});

describe("an agent that takes itself for another", () => {
  test("is shown which line is its own, and what it sends itself is not sent but said who gets its closing words", () => {
    const c = three();
    c.message("Ann", "Bob", "build it");
    expect(c.message("Bob", "Bob", "It is built.")).toBe(DESK_WORDS.toYourself("Bob", "Ann"));
    expect(c.message("Bob", "Bob (you): working", "It is built.")).toBe(DESK_WORDS.toYourself("Bob", "Ann"));
    c.end("Bob", "It is built.");
    expect([c.texts("Bob").length, c.texts("Ann")]).toEqual([1, ["It is built."]]);
  });
});

describe("names", () => {
  test("of any script, with commas and dots, reach the other agent as they are, and answer to the copied name", () => {
    const asker = "suruh Bob bikin file, terus…", c = new Computer("Desk", [asker, "小明"]);
    c.message(asker, "小明", "写一个文件");
    expect(c.handed[0]!.text).toContain(`from="${asker}"`);
    expect(c.message("小明", asker, "哪个文件？")).toBe(DESK_WORDS.askedInside(asker));
    c.end(asker, "a.txt");
    expect(c.handed.at(-1)!.text).toContain('kind="answer"');
    expect(c.handed[1]!.text).toContain('from="小明"');
  });

  test("a wrong name for the one who gave the work is answered with the right one", async () => {
    const c = three();
    c.message("Ann", "Bob", "build it");
    expect(await c.actAway("Bob", { action: "message", to: "the boss", text: "Which one?" })).toEndWith(DESK_WORDS.workOf("Ann"));
  });
});

describe("a note", () => {
  test("wakes nobody and is not answered: read at the next step of an agent at work, or with its next message", () => {
    const c = three();
    expect(c.act("Ann", { action: "note", to: "Bob", text: "the key moved" })).toBe(DESK_WORDS.noted("Bob"));
    expect([c.isAtWork("Bob"), c.texts("Bob")]).toEqual([false, []]);
    c.message("Cid", "Bob", "hello");
    expect([c.kinds("Bob"), c.texts("Bob")]).toEqual([["note", "message"], ["the key moved", "hello"]]);
    c.act("Ann", { action: "note", to: "Bob", text: "and the lock" });
    expect(c.texts("Bob").at(-1)).toBe("and the lock");
    c.step("Bob");
    c.end("Bob", "hi");
    expect([c.texts("Ann"), c.texts("Cid")]).toEqual([[], ["hi"]]);
  });

  test("is read in the person's own turn, after a restart too, and reaches another computer", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]);
    expect(await here.actAway("Ann", { action: "note", to: "Bob", text: "the key moved" })).toBe(DESK_WORDS.noted("Bob"));
    const next = new Computer("Lap", ["Bob"], lap.dir);
    next.desk.resume();
    expect(next.texts("Bob")).toEqual([]);
    next.personWrites("Bob");
    expect(next.texts("Bob")).toEqual(["the key moved"]);
  });

  test("an older navvied that does not know it says so", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]);
    lap.refuses = "agent.remote.action must be wake, stop, join, leave, tasks, take, update, state";
    expect(await here.actAway("Ann", { action: "note", to: "Bob on Lap", text: "x" })).toBe(OLDER);
  });
});

describe("several asked together", () => {
  test("give one joined answer, on this computer and another", async () => {
    const [here, lap] = pair(["Ann", "Bob"], ["Cid"]);
    expect(await here.actAway("Ann", { action: "message", to: "Bob, Cid", text: "status?" })).toBe("Sent to Bob.\nSent to Cid.");
    here.end("Ann", "asked");
    here.end("Bob", "green");
    expect(here.texts("Ann")).toEqual([]);
    lap.end("Cid", "red");
    await settled();
    expect(here.texts("Ann")).toEqual(["Bob:\ngreen\n\nCid on Lap:\nred"]);
    expect(here.handed.at(-1)!.from).toMatchObject({ agent: here.idOf("Bob"), caps: [`away:Lap:${lap.idOf("Cid")}`] });
    here.end("Ann", "thanks");
    expect(open(here)).toEqual(["Ann: -", "Bob: -"]);
  });

  test("one that waits for the person does not hold the others: it is named as missing, and its answer follows", () => {
    const c = three();
    c.act("Ann", { action: "message", to: "Bob; Cid", text: "status?" });
    c.end("Bob", "green");
    c.desk.waitsForPerson(c.idOf("Cid"), "approval", "Run make");
    expect(c.texts("Ann")).toEqual([`Bob:\ngreen\n\n${DESK_WORDS.missing([{ name: "Cid", why: "waits for the person's approval" }])}`]);
    c.end("Ann", "ok");
    c.end("Cid", "red");
    expect(c.texts("Ann").at(-1)).toBe("red");
  });

  test("a team is asked without its sender, and one that is taken back or gone does not hold the rest", () => {
    const c = three();
    for (const [name, leader] of [["Ann", true], ["Bob", false], ["Cid", false]] as const) c.desk.save({ id: c.idOf(name), name, team: "web", leader });
    expect(c.message("Ann", "web", "status?")).toBe("Sent to the web team: Bob, Cid.");
    expect(c.texts("Ann")).toEqual([]);
    c.end("Bob", "green");
    c.act("Ann", { action: "withdraw", to: "Cid" });
    expect(c.texts("Ann")).toEqual(["Bob:\ngreen"]);
  });

  test("one unknown name is said, and the rest are asked and answer", async () => {
    const c = three();
    expect(await c.actAway("Ann", { action: "message", to: "Bob, Zed", text: "status?" })).toMatch(/^Sent to Bob\.\nThere is no agent or team called Zed\./);
    c.end("Bob", "green");
    expect(c.texts("Ann")).toEqual(["Bob:\ngreen"]);
  });
});

describe("a file that goes with a message", () => {
  const file = (): string => { const path = join(place(), "plan of the page.txt"); writeFileSync(path, "three columns"); return path; };

  test("is named by its path on the same computer", () => {
    const c = three(), path = file();
    c.act("Ann", { action: "message", to: "Bob", text: "build this", files: [path] });
    expect(c.texts("Bob")).toEqual([`build this\nFile: ${path}`]);
  });

  test("is carried to another computer, kept for its owner only, and named by its path there", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]), path = file();
    expect(await here.actAway("Ann", { action: "message", to: "Bob", text: "build this", files: [path, path] })).toBe("Sent to Bob.");
    const kept = [...lap.texts("Bob")[0]!.matchAll(/^File: (.+)$/gm)].map((m) => m[1]!);
    expect(new Set(kept).size).toBe(2);
    for (const at of kept) {
      expect([at.startsWith(join(lap.dir, "files", lap.idOf("Bob"))), readFileSync(at, "utf8")]).toEqual([true, "three columns"]);
      if (process.platform !== "win32") expect(statSync(at).mode & 0o777).toBe(0o600);
    }
  });

  test("that cannot be handed over holds the message back, and the sender is told", async () => {
    const [here, lap] = pair(["Ann"], ["Bob"]), path = file();
    await here.actAway("Ann", { action: "list" });
    lap.refuses = "agent.remote.action must be wake, stop, join, leave, tasks, take, update, state";
    expect(await here.actAway("Ann", { action: "message", to: "Bob on Lap", text: "build this", files: [path] })).toBe(DESK_WORDS.fileNotSent("plan of the page.txt", OLDER));
    expect([lap.texts("Bob"), open(here)]).toEqual([[], ["Ann: -"]]);
  });
});

describe("a circle", () => {
  test("is told to the one who closes it and to the one who has to answer, also over another computer; it then ends by itself", async () => {
    const [here, lap] = pair(["Ann", "Cid"], ["Bob"]);
    await here.actAway("Ann", { action: "message", to: "Bob", text: "build it" });
    here.end("Ann", "Bob builds it.");
    await lap.actAway("Bob", { action: "message", to: "Cid on Desk", text: "draw the logo" });
    lap.end("Bob", "");
    expect(here.message("Cid", "Ann", "which colour")).toBe(`Sent to Ann.${DESK_WORDS.circleAsked("Ann")}`);
    expect(here.handed.at(-1)!.note).toBe(DESK_WORDS.circle);
    here.end("Cid", "");
    here.end("Ann", "blue");
    here.end("Cid", "logo.png");
    await settled();
    lap.end("Bob", "built");
    await settled();
    expect(here.texts("Ann").at(-1)).toBe("built");
  });

  test("a question back to the one who asked is no circle", () => {
    const c = three();
    c.message("Ann", "Bob", "build it");
    expect(c.message("Bob", "Ann", "Which colour?")).not.toContain("circle");
  });
});

describe("an answer the person has overtaken", () => {
  test("is marked with both times and what was asked; one that came in time is not", () => {
    const c = three();
    c.personWrites("Ann");
    c.message("Ann", "Bob", "build the red page");
    c.end("Ann", "Bob builds it.");
    const asked = c.clock.at;
    c.clock.at += 3_600_000;
    c.personWrites("Ann");
    c.end("Ann", "Blue, understood.");
    c.end("Bob", "The red page is built.");
    expect(c.texts("Ann")).toEqual([`${DESK_WORDS.outdated(asked, c.clock.at, "build the red page")}\n\nThe red page is built.`]);
    c.end("Ann", "ok");
    c.message("Ann", "Bob", "build the blue page");
    c.end("Bob", "The blue page is built.");
    expect(c.texts("Ann").at(-1)).toBe("The blue page is built.");
  });
});
