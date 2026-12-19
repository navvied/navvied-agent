import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TOOL_CALL_MS, type Lent } from "./lending.ts";

export interface McpConfigFile { path: string; remove(): void }

export function writeMcpConfig(lent: Lent): McpConfigFile {
  const folder = mkdtempSync(join(tmpdir(), "navvied-lent-"));
  const path = join(folder, "mcp.json");
  writeFileSync(path, JSON.stringify({ mcpServers: { [lent.server]: { type: "http", url: lent.url, headers: { Authorization: `Bearer ${lent.token}` }, timeout: TOOL_CALL_MS } } }), { mode: 0o600 });
  return { path, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
