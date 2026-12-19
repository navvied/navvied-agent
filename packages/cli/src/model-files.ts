import { NotSaved, isNumber, isText, listOf, lockedChange, readState, shaped, writeAtomically } from "@navvied/engine";
import { existsSync, readdirSync, rmSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { download, partBytes } from "./download.ts";
import { listFiles, type Hub, type HubFile } from "./model-hub.ts";

export interface InstalledModel {
  repo: string;
  file: string;
  quant: string;
  sizeBytes: number;
  parts: string[];
  sha256: string[];
}

const dirOf = (local: string): string => join(local, "models");
const registryOf = (local: string): string => join(dirOf(local), "installed.json");

export function pathOf(local: string, repo: string, file: string): string | undefined {
  const bits = file.split("/");
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || bits.some((b) => !b || b === "." || b === "..") || file.includes("\\") || file.includes("\0")) return undefined;
  return join(dirOf(local), repo.replace("/", "--"), ...bits);
}

const isRegistry = listOf(shaped({ repo: isText, file: isText, quant: isText, sizeBytes: isNumber, parts: listOf(isText), sha256: listOf(isText) }));

const writtenDown = (local: string): InstalledModel[] => readState<InstalledModel[]>(registryOf(local), isRegistry) ?? [];

export function installedModels(local: string): InstalledModel[] {
  return writtenDown(local).filter((m) => m.parts.every((p) => { const at = pathOf(local, m.repo, p); return at !== undefined && existsSync(at); }));
}

function save(local: string, items: InstalledModel[]): void {
  writeAtomically(registryOf(local), JSON.stringify(items, null, 2));
}

export type PullState = { state: "downloading"; bytes: number; total: number } | { state: "paused"; bytes: number; total: number } | { state: "nodisk"; error: string } | { state: "done"; bytes: number; total: number } | { state: "failed"; error: string } | { state: "running" } | { state: "idle" };

export interface PullInput {
  hub: Hub;
  repo: string;
  file: string;
  token?: string;
  local: string;
  fetchFn: typeof fetch;
  signal?: AbortSignal;
  freeBytes: () => number | undefined;
  onState: (s: PullState) => void;
}

const MB = 1024 * 1024;

export async function pullModel(i: PullInput): Promise<{ ok: true } | { ok: false; why: "paused" | "cancelled" | "nodisk" | "failed"; error: string }> {
  const files = await listFiles(i.fetchFn, i.hub, i.repo, false, i.token);
  const fail = (why: "paused" | "cancelled" | "nodisk" | "failed", error: string) => { i.onState(why === "paused" ? { state: "paused", bytes: 0, total: 0 } : why === "nodisk" ? { state: "nodisk", error } : why === "cancelled" ? { state: "idle" } : { state: "failed", error }); return { ok: false as const, why, error }; };
  if ("error" in files) return fail("failed", files.error);
  const model: HubFile | undefined = files.find((f) => f.file === i.file);
  if (!model) return fail("failed", "The model hub does not have that file.");
  if (model.parts.some((p) => !p.sha256)) return fail("failed", "The model hub did not publish a checksum for this file, so it is not fetched.");
  const total = model.sizeBytes;
  const dests = model.parts.map((p) => pathOf(i.local, i.repo, p.path));
  if (dests.some((d) => d === undefined)) return fail("failed", "That file name is not one that can be kept.");

  const todo = model.parts.reduce((n, p, k) => n + (existsSync(dests[k]!) ? 0 : p.sizeBytes - Math.min(partBytes(dests[k]!), p.sizeBytes)), 0);
  const free = i.freeBytes();
  const need = todo + Math.max(512 * MB, Math.floor(total * 0.02));
  if (free !== undefined && todo > 0 && free < need) return fail("nodisk", `There is not enough room on the disk: ${Math.ceil(need / MB)} MB are needed and ${Math.floor(free / MB)} MB are free.`);

  let before = 0;
  for (const [k, part] of model.parts.entries()) {
    const dest = dests[k]!;
    if (existsSync(dest)) { before += part.sizeBytes; continue; }
    i.onState({ state: "downloading", bytes: before + partBytes(dest), total });
    const got = await download(i.fetchFn, {
      url: `${i.hub.base}/${i.repo}/resolve/main/${part.path}`, dest, sha256: part.sha256!, size: part.sizeBytes,
      ...(i.token ? { headers: { authorization: `Bearer ${i.token}` } } : {}), ...(i.signal ? { signal: i.signal } : {}),
      onProgress: (bytes) => i.onState({ state: "downloading", bytes: before + bytes, total }),
    });
    if (!got.ok) {
      if (got.why === "paused") { i.onState({ state: "paused", bytes: before + partBytes(dest), total }); return { ok: false, why: "paused", error: "paused" }; }
      if (got.why === "cancelled") { for (const d of dests) if (d) { try { rmSync(`${d}.part`, { force: true }); } catch { /* none */ } } return fail("cancelled", "cancelled"); }
      if (got.why === "nodisk") return fail("nodisk", `There is not enough room on the disk: ${Math.ceil(got.needBytes / MB)} MB are needed and ${Math.floor(got.freeBytes / MB)} MB are free.`);
      if (got.why === "wrong") { for (const d of dests) if (d) rmSync(d, { force: true }); return fail("failed", `${part.path} is not the file the model hub published (its hash is different): it was deleted.`); }
      return fail("failed", "message" in got ? got.message : "The download did not finish.");
    }
    before += part.sizeBytes;
  }
  try {
    lockedChange(registryOf(i.local), () => {
      const kept = installedModels(i.local).filter((m) => !(m.repo === i.repo && m.file === i.file));
      save(i.local, [...kept, { repo: i.repo, file: i.file, quant: model.quant, sizeBytes: total, parts: model.parts.map((p) => p.path), sha256: model.parts.map((p) => p.sha256!) }]);
    });
  } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    return fail("failed", error.message);
  }
  i.onState({ state: "done", bytes: total, total });
  return { ok: true };
}

export function removeModel(local: string, repo: string, file: string): boolean {
  const m = writtenDown(local).find((x) => x.repo === repo && x.file === file);
  if (m) lockedChange(registryOf(local), () => save(local, writtenDown(local).filter((x) => !(x.repo === repo && x.file === file))));
  const parts = m?.parts ?? [file];
  for (const p of parts) {
    const at = pathOf(local, repo, p);
    if (!at) continue;
    rmSync(at, { force: true }); rmSync(`${at}.part`, { force: true });
    for (let d = dirname(at); d.startsWith(dirOf(local)) && d !== dirOf(local); d = dirname(d)) { try { if (readdirSync(d).length === 0) rmdirSync(d); else break; } catch { break; } }
  }
  return !!m;
}

export function cleanParts(local: string, repo: string, file: string): void {
  const at = pathOf(local, repo, file);
  if (!at) return;
  const base = file.split("/").pop()!.replace(/-\d{5}-of-\d{5}\.gguf$/i, "").replace(/\.gguf$/i, "");
  try { for (const e of readdirSync(dirname(at))) if (e.endsWith(".part") && e.startsWith(base)) rmSync(join(dirname(at), e), { force: true }); } catch { /* the folder is not there */ }
}
