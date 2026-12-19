import { appendFileSync, readFileSync } from "node:fs";

export interface FakeServer { name: string; url: string; headers: Record<string, string> }
export interface FakeStep { name: string; args: Record<string, unknown> }
export interface FakeResult { content?: { type: string; text?: string }[]; isError?: boolean }

export function logServer(server: FakeServer): void {
  if (process.env.FAKE_MCP_LOG) appendFileSync(process.env.FAKE_MCP_LOG, `${JSON.stringify(server)}\n`);
}

export function fromConfigFile(path: string): FakeServer {
  const [name, entry] = Object.entries((JSON.parse(readFileSync(path, "utf8")) as { mcpServers: Record<string, { url: string; headers: Record<string, string> }> }).mcpServers)[0]!;
  return { name, url: entry.url, headers: entry.headers };
}

export async function rpc(server: FakeServer, method: string, params?: unknown, id = 1): Promise<Record<string, unknown>> {
  const response = await fetch(server.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...server.headers }, body: JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) }) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return ((await response.json()) as { result: Record<string, unknown> }).result;
}

export async function connect(server: FakeServer): Promise<string[]> {
  await rpc(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fake", version: "1" } });
  return ((await rpc(server, "tools/list")) as { tools: { name: string }[] }).tools.map((t) => t.name);
}

export const textOf = (result: FakeResult): string => (result.content ?? []).map((c) => c.text ?? "").join("\n");
