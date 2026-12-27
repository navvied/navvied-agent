export const HELPER_WORDS = {
  stepsWaited: (steps: number, waiting: number): string => `Paused after ${steps} automatic turns. ${waiting === 1 ? "One answer waits" : `${waiting} answers wait`}.`,
  finished: (what: string): string => `A helper finished: ${what}`,
  helperGone: "A helper's answer was not delivered: the device it worked for was removed.",
  noProject: "this folder is not a git project, so there is nothing to make a copy from. Run the helper without isolation.",
  copyNotMade: (said: string): string => `could not make a copy of the project: ${said}`,
  leftInCopy: (base: string): string => `\n[the helper worked in a copy of the project at ${base} and left changes there: see them with git -C ${base} diff HEAD, take what you want, then remove it with git worktree remove --force ${base}]`,
};
