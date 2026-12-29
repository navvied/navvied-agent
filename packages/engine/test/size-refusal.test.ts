import { expect, test } from "bun:test";
import { refusedForSize } from "../src/providers/size-refusal.ts";

const refused = (msg: string, status: number | undefined = 400): boolean => refusedForSize(Object.assign(new Error(`the model endpoint answered ${status}: ${msg}`), { status }));

test("a request refused for its size is known in the words of each kind of model server", () => {
  const said = [
    "the request exceeds the available context size, try increasing it",
    "request (9000 tokens) exceeds the available context size (4096 tokens), try increasing it",
    "Trying to keep the first 9000 tokens when context the overflows. However, the model is loaded with context length of only 4096 tokens",
    "The number of tokens to keep from the initial prompt is greater than the context length",
    "This model's maximum context length is 4096 tokens. However, you requested 9000 tokens (8000 in the messages, 1000 in the completion).",
    "Your input exceeds the context window of this model.",
    "prompt is too long: 9000 tokens > 8192 maximum",
    "The input token count (9000) exceeds the maximum number of tokens allowed (8192).",
    "This model's maximum prompt length is 8192 but the request contains 9000 tokens.",
    "Please reduce the length of the messages or completion.",
    "Input is too long for requested model.",
    "Prompt contains 9000 tokens and 0 draft tokens, too large for model with 8192 maximum context length",
    "prompt token count of 9000 exceeds the limit of 8192",
    "`inputs` tokens + `max_new_tokens` must be <= 4096",
    "Range of input length should be [1, 8192]",
    "input length and `max_tokens` exceed context limit: 8000 + 4096 > 8192",
    "prompt has 9000 tokens, but the configured context size is 4096 tokens",
  ];
  expect(said.filter((m) => !refused(m))).toEqual([]);
  expect(refused("context_length_exceeded", undefined)).toBe(true);
  expect(refused("", 413)).toBe(true);
});

test("another refusal is not taken for one of size, so nothing of the conversation is given up for it", () => {
  const said = [
    "max_tokens is too large: 32000. This model supports at most 4096 completion tokens",
    "messages.0.content.1.image: image exceeds 5 MB maximum",
    "Rate limit reached: too many input tokens per minute",
    "messages: tool_use ids were found without tool_result blocks",
    "Invalid value for reasoning_effort",
    "This model does not support tools",
  ];
  expect(said.filter((m) => refused(m))).toEqual([]);
  expect(refused("too many tokens in the context window", 429)).toBe(false);
});
