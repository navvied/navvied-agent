import { afterAll, expect, test } from "bun:test";
import { startMockModel } from "./helpers.ts";

const mock = startMockModel();
afterAll(() => { mock.stop(); });

test("a request meant for a server that had this port before is refused and is not taken for a model's", async () => {
  const stray = await fetch(new URL("/relay/ws", mock.url));
  expect(stray.status).toBe(404);
  expect(mock.requests).toEqual([]);
});
