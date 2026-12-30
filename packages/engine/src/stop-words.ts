import type { StoppedBy } from "@navvied/protocol";
import { contextFrame } from "./tools/untrusted.ts";

export const OUTCOME_UNKNOWN = "[the program closed during this step. It may or may not have run: check what it changed before running it again]";
export const GO_ON = "navvied was closed before this was finished. Look at what is already done, then go on from there.";
export const INTERRUPTED = "[interrupted]";
export const LEFT_BEHIND = `It did not stop when asked, so it was left and may still finish. ${INTERRUPTED}`;
export const PERSON_WROTE = "[not run: the person sent a new message first]";
export const CUT_FOR_MESSAGE = "[not finished: the person sent a new message first]";
export const WROTE_INSTEAD = "The person wrote a message instead of choosing an answer. It follows: go by it, and do not ask the same again.";
export const WROTE_INSTEAD_OF_TYPING = "The person wrote a message instead of typing it, so nothing was sent to the program. The message follows: go by it.";
export const helperGoesOn = (id: string): string => `The person sent a message, so helper ${id} goes on in the background. Its answer arrives as a message when it ends; read what the person wrote first.`;
export const workGoesOn = (id: string, what: string): string => `The person sent a message, so ${id} (${what}) goes on in the background. Its result arrives as a message when it ends, and KillShell with job_id "${id}" stops it. Do not start it again; read what the person wrote first.`;
export const waitsForApproval = (id: string, title: string): string => `Not run yet: ${title}. It waits for the person's approval on the screen, as ${id}. The person wrote something first: answer that now, in words, before any other call. If they ask about this, say what it would do and why you need it. Its outcome comes to you as a message: there is nothing to check and nothing to call again. Another call that needs approval takes its place.`;
export const waitsAlready = (id: string): string => `${id} has not run: it waits for the person's approval on the screen. Its outcome comes to you as a message, so do not call or check it again. Tell the person what it waits for, and end your turn.`;
export const takenBackByYou = (id: string): string => `${id} is taken back: it did not run and no longer waits for approval.`;
export const noLongerWaits = (titles: readonly string[]): string => contextFrame(`Not run, and no longer waiting for approval: ${titles.join("; ")}.`);
export const ANSWER_CUT = contextFrame("The next message cut your answer above. Go by the message, and give what was still missing only if it still matters.");

export const WROTE_DURING_WORK = contextFrame("The person wrote this while you were working and waits for your words. Begin your next reply with the answer in a sentence or two, then make the next call of the work in that same reply. If it changes the work, say so and follow it.");
const QUOTED_CHARS = 200;
export const stillOwesAnswer = (words: string): string => `[The person still waits for your words on: ${JSON.stringify(words.slice(0, QUOTED_CHARS))}. Write the answer now, in your next reply, before its next call.]`;
export const LEFT_FOR_AN_ASIDE = "[If the work you were doing before that message is not finished, go on with it now. What runs in the background reports by itself. If nothing is left to do, say so in a few words.]";

export const WAITED_FOR_LIMIT = contextFrame("The model's limit was reached and you waited for its end. Files may have changed meanwhile: look before you rely on what you read earlier.");

export function stoppedNote(by: StoppedBy, running: readonly string[], stopped: readonly string[] = []): string {
  const who = by === "closing" ? "navvied was closed here, before you had finished." : `${by === "person" ? "The person" : by.name} stopped you here.`;
  const still = running.length ? ` Still running in the background: ${running.join(", ")}.` : "";
  const too = stopped.length ? ` Stopped with you: ${stopped.join(", ")}.` : "";
  return contextFrame(`${who}${too} What was under way may be partly done: look before you rely on it.${still} Do only what the next message asks.`);
}
