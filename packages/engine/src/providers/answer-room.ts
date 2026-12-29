import { tokensOfChars } from "../context.ts";

export const ASKED_FIRST = 128_000;
export const LEAST_ANSWER = 8_192;
const LEAST_TRIED = 1_024;
const ROOM_KEPT_BACK = 1_024;
const PROMPT_MARGIN = 1.1;
const BAD_REQUEST = 400;
const CANNOT_AFFORD = 402;
const ABOUT_THE_ANSWER = /max_(completion_|output_|new_)?tokens|output tokens|completion tokens/i;
const PROMPT_AND_ANSWER = /(\d[\d,]*)\s*\+\s*(\d[\d,]*)\s*>\s*(\d[\d,]*)/;
const NAMED = [/>\s*(\d[\d,]*)/g, /(?:at most|afford|up to|maximum(?: value)?(?: of| is|:)?|less than or equal to|<=|no more than|limit(?: of| is|:)?)\s*(\d[\d,]*)/gi, /\[\s*\d+\s*,\s*(\d[\d,]*)\s*\]/g];

const number = (written: string): number => Number(written.replaceAll(",", ""));
const textLength = (body: unknown): number => JSON.stringify(body, (key, value: unknown) => (key === "data" && typeof value === "string" ? "" : value)).length;
const learned = new Map<string, number>();

export interface AnswerRoom { tokens: number; again(status: number, said: string): AnswerRoom | undefined }

const roomOf = (model: string, tokens: number): AnswerRoom => ({
  tokens,
  again(status, said) {
    if ((status !== BAD_REQUEST && status !== CANNOT_AFFORD) || !ABOUT_THE_ANSWER.test(said)) return undefined;
    const sum = PROMPT_AND_ANSWER.exec(said);
    if (sum) {
      const left = number(sum[3]!) - number(sum[1]!) - ROOM_KEPT_BACK;
      return left >= LEAST_ANSWER && left < tokens ? roomOf(model, left) : undefined;
    }
    const named = NAMED.flatMap((p) => [...said.matchAll(p)].map((m) => number(m[1]!))).filter((n) => n > 0 && n < tokens);
    const next = named.length ? Math.max(...named) : Math.floor(tokens / 2);
    if (next < Math.min(LEAST_TRIED, tokens)) return undefined;
    if (status === BAD_REQUEST) learned.set(model, next);
    return roomOf(model, next);
  },
});

export function answerRoom(model: string, body: unknown, window?: number): AnswerRoom {
  const most = learned.get(model) ?? ASKED_FIRST;
  const left = window === undefined ? most : window - Math.ceil(tokensOfChars(textLength(body)) * PROMPT_MARGIN) - ROOM_KEPT_BACK;
  return roomOf(model, Math.min(most, Math.max(left, LEAST_ANSWER)));
}
