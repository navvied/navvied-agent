import { retryAfterMs, signComputerRegistration, type Identity } from "@navvied/protocol";
import type { Account, HostedModels } from "./account.ts";

export class AccountError extends Error {}

const hostOf = (server: string): string => { try { return new URL(server).host; } catch { return server; } };
const base = (server: string): string => server.replace(/\/+$/, "");

async function ask(send: typeof fetch, server: string, path: string, init: RequestInit): Promise<Response> {
  try { return await send(`${base(server)}${path}`, { ...init, signal: init.signal ?? AbortSignal.timeout(20_000) }); }
  catch { throw new AccountError(`Could not reach ${hostOf(server)}. Check your internet connection and try again.`); }
}

async function problem(res: Response): Promise<AccountError> {
  const body = await res.json().catch(() => undefined) as { error?: { message?: unknown } } | undefined;
  const message = typeof body?.error?.message === "string" ? body.error.message : undefined;
  if (res.status === 429) {
    const wait = (retryAfterMs(res.headers.get("retry-after")) ?? 0) / 1000;
    return new AccountError(`Too many tries. Wait ${wait > 60 ? `${Math.ceil(wait / 60)} minutes` : "a minute"} and try again.`);
  }
  return new AccountError(message ?? `The server answered ${res.status}. Try again in a moment.`);
}

const json = { "content-type": "application/json" };

const ALREADY_GONE: ReadonlySet<number> = new Set([401, 404]);

const ended = async (res: Response): Promise<void> => {
  if (!res.ok && !ALREADY_GONE.has(res.status)) throw await problem(res);
};

export async function signIn(send: typeof fetch, server: string, email: string, password: string, label: string): Promise<Account> {
  const res = await ask(send, server, "/api/account/token", { method: "POST", headers: json, body: JSON.stringify({ email, password, name: label }) });
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { user?: { email?: string }; token?: string };
  if (typeof body.token !== "string") throw new AccountError("The server did not give a sign-in. Try again in a moment.");
  return { server: base(server), token: body.token, email: body.user?.email ?? email };
}

export async function createAccount(send: typeof fetch, server: string, email: string, password: string): Promise<void> {
  const res = await ask(send, server, "/api/account/register", { method: "POST", headers: json, body: JSON.stringify({ email, password }) });
  if (!res.ok) throw await problem(res);
}

export async function signOut(send: typeof fetch, account: Account): Promise<void> {
  await ended(await ask(send, account.server, "/api/account/token", { method: "DELETE", headers: { authorization: `Bearer ${account.token}` } }));
}

export async function fetchModels(send: typeof fetch, account: Account, signal?: AbortSignal): Promise<HostedModels> {
  const res = await ask(send, account.server, "/v1/models", { headers: { authorization: `Bearer ${account.token}` }, ...(signal ? { signal } : {}) });
  if (res.status === 401) throw new AccountError("You were signed out of your navvied account. Type /login to sign in again.");
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { default?: unknown; data?: unknown };
  const models = Array.isArray(body.data) ? body.data as HostedModels["models"] : [];
  return { ...(typeof body.default === "string" ? { default: body.default } : {}), models };
}

export async function fetchGuestModels(send: typeof fetch, server: string, signal?: AbortSignal): Promise<HostedModels & { tokensPerDay?: number }> {
  const res = await ask(send, server, "/v1/models", { ...(signal ? { signal } : {}) });
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { default?: unknown; data?: unknown; guest?: unknown; tokensPerDay?: unknown };
  if (body.guest !== true) throw new AccountError("That server does not offer free models.");
  const models = Array.isArray(body.data) ? body.data as HostedModels["models"] : [];
  return { ...(typeof body.default === "string" ? { default: body.default } : {}), models, ...(typeof body.tokensPerDay === "number" ? { tokensPerDay: body.tokensPerDay } : {}) };
}

export interface DeviceRequest { deviceCode: string; userCode: string; verificationUrl: string; expiresIn: number }
export type DeviceAnswer = { state: "approved"; account: Account } | { state: "denied" | "expired" | "lost" };

export async function startDevice(send: typeof fetch, server: string, label: string): Promise<DeviceRequest> {
  const res = await ask(send, server, "/api/account/device", { method: "POST", headers: json, body: JSON.stringify({ name: label }) });
  if (!res.ok) throw await problem(res);
  const body = await res.json() as Partial<DeviceRequest>;
  if (typeof body.deviceCode !== "string" || typeof body.userCode !== "string" || typeof body.verificationUrl !== "string") throw new AccountError("The server did not give a code. Try again in a moment.");
  return { deviceCode: body.deviceCode, userCode: body.userCode, verificationUrl: body.verificationUrl, expiresIn: Number(body.expiresIn) || 600 };
}

export async function awaitDevice(send: typeof fetch, server: string, deviceCode: string, signal: AbortSignal): Promise<DeviceAnswer> {
  const res = await ask(send, server, "/api/account/device/token", { method: "POST", headers: json, body: JSON.stringify({ deviceCode }), signal });
  if (res.status === 403) return { state: "denied" };
  if (res.status === 410) return { state: "expired" };
  if (!res.ok) throw await problem(res);
  let heard = "";
  const decoder = new TextDecoder();
  try {
    const reader = res.body?.getReader();
    for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader!.read()) {
      heard += decoder.decode(chunk.value, { stream: true });
      let end: number;
      while ((end = heard.indexOf("\n")) >= 0) {
        const line = heard.slice(0, end).trim();
        heard = heard.slice(end + 1);
        if (!line.startsWith("data:")) continue;
        const told = JSON.parse(line.slice(5)) as { ev?: string; user?: { email?: string }; token?: unknown };
        if (told.ev === "denied" || told.ev === "expired") return { state: told.ev };
        if (told.ev === "approved" && typeof told.token === "string") return { state: "approved", account: { server: base(server), token: told.token, email: told.user?.email ?? "your account" } };
      }
    }
  } catch { return { state: "lost" }; }
  return { state: "lost" };
}

export class SignedOut extends AccountError {}

export async function connectComputer(send: typeof fetch, account: Account, name: string, identity: Identity): Promise<string> {
  const proof = await signComputerRegistration(identity, account.token);
  const res = await ask(send, account.server, "/api/account/computers", { method: "POST", headers: { ...json, authorization: `Bearer ${account.token}` }, body: JSON.stringify({ name, key: identity.publicKey, proof }) });
  if (res.status === 401) throw new SignedOut("This computer was signed out of your navvied account. Type /login to sign in again.");
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { id?: unknown };
  if (typeof body.id !== "string") throw new AccountError("The server did not answer as expected. Try again in a moment.");
  return body.id;
}

export async function disconnectComputer(send: typeof fetch, account: Account, id: string): Promise<void> {
  await ended(await ask(send, account.server, `/api/account/computers/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${account.token}` } }));
}

export interface RemoteConversation { id: string; title: string; updated: number; source: string; messages: number; project?: string; kind?: "chat" }

export async function listConversations(send: typeof fetch, account: Account): Promise<RemoteConversation[]> {
  const res = await ask(send, account.server, "/api/account/conversations", { headers: { authorization: `Bearer ${account.token}` }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { conversations?: unknown };
  return Array.isArray(body.conversations) ? body.conversations as RemoteConversation[] : [];
}

export async function getConversation(send: typeof fetch, account: Account, id: string): Promise<{ items: { k: "user" | "assistant" | "tool"; text: string }[] } | undefined> {
  const res = await ask(send, account.server, `/api/account/conversations/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${account.token}` }, signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return undefined;
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { items?: unknown };
  return Array.isArray(body.items) ? { items: body.items as { k: "user" | "assistant" | "tool"; text: string }[] } : undefined;
}

export interface AccountComputer { id: string; name: string }

export async function listComputers(send: typeof fetch, account: Account): Promise<AccountComputer[]> {
  const res = await ask(send, account.server, "/api/account/computers", { headers: { authorization: `Bearer ${account.token}` }, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw await problem(res);
  const body = await res.json() as { computers?: unknown };
  return Array.isArray(body.computers) ? (body.computers as Record<string, unknown>[]).filter((c) => typeof c.id === "string" && typeof c.name === "string").map((c) => ({ id: c.id as string, name: c.name as string })) : [];
}

export async function deleteConversation(send: typeof fetch, account: Account, id: string): Promise<void> {
  await ended(await ask(send, account.server, `/api/account/conversations/${encodeURIComponent(id)}`, { method: "DELETE", headers: { authorization: `Bearer ${account.token}` } }));
}

