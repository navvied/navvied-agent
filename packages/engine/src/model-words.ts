export const MODEL_WORDS = {
  sentNothing: (model: string): string => `${model} sent back nothing. Try again or pick another model.`,
  switchedForLimit: (next: string, spent: string): string => `Switched to ${next}: today's limit for ${spent} is used up.`,
  sentNothingUsing: (failed: string, next: string): string => `${failed} sent back nothing. Using ${next} for this message.`,
  alsoTried: (line: string, earlier: readonly string[]): string => `${line} Also tried: ${earlier.join(", ")}.`,
  limitUsedUp: "today's limit is used up",
  sentBackNothing: "sent back nothing",
  couldNotBeReached: "could not be reached",
  usingInstead: (failed: string, why: string, next: string): string => `${failed} could not be reached (${why}). Using ${next} for this message.`,
};
