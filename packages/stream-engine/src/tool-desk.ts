import { createHash, randomBytes } from "node:crypto";
import type { LentResult, LentSpec } from "@navvied/engine";

export const MCP_PATH = "/mcp";

const PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LOOPBACK_PEERS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const PARSE_ERROR = -32700, INVALID_REQUEST = -32600, NO_METHOD = -32601, INVALID_PARAMS = -32602, INTERNAL = -32603;

export interface Served {
  list(): Promise<LentSpec[]>;
  call(name: string, args: Record<string, unknown>, gone: AbortSignal): Promise<LentResult>;
}

export interface Ticket { url: string; token: string; close(): void }

interface Seat { served: Served; closed: AbortController; calls: Map<unknown, AbortController> }

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const keyOf = (token: string): string => createHash("sha256").update(token).digest("hex");
const answer = (status: number, body?: unknown): Response => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "cache-control": "no-store", ...(body === undefined ? {} : { "content-type": "application/json" }) } });
const failure = (id: unknown, code: number, message: string, status = 200): Response => answer(status, { jsonrpc: "2.0", id, error: { code, message } });

export class ToolDesk {
  readonly #seats = new Map<string, Seat>();
  #address: string | undefined;

  listening(origin: string): void {
    this.#address = `${origin}${MCP_PATH}`;
  }

  stopped(): void {
    this.#address = undefined;
    for (const seat of this.#seats.values()) seat.closed.abort();
    this.#seats.clear();
  }

  open(served: Served): Ticket | undefined {
    if (!this.#address) return undefined;
    const token = randomBytes(32).toString("base64url");
    const key = keyOf(token);
    const seat: Seat = { served, closed: new AbortController(), calls: new Map() };
    this.#seats.set(key, seat);
    return { url: this.#address, token, close: () => { this.#seats.delete(key); seat.closed.abort(); } };
  }

  async serve(request: Request, peer: string | undefined): Promise<Response> {
    if (!LOOPBACK_PEERS.has(peer ?? "") || !LOOPBACK_HOST.test(request.headers.get("host") ?? "") || request.headers.has("origin")) return answer(403);
    const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
    const seat = token ? this.#seats.get(keyOf(token)) : undefined;
    if (!seat) return answer(401);
    if (request.method !== "POST") return answer(405);
    let message: unknown;
    try { message = await request.json(); } catch { return failure(null, PARSE_ERROR, "not JSON", 400); }
    if (!isObject(message) || typeof message.method !== "string") return failure(null, INVALID_REQUEST, "send one JSON-RPC message", 400);
    const params = isObject(message.params) ? message.params : {};
    if (message.id === undefined) {
      if (message.method === "notifications/cancelled") seat.calls.get(params.requestId)?.abort();
      return answer(202);
    }
    try { return await this.#answer(seat, message.id, message.method, params, request.signal); } catch (error) {
      process.emitWarning(`a navvied tool could not be served: ${error instanceof Error ? error.message : String(error)}`);
      return failure(message.id, INTERNAL, "navvied could not answer");
    }
  }

  async #answer(seat: Seat, id: unknown, method: string, params: Json, dropped: AbortSignal): Promise<Response> {
    const result = (value: unknown): Response => answer(200, { jsonrpc: "2.0", id, result: value });
    if (method === "initialize") {
      const wanted = String(params.protocolVersion);
      return result({ protocolVersion: PROTOCOLS.includes(wanted) ? wanted : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: "navvied", version: "1" } });
    }
    if (method === "ping") return result({});
    if (method === "tools/list") return result({ tools: (await seat.served.list()).map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters, annotations: { readOnlyHint: t.readOnly } })) });
    if (method !== "tools/call") return failure(id, NO_METHOD, `no method ${method}`);
    if (typeof params.name !== "string") return failure(id, INVALID_PARAMS, "name the tool");
    const own = new AbortController();
    seat.calls.set(id, own);
    try {
      const done = await seat.served.call(params.name, isObject(params.arguments) ? params.arguments : {}, AbortSignal.any([own.signal, dropped, seat.closed.signal]));
      return result({ content: [{ type: "text", text: done.text }, ...done.images.map((i) => ({ type: "image", data: i.data, mimeType: i.mime }))], isError: done.failed });
    } finally { seat.calls.delete(id); }
  }
}
