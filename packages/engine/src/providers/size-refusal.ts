const TOO_LARGE_BODY = 413;
const OTHER_REFUSALS: ReadonlySet<number> = new Set([401, 403, 429]);
const NAMES_THE_CONTEXT = /context[_ ]?(length|window|size|limit)|(maximum|max) context|model token limit/i;
const NAMES_THE_REQUEST = /\b(prompt|input|messages?|request|inputs`? tokens|tokens in request|token count)\b/i;
const SAYS_TOO_MUCH = /too (long|large|many)|exceed|longer than|greater than|more than|must be <=|maximum (prompt|input|number)|reduce the length|range of input length|limit/i;
const SAYS_IT_IS_SMALL = /only|configured|overflow|context[_ ]length|maximum context/i;
const ABOUT_SOMETHING_ELSE = /rate limit|per (minute|hour|day)|image|completion tokens|max_(completion_|output_|new_)?tokens(?!`? must be <=)/i;

export const refusedForSize = (e: unknown): boolean => {
  const status = (e as { status?: number } | undefined)?.status, said = e instanceof Error ? e.message : String(e);
  if (status === TOO_LARGE_BODY) return true;
  if (status !== undefined && OTHER_REFUSALS.has(status)) return false;
  if (NAMES_THE_CONTEXT.test(said)) return SAYS_TOO_MUCH.test(said) || SAYS_IT_IS_SMALL.test(said);
  return status === 400 && NAMES_THE_REQUEST.test(said) && SAYS_TOO_MUCH.test(said) && !ABOUT_SOMETHING_ELSE.test(said);
};
