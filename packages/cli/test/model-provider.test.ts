import { describe, expect, test } from "bun:test";
import { modelInfoOf } from "../src/create.ts";
import type { ConfigFile } from "../src/config.ts";

const file = { models: {}, endpoints: { raphael: { name: "Raphael", baseUrl: "http://127.0.0.1:4000/v1", api: "chat", models: [{ id: "sage" }] } } } as unknown as ConfigFile;

describe("each model of the person's own names who provides it", () => {
  test("a model of a Custom endpoint is under the endpoint's name", () => {
    expect(modelInfoOf("raphael-sage", { endpoint: "raphael", model: "sage" }, file)).toMatchObject({ name: "sage", provider: "Raphael" });
  });

  test("a model of a service reached with a key is under the service's name", () => {
    expect(modelInfoOf("ds", { provider: "deepseek", model: "deepseek-chat" }, file).provider).toBe("DeepSeek");
  });

  test("a model run by navvied on this computer is under This computer", () => {
    expect(modelInfoOf("q", { local: { repo: "r", file: "f.gguf", window: 8192 }, model: "qwen" }, file).provider).toBe("This computer");
  });

  test("a model of an address is under its host, and an address is never shown as the model's name", () => {
    expect(modelInfoOf("http-100-118-27-107-4000-v1", { baseUrl: "http://100.118.27.107:4000/v1", model: "raphael", display: { name: "http://100.118.27.107:4000/v1" } } as never, file)).toMatchObject({ name: "raphael", provider: "100.118.27.107:4000" });
  });
});
