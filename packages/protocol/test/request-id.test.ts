import { describe, expect, test } from "bun:test";
import { requestIdOf, withRequestId } from "../src/request-id.ts";

describe("the request id of a line", () => {
  test("a command with a req gives it back", () => {
    expect(requestIdOf('{"cmd":"x","req":"12"}')).toBe("12");
  });

  test("no req, a number, an empty string, too long, wrong characters, not JSON, an array or null give nothing", () => {
    expect(requestIdOf('{"cmd":"x"}')).toBeUndefined();
    expect(requestIdOf('{"cmd":"x","req":12}')).toBeUndefined();
    expect(requestIdOf('{"cmd":"x","req":""}')).toBeUndefined();
    expect(requestIdOf(`{"cmd":"x","req":"${"a".repeat(65)}"}`)).toBeUndefined();
    expect(requestIdOf('{"cmd":"x","req":"a b!c"}')).toBeUndefined();
    expect(requestIdOf("not json")).toBeUndefined();
    expect(requestIdOf('[{"cmd":"x","req":"12"}]')).toBeUndefined();
    expect(requestIdOf("null")).toBeUndefined();
  });

  test("withRequestId puts the req on an event and nothing else changes", () => {
    expect(JSON.parse(withRequestId('{"ev":"error","msg":"m"}', "12"))).toEqual({ ev: "error", msg: "m", req: "12" });
  });
});
