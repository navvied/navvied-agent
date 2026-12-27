#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { connect, logServer, rpc, textOf, type FakeResult, type FakeServer, type FakeStep } from "./fake-mcp-client.ts";

const argv = process.argv.slice(2);
const overrides = new Map(argv.flatMap((word, i) => (argv[i - 1] === "-c" ? [[word.slice(0, word.indexOf("=")), JSON.parse(word.slice(word.indexOf("=") + 1)) as unknown] as const] : [])));
const out = (o: unknown): void => { process.stdout.write(`${JSON.stringify(o)}\n`); };
const prompt = readFileSync(0, "utf8");
out({ type: "thread.started", thread_id: "T-lent" });

const key = [...overrides.keys()].find((k) => /^mcp_servers\.[^.]+\.url$/.test(k));
const steps = /use navvied: (\[.*\])/s.exec(prompt);
const said: string[] = [];
const own = /own bash( declined)?: (.*?) then use navvied:/i.exec(prompt);
if (own) {
  out({ type: "item.started", item: { id: "o1", type: "command_execution", command: own[2] } });
  out({ type: "item.completed", item: own[1] ? { id: "o1", type: "command_execution", command: own[2], aggregated_output: "", status: "declined" } : { id: "o1", type: "command_execution", command: own[2], aggregated_output: "ok\n", exit_code: 0 } });
}
if (key && steps) {
  const name = key.split(".")[1]!;
  const variable = String(overrides.get(`mcp_servers.${name}.bearer_token_env_var`));
  const server: FakeServer = { name, url: String(overrides.get(key)), headers: { authorization: `Bearer ${process.env[variable]}` } };
  logServer(server);
  const names = await connect(server);
  const wanted = JSON.parse(steps[1]!) as FakeStep[];
  if (!wanted.length) said.push(JSON.stringify(names));
  const approved = overrides.get(`mcp_servers.${name}.default_tools_approval_mode`) === "approve";
  for (const [i, step] of wanted.entries()) {
    const item = { id: `m${i}`, type: "mcp_tool_call", server: name, tool: step.name, arguments: step.args };
    out({ type: "item.started", item });
    const result = approved ? ((await rpc(server, "tools/call", { name: step.name, arguments: step.args })) as FakeResult) : { content: [{ type: "text", text: "user cancelled MCP tool call" }] };
    out({ type: "item.completed", item: { ...item, status: "completed", result } });
    said.push(textOf(result));
  }
}
out({ type: "item.completed", item: { id: "a", type: "agent_message", text: said.join("\n") || "nothing lent" } });
out({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
