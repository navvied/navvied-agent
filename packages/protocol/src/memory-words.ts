import type { EngineEvent, MemoryKind, MemoryOrigin, MemoryLostHow, MemoryNote, MemoryRetired, MemoryScope, MemoryStatus, MemoryVersion } from "./types.ts";

export const MEMORY_PLACE_ORDER: readonly MemoryScope[] = ["conversation", "team", "folder", "path", "user", "computer", "project", "local"];
export type MemoryPlaceFilter = MemoryScope | "all";
export const MEMORY_WHERE = "Where";
export const MEMORY_PLACE_ALL = "All";
export const MEMORY_SEARCH = "Search";
export const MEMORY_SHOW_MORE = "Show more";
export const MEMORY_PLACE_WORDS: Readonly<Record<MemoryScope, string>> = { conversation: "This conversation", team: "Team", folder: "This folder", path: "Files", local: "Private", project: "This project", computer: "This computer", user: "You" };
export const MEMORY_SCOPE_WORDS: Readonly<Record<MemoryScope, string>> = { conversation: "For this conversation", team: "For the team", folder: "For this folder", path: "For matching files", user: "For you", computer: "For this computer", project: "For this project", local: "For this project on this computer" };
export const MEMORY_KIND_WORDS: Readonly<Record<MemoryKind, string>> = { soul: "Who navvied is", user: "About you", instruction: "Rule", note: "Note", skill: "Skill", lesson: "Lesson" };
export const MEMORY_STATUS_WORDS: Readonly<Record<Exclude<MemoryStatus, "active">, string>> = { proposed: "Waiting", stale: "Out of date" };
const EDIT_KINDS: readonly MemoryKind[] = ["note", "instruction", "user", "lesson"];
const AUTHOR_WORDS: readonly (readonly [string, string])[] = [["the person", "By you"], ["navvied", "By navvied"], ["a web page", "From a web page"]];
const PATHS_SHOWN_WITH: MemoryScope = "project";

export const memoryKinds = (kind: MemoryKind): readonly MemoryKind[] => (EDIT_KINDS.includes(kind) ? EDIT_KINDS : [kind, ...EDIT_KINDS]);
export const memoryPlaceWord = (place: MemoryPlaceFilter): string => (place === "all" ? MEMORY_PLACE_ALL : MEMORY_PLACE_WORDS[place]);
export const memoryPlaceChoices = (places: readonly MemoryScope[]): (readonly [MemoryPlaceFilter, string])[] => [["all", MEMORY_PLACE_ALL], ...MEMORY_PLACE_ORDER.filter((s) => places.includes(s)).map((s) => [s, MEMORY_PLACE_WORDS[s]] as const)];
export interface MemoryPendingSaid { action: "add" | "replace" | "forget" | "retire"; origin: MemoryOrigin; source?: "message" | "file" | "web" | "tool"; n?: number }
export const MEMORY_PENDING_ACTION_WORDS: Readonly<Record<MemoryPendingSaid["action"], string>> = { add: "Remember", replace: "Change", forget: "Forget", retire: "Retire" };
const pendingSource = (p: MemoryPendingSaid): string =>
  p.source === "web" || (p.source === undefined && p.origin === "web") ? "From a web page" : p.source === "file" ? "From a file" : p.source === "tool" ? "From a tool" : p.n !== undefined ? `From your message ${p.n}` : "From your messages";
export const memoryPendingLine = (p: MemoryPendingSaid): string => (p.action === "add" ? pendingSource(p) : `${MEMORY_PENDING_ACTION_WORDS[p.action]}. ${pendingSource(p)}`);
export const memoryUnsupportedLine = (words: readonly string[]): string => `Not in your messages: ${words.join(", ")}`;
export const memoryUndoneText = (title: string): string => `Undone: ${title}`;
export const memoryTargets = (places: readonly MemoryScope[]): MemoryScope[] => MEMORY_PLACE_ORDER.filter((s) => places.includes(s) || (s === "path" && places.includes(PATHS_SHOWN_WITH)));
export const memoryAuthor = (n: MemoryNote): string | undefined => AUTHOR_WORDS.find(([who]) => n.author?.startsWith(who))?.[1];
export const memoryUses = (n: MemoryNote): string | undefined => (n.uses ? `used ${n.uses} ${n.uses === 1 ? "time" : "times"}` : undefined);
export const memoryMeta = (n: MemoryNote): string => [`${MEMORY_SCOPE_WORDS[n.scope]}, ${n.date}`, memoryAuthor(n), memoryUses(n)].filter(Boolean).join(", ");
export const memorySource = (evidence: string): string => `Source: ${evidence}`;
export const memoryVersionText = (v: MemoryVersion): string => (v.title === v.body ? v.body : `${v.title}: ${v.body}`);
export const memoryDay = (at: number): string => new Date(at).toISOString().slice(0, 10);
export const MEMORY_LOST_WORDS: Readonly<Record<MemoryLostHow, string>> = { changed: "Replaced elsewhere", forgotten: "Forgotten elsewhere", kept: "Changed elsewhere after you forgot it" };
export const memoryVersionLine = (v: MemoryVersion): string => [v.lost ? MEMORY_LOST_WORDS[v.lost] : "", v.at ? memoryDay(v.at) : ""].filter(Boolean).join(", ");
export const MEMORY_BRING_BACK = "Bring back";
export const memoryRestoreWord = (how: MemoryLostHow): string => (how === "kept" ? "Forget" : MEMORY_BRING_BACK);
export const memoryRetiredLine = (r: MemoryRetired): string => `Retired, ${MEMORY_SCOPE_WORDS[r.scope].toLowerCase()}`;
export const commaList = (typed: string): string[] => [...new Set(typed.split(",").map((t) => t.trim()).filter(Boolean))];

export const MEMORY_IN_PROJECT_FILES = "Notes in this project's files";

export interface MemoryGroup { scope: MemoryScope; heading: string; tag?: string; items: MemoryNote[] }

const headingOf = (n: MemoryNote): string => (n.inFiles ? MEMORY_IN_PROJECT_FILES : MEMORY_PLACE_WORDS[n.scope]);

interface HeadingGroup { scope: MemoryScope; untagged: MemoryNote[]; tags: Map<string, MemoryNote[]> }

export function memoryGroups(items: readonly MemoryNote[]): MemoryGroup[] {
  const headings = new Map<string, HeadingGroup>();
  for (const n of items) {
    const heading = headingOf(n), group = headings.get(heading) ?? { scope: n.scope, untagged: [], tags: new Map<string, MemoryNote[]>() }, tag = n.tags[0];
    headings.set(heading, group);
    if (!tag) group.untagged.push(n);
    else { const tagged = group.tags.get(tag) ?? []; tagged.push(n); group.tags.set(tag, tagged); }
  }
  return [...headings].flatMap(([heading, g]) => [...(g.untagged.length ? [{ scope: g.scope, heading, items: g.untagged }] : []), ...[...g.tags].map(([tag, tagged]) => ({ scope: g.scope, heading, tag, items: tagged }))]);
}

export type PendingAction = "accept" | "reject" | "compare" | "stop";
export interface PendingChoice { label: string; action: PendingAction }
const PLAIN_CHOICES: readonly PendingChoice[] = [{ label: "Keep", action: "accept" }, { label: "Dismiss", action: "reject" }];
const COMPARE_CHOICES: readonly PendingChoice[] = [{ label: "Compare on your model", action: "compare" }, { label: "Keep without comparing", action: "accept" }, { label: "Dismiss", action: "reject" }];
const COMPARING_CHOICES: readonly PendingChoice[] = [{ label: "Stop comparing", action: "stop" }];
export const pendingChoices = (item: { compare?: true; comparing?: true }): readonly PendingChoice[] => (item.comparing ? COMPARING_CHOICES : item.compare ? COMPARE_CHOICES : PLAIN_CHOICES);

export type SkillReviewItem = Extract<EngineEvent, { ev: "skill.review" }>["items"][number];
export const waitingSkills = (items: readonly SkillReviewItem[]): SkillReviewItem[] => items.filter((i) => i.kind === "change");
export const skillReviewCommand = (id: string, action: PendingAction): { cmd: "skill.review"; id: string; compare: true } | { cmd: "skill.review"; id: string; stop: true } | { cmd: "skill.review"; id: string; accept: boolean } =>
  action === "compare" ? { cmd: "skill.review", id, compare: true } : action === "stop" ? { cmd: "skill.review", id, stop: true } : { cmd: "skill.review", id, accept: action === "accept" };

export const HOSTED_SESSION_ENV = "NAVVIED_HOSTED_SESSION";
export const ACCOUNT_MEMORY_TITLE = "On all your computers";
export const ACCOUNT_MEMORY_SIGNED_OUT = "Sign in to keep notes for you on every computer.";
export const ACCOUNT_MEMORY_WAITING = "Waiting for another of your computers to come online.";
export const ACCOUNT_MEMORY_PAUSED = "Notes for you are not in step with your other computers yet.";
export const ACCOUNT_MEMORY_LOST = "None of the computers that could read your shared notes is on your account now.";
export const ACCOUNT_MEMORY_RESTART = "Start new shared notes on this computer";
export const ACCOUNT_MEMORY_RESTART_HINT = "Notes shared before cannot be read here.";
export const ACCOUNT_MEMORY_RESTART_BUTTON = "Start new notes";
export const ACCOUNT_MEMORY_SHARED = "Shared on all your computers";
export const accountMemoryNotes = (n: number): string => `${n} ${n === 1 ? "note" : "notes"} for you`;
export const accountMemoryOn = (n: number): string => `On. ${n} ${n === 1 ? "note" : "notes"} for you are shared.`;
export const CLOUD_MEMORY_LOCKED = "Unlock them on one of your computers.";
export const CLOUD_MEMORY_ASKS = "A cloud session asks for them";
export const CLOUD_MEMORY_UNLOCK = "Unlock";
export const cloudSessionCode = (code: string): string => `This session's code: ${code}`;
export const cloudAskCode = (code: string): string => `Code: ${code}. Check it matches the code in that session.`;
