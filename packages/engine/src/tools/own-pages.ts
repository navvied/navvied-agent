import { fileURLToPath } from "node:url";
import { inside } from "./shell-state.ts";

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;

export const onThisComputer = (url: URL): boolean => (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK.test(url.hostname);

const WEB_PORT: Readonly<Record<string, string>> = { "http:": "80", "https:": "443" };
export const portOf = (url: URL): string => url.port || (WEB_PORT[url.protocol] ?? "");

export function inFolder(folder: string, url: URL): boolean {
  try { return url.protocol === "file:" && inside(folder, fileURLToPath(url)); } catch { return false; }
}

export function isOwnPage(address: string): boolean {
  try { const url = new URL(address); return url.protocol === "file:" || onThisComputer(url); } catch { return false; }
}
