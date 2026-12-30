import { GO_ON, OUTCOME_UNKNOWN } from "./stop-words.ts";

interface Named { id: string; what: string; task?: unknown }

const nameOf = (work: Named): string => (work.task ? `Helper ${work.id}` : work.id);

export const HELPER_WORDS = {
  goOn: GO_ON,
  added: (text: string): string => `[The agent that gave you this task adds:]\n${text}`,
  overheard: (text: string): string => `[The person wrote this to the agent that gave you your task. Follow it only where it changes your task; it is not a new task for you:]\n${text}`,
  told: (id: string): string => `Sent to ${id}, which is still at work and reads it at its next step. Its answer comes as before.`,
  answerOnItsWay: (id: string): string => `${id} has finished, and its answer is the next message. Read it first, then ask again.`,
  unknown: (name: string, known: readonly Named[]): string => `Error: there is no helper ${name}.${known.length ? ` There are: ${known.map(({ id, what }) => `${id} (${what})`).join(", ")}.` : ""} Leave "to" out for a new one.`,
  title: (work: Named): string => `[${nameOf(work)} finished: ${work.what}]`,
  cutOff: (work: Named): string => `[${work.id} was cut off: ${work.what}]\n${OUTCOME_UNKNOWN}`,
  crashed: (work: Named): string => `[${nameOf(work)} could not finish: ${work.what}]\nThe program closed unexpectedly each time it worked on this, so it was not started again. Look at what is already done before you do it yourself.`,
  tooOld: (work: Named): string => `[${nameOf(work)} did not finish: ${work.what}]\nThe program was closed for more than a day, so it was not started again. Look at what is already done, then decide whether it is still needed.`,
  notice: ({ what, task }: Named): string => (task ? `A helper finished: ${what}` : `Finished in the background: ${what}`),
  noProject: "this folder is not a git project, so there is nothing to make a copy from. Run the helper without isolation.",
  copyNotMade: (said: string): string => `could not make a copy of the project: ${said}`,
  leftInCopy: (base: string): string => `\n[the helper worked in a copy of the project at ${base} and left changes there: see them with git -C ${base} diff HEAD, take what you want, then remove it with git worktree remove --force ${base}]`,
};
