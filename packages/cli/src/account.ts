import { writeAtomically } from "@navvied/engine";
import { existsSync, readFileSync, rmSync } from "node:fs";
import type { ModelEntry } from "./config.ts";

export interface Account { server: string; token: string; email: string }

export interface HostedModel {
  id: string;
  name: string;
  brand?: string;
  badge?: string;
  blurb?: string;
  locked?: boolean;
  efforts?: ModelEntry["efforts"];
  api: "chat" | "messages" | "responses";
  window: number;
  reasoning: "effort" | "none";
}
export interface HostedModels { default?: string; tokensPerDay?: number; models: HostedModel[] }

export const DEFAULT_SERVER = "https://navvied.com";
export const HOSTED_PREFIX = "navvied-";
export const GUEST_PREFIX = "navvied-free-";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function signInReplacing(file: string, ended: Account): Account | undefined {
  const saved = readAccount(file);
  if (saved && saved.token !== ended.token) return saved;
  clearAccount(file);
  return undefined;
}

export function readAccount(file: string): Account | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(raw) || typeof raw.server !== "string" || typeof raw.token !== "string" || typeof raw.email !== "string" || !raw.token) return undefined;
    return { server: raw.server, token: raw.token, email: raw.email };
  } catch { return undefined; }
}

export const writeAccount = (file: string, account: Account): void => writeAtomically(file, `${JSON.stringify(account)}\n`);
export const clearAccount = (file: string): void => rmSync(file, { force: true });

export function readHostedModels(file: string): HostedModels | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isObject(raw) || !Array.isArray(raw.models)) return undefined;
    return { ...(typeof raw.default === "string" ? { default: raw.default } : {}), ...(typeof raw.tokensPerDay === "number" ? { tokensPerDay: raw.tokensPerDay } : {}), models: raw.models.filter((m): m is HostedModel => isObject(m) && typeof m.id === "string" && typeof m.name === "string") };
  } catch { return undefined; }
}

export const writeHostedModels = (file: string, listing: HostedModels): void => writeAtomically(file, `${JSON.stringify(listing)}\n`);
export const forgetHostedModels = (file: string): void => rmSync(file, { force: true });

export function hostedEntries(account: Account, listing: HostedModels): Record<string, ModelEntry> {
  const entries: Record<string, ModelEntry> = {};
  for (const m of listing.models) {
    entries[`${HOSTED_PREFIX}${m.id}`] = {
      baseUrl: `${account.server.replace(/\/+$/, "")}/v1`,
      api: m.api,
      model: m.id,
      catalog: m.id,
      apiKey: account.token,
      window: m.window,
      reasoning: m.reasoning,
      ...(m.efforts?.length ? { efforts: m.efforts } : {}),
      display: { name: m.name, ...(m.brand ? { brand: m.brand } : {}), ...(m.badge ? { badge: m.badge } : {}), ...(m.blurb ? { blurb: m.blurb } : {}), ...(m.locked ? { locked: true } : {}) },
    };
  }
  return entries;
}

export function guestEntries(server: string, listing: HostedModels & { tokensPerDay?: number }): Record<string, ModelEntry> {
  const entries: Record<string, ModelEntry> = {};
  const limit = listing.tokensPerDay ? ` Up to ${listing.tokensPerDay.toLocaleString("en-US")} tokens a day without an account.` : "";
  for (const m of listing.models) {
    entries[`${GUEST_PREFIX}${m.id}`] = {
      baseUrl: `${server.replace(/\/+$/, "")}/v1`,
      api: m.api,
      model: m.id,
      catalog: m.id,
      window: m.window,
      reasoning: m.reasoning,
      ...(m.efforts?.length ? { efforts: m.efforts } : {}),
      display: { name: m.name, brand: "navvied.com (free)", ...(m.badge ? { badge: m.badge } : {}), blurb: `Free on navvied.com.${limit}`, ...(m.locked ? { locked: true } : {}) },
    };
  }
  return entries;
}

const servedBy = (baseUrl: string | undefined, server: string | undefined): boolean => {
  try { const at = new URL(baseUrl ?? "").origin; return [DEFAULT_SERVER, server].some((s) => s !== undefined && new URL(s).origin === at); } catch { return false; }
};

export function catalogOf(name: string, entry: ModelEntry): string | undefined {
  if (entry.catalog) return entry.catalog;
  return name.startsWith(GUEST_PREFIX) && servedBy(entry.baseUrl, undefined) ? name.slice(GUEST_PREFIX.length) || undefined : undefined;
}

export const navviedCatalogOf = (name: string, entry: ModelEntry, server: string | undefined): string | undefined => (servedBy(entry.baseUrl, server) ? catalogOf(name, entry) : undefined);

export function includedModel(name: string, baseUrl: string | undefined, server: string | undefined): boolean {
  return name.startsWith(HOSTED_PREFIX) && servedBy(baseUrl, server);
}

export const hasAccountFile = (file: string): boolean => existsSync(file);
