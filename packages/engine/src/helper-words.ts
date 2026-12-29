import { GO_ON, OUTCOME_UNKNOWN } from "./stop-words.ts";

interface Named { id: string; what: string; task?: unknown }

const nameOf = (work: Named): string => (work.task ? `Helper ${work.id}` : work.id);

export const HELPER_WORDS = {
  goOn: GO_ON,
  title: (work: Named): string => `[${nameOf(work)} finished: ${work.what}]`,
  cutOff: (work: Named): string => `[${work.id} was cut off: ${work.what}]\n${OUTCOME_UNKNOWN}`,
  crashed: (work: Named): string => `[${nameOf(work)} could not finish: ${work.what}]\nThe program closed unexpectedly each time it worked on this, so it was not started again. Look at what is already done before you do it yourself.`,
  tooOld: (work: Named): string => `[${nameOf(work)} did not finish: ${work.what}]\nThe program was closed for more than a day, so it was not started again. Look at what is already done, then decide whether it is still needed.`,
  notice: ({ what, task }: Named): string => (task ? `A helper finished: ${what}` : `Finished in the background: ${what}`),
  noProject: "this folder is not a git project, so there is nothing to make a copy from. Run the helper without isolation.",
  copyNotMade: (said: string): string => `could not make a copy of the project: ${said}`,
  leftInCopy: (base: string): string => `\n[the helper worked in a copy of the project at ${base} and left changes there: see them with git -C ${base} diff HEAD, take what you want, then remove it with git worktree remove --force ${base}]`,
};
