import type { StoppedBy } from "@navvied/protocol";

export type Standing = { is: "approval" | "question" } | { is: "limit"; until: number } | { is: "agents"; names: readonly string[] } | { is: "helpers" } | { is: "working"; waiting: number } | { is: "off" };

export const atClock = (at: number): string => new Date(at).toTimeString().slice(0, 5);
const quoted = (text: string): string => (text.length > 120 ? `${text.slice(0, 119)}…` : text);
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const standingWords = (s: Standing): string => {
  switch (s.is) {
    case "approval": return "waits for the person's approval";
    case "question": return "waits for the person's answer";
    case "limit": return `waits for the end of its model's limit, ${atClock(s.until)}`;
    case "agents": return `waits for ${s.names.join(", ")}`;
    case "helpers": return "waits for its helper";
    case "working": return `working${s.waiting ? `, ${count(s.waiting, "message waits", "messages wait")}` : ""}`;
    case "off": return "asleep, a message wakes it";
  }
};

export const DESK_WORDS = {
  gone: "This agent is gone: its conversation was deleted, so no answer comes.",
  removed: "This agent was removed, so no answer comes.",
  stopped: (by: StoppedBy, text: string): string => `${by === "person" || by === "closing" ? "The person" : by.name} stopped me before I finished, so this request is over: ask again if you still want it.${text.trim() ? ` What I had so far: ${text.trim()}` : ""}`,
  offBeforeRead: (by: string): string => `${by} turned me off before I read your message. I read it when I am on again.`,
  waitsForPerson: (what: "approval" | "question", title: string): string => `I wait for the person's ${what === "approval" ? "approval" : "answer"}: ${quoted(title)}. Tell the person. My answer follows by itself.`,
  takenBack: (by: string, text: string): string => `${by} takes this back: "${quoted(text)}". Do not go on with it.`,
  afterTheAnswer: (text: string): string => `A command of mine that still ran when I answered you has ended. ${text}`,
  answerNow: "What you waited for is done. Give me your answer now, from what came back.",
  circle: "The one who asks waits for an answer that waits for yours: a circle. Answer from what you have, without asking further.",
  circleAsked: (name: string): string => ` ${name} already waits for work that waits for you: a circle. It is told to answer from what it has.`,
  joins: (name: string): string => `This came while you work for someone else. If it needs an answer of its own, give it with {"action":"answer","to":${JSON.stringify(name)},"text":"..."} and go on; your closing words go to everyone who waits.`,
  outdated: (asked: number, wrote: number, text: string): string => `You asked this at ${atClock(asked)}: "${quoted(text)}". The person wrote to you at ${atClock(wrote)}, after that. Check that it still fits before you pass it on.`,
  missing: (all: readonly { name: string; why: string }[]): string => `Still missing: ${all.map((m) => `${m.name} (${m.why})`).join("; ")}. Each answer follows when it is there.`,
  withFiles: (text: string, files: readonly string[]): string => [text, ...files.map((file) => `File: ${file}`)].join("\n"),
  fileNotSent: (file: string, why: string): string => `Nothing was sent: ${file} could not be handed over. ${why}`,
  workOf: (asker: string): string => `The one who gave you this work is ${JSON.stringify(asker)}.`,
  toYourself: (name: string, asker: string | undefined): string => `Not sent: ${name} is you.${asker ? ` ${asker} asked you, and gets what you say at the end of your turn.` : ""}`,
  sameAgain: (name: string): string => `Not sent: ${name} and you have said the same to each other three times. Do something new, or tell the person what you have.`,
  sameAgainTold: (name: string): string => `${name} and you have said the same to each other three times, so this talk is ended here.`,
  keptAsAnswer: (name: string): string => `Kept for ${name}: it goes out together with your closing words when this turn ends. To ask ${name} something, write it as a question.`,
  askedInside: (name: string): string => `Sent to ${name} as a question about its own request, and the answer comes back by itself. ${name} gets your closing words once the work is done.`,
  noOrder: (name: string): string => `Nothing you gave ${name} is still open.`,
  tookBack: (name: string, n: number): string => `Took back ${n === 1 ? "what you gave" : `${n} things you gave`} ${name}.`,
  noted: (name: string): string => `${name} reads it without answering.`,
  free: (name: string): string => `${name} is free now.`,
  nowFree: "I am free now.",
  toldWhenFree: (name: string, standing: string): string => `${name} ${standing}. You are told once it is free.`,
  nothingToAnswer: (name: string): string => `${name} waits for no answer from you.`,
  neverAnswers: (name: string): string => ` ${name} is set to send no answer back.`,
  isAtWork: (standing: string): string => ` It ${standing}.`,
} as const;
