import { describe, expect, test } from "bun:test";
import { bearerOf } from "../src/index.ts";

describe("the token of an authorization header", () => {
  test("is what follows Bearer, however it is cased and spaced, nothing when there is no header, and a bare Bearer stays a token nobody holds", () => {
    expect(bearerOf("Bearer nv_abc")).toBe("nv_abc");
    expect(bearerOf("bearer    nv_abc  ")).toBe("nv_abc");
    expect(bearerOf("nv_abc")).toBe("nv_abc");
    for (const none of [null, undefined, ""]) expect(bearerOf(none)).toBe("");
    expect(bearerOf("Bearer")).toBe("Bearer");
  });
});
