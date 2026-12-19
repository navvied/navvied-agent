import { spawnSync } from "@navvied/engine";
import { hostname } from "node:os";
import type { Account } from "./account.ts";
import { JOIN_FAILED_UNKNOWN, joinFailedSaid } from "@navvied/protocol";
import { AccountError, connectComputer, disconnectComputer } from "./account-client.ts";
import { whyOf } from "./why.ts";
import { computerIdentity, savedComputerId } from "./computer-identity.ts";

export function computerName(platform: NodeJS.Platform = process.platform, run: (cmd: string, args: string[]) => string = (c, a) => { try { return spawnSync(c, a, { encoding: "utf8", timeout: 2000 }).stdout ?? ""; } catch { return ""; } }): string {
  const named = platform === "darwin" ? run("scutil", ["--get", "ComputerName"]).trim() : "";
  const full = hostname();
  const host = /^\d{1,3}(\.\d{1,3}){3}$/.test(full) ? "" : full.split(".")[0] ?? "";
  const plain = (n: string): boolean => n.length > 0 && !/^\d{1,3}(\.\d{1,3}){3}$/.test(n) && n !== "localhost";
  return plain(named) ? named : plain(host) ? host : "My computer";
}

export const joinFailure = (error: unknown): { said: string; detail: string } => ({
  said: joinFailedSaid(error instanceof AccountError ? error.message : JOIN_FAILED_UNKNOWN),
  detail: joinFailedSaid(whyOf(error)),
});

export const relayUrlFor = (server: string): string => `${server.replace(/^http/, "ws").replace(/\/+$/, "")}/relay/ws`;

export async function connectThisComputer(send: typeof fetch, account: Account, keyFile: string, name: string = computerName()): Promise<string> {
  const identity = await computerIdentity(keyFile);
  const id = await connectComputer(send, account, name, identity);
  if (id !== identity.id) throw new AccountError("The server did not answer as expected. Try again in a moment.");
  return id;
}

export async function disconnectThisComputer(send: typeof fetch, account: Account, keyFile: string): Promise<void> {
  const id = savedComputerId(keyFile);
  if (id) await disconnectComputer(send, account, id);
}
