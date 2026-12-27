import type { PermMode } from "@navvied/protocol";
import { approvalScope, type Scope } from "./approval-scope.ts";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { needsApproval } from "./permissions.ts";
import { riskOf, type Risk } from "./risk.ts";
import { afterOutside, type Outside, type Turn } from "./taint.ts";
import { reachOutside } from "./reach.ts";
import { hardBlock, nativePaths, type Paths, type Rules } from "./rules.ts";
import { expandHome, homeFrom } from "./where.ts";
import { changedPaths, readPaths } from "./tools/changed.ts";
import { ownedBy, sharesAnOwnFile, type OwnFolders } from "./own-folders.ts";
import { COMPUTER_TOOL, PLAN_COMPUTER_ACTIONS } from "./tools/computer.ts";
import type { Tool } from "./types.ts";

const within = (root: string, path: string, cwd: string): boolean => { const r = relative(resolve(cwd, root), resolve(cwd, path)); return r !== ".." && !r.startsWith("../") && !r.startsWith("..\\") && !isAbsolute(r); };

export interface JudgeInput {
  mode: PermMode;
  tool: Pick<Tool, "name" | "readOnly" | "askAfterOutside">;
  args: Record<string, unknown>;
  cwd: string;
  paths?: Paths | undefined;
  rules?: Rules | undefined;
  allowed: { has(kind: string): boolean };
  knownUrl: (url: unknown) => boolean;
  readable?: readonly string[] | undefined;
  outside?: (Pick<Outside, "seen" | "copied"> & Turn["outside"]) | undefined;
  secrets?: (() => readonly string[]) | undefined;
  held?: (() => readonly { name: string; dir: string }[]) | undefined;
  own?: OwnFolders | undefined;
}

export const SETTINGS_RISK: Risk = { key: "risk:navvied-settings", reason: "Changes navvied settings.", phrase: "changes to navvied's own settings" };

const SHELL_TOKENS = /[;|&<>()`{}]+|[^\s;|&<>()`{}=,]+/g;
const OPERATOR = /^[;|&<>()`{}]+$/;
const GLOB = /[*?[]/;
const SUBSTITUTED = /\$\(|`/;
const UNKNOWN = /\$\(|`|\$\{?[A-Za-z_]/;
const KNOWN_VARS = (home: string, env: NodeJS.ProcessEnv): Record<string, string> => ({
  HOME: home, XDG_CONFIG_HOME: env.XDG_CONFIG_HOME || `${home}/.config`, XDG_STATE_HOME: env.XDG_STATE_HOME || `${home}/.local/state`,
  XDG_DATA_HOME: env.XDG_DATA_HOME || `${home}/.local/share`, XDG_CACHE_HOME: env.XDG_CACHE_HOME || `${home}/.cache`,
});

function movedTo(here: string | undefined, next: string | undefined, home: string): string | undefined {
  if (next === undefined || OPERATOR.test(next) || next.startsWith("-") || UNKNOWN.test(next) || GLOB.test(next)) return undefined;
  const target = expandHome(next, home);
  return isAbsolute(target) ? resolve(target) : here === undefined ? undefined : resolve(here, target);
}

export interface Named { path: string; word: string; glob?: true; unknown?: string }

export function commandPaths(command: string, cwd: string, home: string, env: NodeJS.ProcessEnv = process.env): Named[] {
  const vars = KNOWN_VARS(home, env);
  const plain = command.replace(/["'\\]/g, "").replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (whole, a: string | undefined, b: string | undefined) => vars[(a ?? b)!] ?? whole);
  const words = plain.match(SHELL_TOKENS) ?? [];
  const named: Named[] = [];
  let here: string | undefined = cwd;
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!, next = words[at + 1];
    if (word === "cd") { here = movedTo(here, next, home); if (next !== undefined && !OPERATOR.test(next)) at++; continue; }
    if (OPERATOR.test(word) || word.startsWith("-")) continue;
    const fixed = !UNKNOWN.test(word) && (here !== undefined || isAbsolute(expandHome(word, home)));
    if (!fixed) { named.push({ path: here ?? cwd, word, unknown: word.replace(/^.*(\$\{?\w+\}?|\))/, "") }); continue; }
    named.push({ path: resolve(here ?? cwd, expandHome(word, home)), word, ...(GLOB.test(word) ? { glob: true as const } : {}) });
  }
  return named;
}

const ownTargets = (own: OwnFolders): string[] => [...own.folders, ...own.paths];

const slashed = (path: string): string => path.split("\\").join("/");

function globReaches(pattern: string, own: OwnFolders): boolean {
  const glob = new Bun.Glob(slashed(pattern)), base = pattern.slice(0, pattern.search(GLOB)).replace(/[^/\\]*$/, "");
  return ownTargets(own).some((target) => { for (let at = target; at.length >= base.length && at !== dirname(at); at = dirname(at)) if (glob.match(slashed(at))) return true; return false; });
}

const namesAnOwnPart = (rest: string, own: OwnFolders): boolean => { const parts = new Set(rest.split(/[/\\\s]+/).filter(Boolean)); return ownTargets(own).some((t) => parts.has(basename(t))); };

export function touchesSettings(tool: string, args: Record<string, unknown>, cwd: string, own: OwnFolders | undefined, home: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!own || !(own.folders.length + own.paths.length)) return false;
  if (tool !== "Bash" || typeof args.command !== "string") return changedPaths(tool, args).some((f) => { const at = resolve(cwd, expandHome(f, home)); return ownedBy(at, own, platform) || sharesAnOwnFile(at, own); });
  if (SUBSTITUTED.test(args.command) && namesAnOwnPart(args.command.replace(/["'\\$(){}`]/g, "/"), own)) return true;
  return commandPaths(args.command, cwd, home, env).some((n) => (n.unknown !== undefined ? namesAnOwnPart(n.unknown, own) : n.glob ? globReaches(n.path, own) || ownedBy(n.path.slice(0, n.path.search(GLOB)), own, platform) : ownedBy(n.path, own, platform) || sharesAnOwnFile(n.path, own)));
}

export type Judgement =
  | { kind: "stop"; message: string }
  | { kind: "go" }
  | {
      kind: "ask";
      scope: Scope;
      risk?: Risk;
      strange: boolean;
      copied?: true;
      settings?: true;
    };

export function judge(i: JudgeInput): Judgement {
  const { mode, tool, args, cwd } = i;
  const p = i.paths ?? nativePaths;
  const forbidden = hardBlock(tool.name, args, cwd, p);
  if (forbidden) return { kind: "stop", message: `Blocked: ${forbidden}. navvied never does this.` };
  const heldSkill = i.held && readPaths(tool.name, args).length ? i.held().find((h) => readPaths(tool.name, args).some((p) => within(h.dir, p, cwd))) : undefined;
  if (heldSkill) return { kind: "stop", message: `Blocked: ${heldSkill.name} is a skill of this project that the person has not accepted, so it is held back, and its files are not read either. Say what you wanted from it.` };
  if (touchesSettings(tool.name, args, cwd, i.own, p.home ?? homeFrom())) return mode === "plan" ? { kind: "stop", message: "Plan mode changes nothing, and navvied's own settings are changed only by the person." } : { kind: "ask", scope: { key: SETTINGS_RISK.key, phrase: SETTINGS_RISK.phrase }, risk: SETTINGS_RISK, strange: false, settings: true };
  const verdict = i.rules?.check(tool.name, args) ?? { kind: "none" as const };
  if (verdict.kind === "deny") return { kind: "stop", message: `Blocked by the permission rule ${verdict.rule}. Do not try again; tell the user what you wanted to do.` };
  if (tool.name === COMPUTER_TOOL) {
    if (mode === "plan") return PLAN_COMPUTER_ACTIONS.has(String(args.action)) ? { kind: "go" } : { kind: "stop", message: "Plan mode only allows list and wait on the screen. Do not capture or send input; say what you would do." };
    if (verdict.kind !== "ask") return { kind: "go" };
  }
  const tainted = i.outside?.seen && mode !== "plan" && mode !== "bypass" && verdict.kind !== "allow" ? afterOutside(tool, args, cwd, p, { outside: i.outside, secrets: i.secrets?.() }) : undefined;
  const risk = (tool.readOnly || mode === "plan" || mode === "bypass" ? undefined : riskOf(tool.name, args, cwd, p)) ?? tainted;
  const riskAsked = risk !== undefined && !i.allowed.has(risk.key);
  const strange = tool.name === "WebFetch" && verdict.kind !== "allow" && mode !== "auto" && mode !== "bypass" && !i.knownUrl(args.url);
  if (strange && mode === "edits") return { kind: "stop", message: `Not fetched: ${String(args.url)} was not in the request, in a search result or in a page that was read. Search for it: WebSearch {"query": "…"}, or ask the person for the address.` };
  const asks = mode === "ask" || mode === "edits" || mode === "auto";
  const reach = reachOutside(tool.name, args, cwd, p, i.readable ?? []);
  const outside = verdict.kind === "allow" ? [] : [...(asks ? [...reach.writes, ...reach.searches] : []), ...(i.readable && (mode === "ask" || mode === "edits") ? reach.opens : [])];
  const mustAsk = verdict.kind === "ask" ? mode !== "plan" : riskAsked || strange || (needsApproval(mode, tool, args) && verdict.kind !== "allow") || outside.length > 0;
  if (!mustAsk) return { kind: "go" };
  const looked = outside.length && !reach.writes.length ? resolve(cwd, expandHome(outside[0]!, p.home ?? homeFrom())) : undefined;
  const at = looked && tool.name === "Read" ? dirname(looked) : looked;
  const scope = riskAsked ? { key: risk!.key, phrase: risk!.phrase } : at ? { key: `read-outside:${at}`, phrase: `reads in ${at}` } : approvalScope(tool.name, args, cwd, p.home);
  const always = verdict.kind === "ask" || riskAsked;
  if (!always && (scope.keys ?? [scope.key]).every((k) => i.allowed.has(k))) return { kind: "go" };
  return { kind: "ask", scope, ...(risk ? { risk } : {}), strange: strange && !riskAsked, ...(i.outside?.copied(args) ? { copied: true as const } : {}) };
}
