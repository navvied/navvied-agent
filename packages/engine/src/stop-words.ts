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
export const ANSWER_CUT = contextFrame("The next message cut your answer above. Go by the message, and give what was still missing only if it still matters.");

export function stoppedNote(by: StoppedBy, running: readonly string[]): string {
  const who = by === "closing" ? "navvied was closed here, before you had finished." : `${by === "person" ? "The person" : by.name} stopped you here.`;
  const still = running.length ? ` Still running in the background: ${running.join(", ")}.` : "";
  return contextFrame(`${who} What was under way may be partly done: look before you rely on it.${still} Do only what the next message asks.`);
}
