import type { ApartWork } from "./apart.ts";
import type { KnownHelper } from "./known-helpers.ts";
import type { ChildEnv } from "./process-start.ts";
import type { Repository } from "./repository.ts";
import type { FileState } from "./tools/file-state.ts";
import type { ShellState } from "./tools/shell-state.ts";
import type { Backend } from "./backend.ts";
import type { Denial } from "./sandbox/denial.ts";
import type { Sandbox } from "./sandbox/index.ts";
import type { CodeSense } from "./code/index.ts";
import type { Jobs } from "./jobs.ts";
import type { MemoryPaths } from "./memory.ts";
import type { CheckStart } from "./declared-checks.ts";
import type { SkillInfo } from "./skills.ts";
import type { SkillBook } from "./skill-book.ts";
import type { CompareChange, CompareHold } from "./change-compare.ts";
import type { Media } from "./media/media.ts";
import type { MediaFile } from "./media/shelf.ts";
import type { Need } from "./media/types.ts";
import type { Effort, ScreenReason, EngineEvent, PermMode, PictureInfo, PromptFrom, QuestionItem, ScreenAsk, ScreenOutcome, TeamTaskStatus, UploadAsk, RestoreEntry } from "@navvied/protocol";
import type { Timing } from "./schedule-when.ts";
import type { PeerAnswer } from "./a2a/client.ts";

export type Role = "system" | "user" | "assistant" | "tool";

export interface ToolCall { id: string; name: string; arguments: string }
export type Part = { type: "text"; text: string } | { type: "image"; mime: string; data: string } | { type: "file"; name: string; mime: string; data: string };

export interface Message {
  role: Role;
  content?: string | Part[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  origins?: string[];
  person?: true;
  outside?: true;
  typed?: string;
  summary?: true;
  context?: true;
}

export type JsonSchema = Record<string, unknown>;
export interface RecallHit { id: string; title: string; snippet: string; updated: number; n: number }
export interface Recall {
  search(query: string, limit: number): RecallHit[] | Promise<RecallHit[]>;
  notice?(): string | undefined;
  read(id: string): { k: string; text: string }[] | undefined;
  recent(limit: number): { id: string; title: string; updated: number }[];
}
export interface ScheduleJob { id: string; name: string; prompt: string; when: string; tz?: string; mode: "plan" | "auto"; enabled: boolean; next?: number; lastOutcome?: "ok" | "failed" | "missed" | "running"; lastAt?: number }
export interface ScheduleRun { at: number; outcome: "ok" | "failed" | "missed" | "running"; due?: number; note?: string }
export interface ScheduleInput { name: string; prompt: string; timing: Timing; tz?: string; mode: "plan" | "auto" }
export interface Queued { queued: true }
export interface ScheduleBackend {
  about: string;
  now(): number;
  maxJobs?: number;
  canChange: boolean;
  list(): Promise<ScheduleJob[] | string>;
  create(input: ScheduleInput, origins?: readonly string[]): Promise<ScheduleJob | string>;
  update(id: string, change: Partial<ScheduleInput>, origins?: readonly string[]): Promise<ScheduleJob | string>;
  setEnabled(id: string, enabled: boolean, origins?: readonly string[]): Promise<ScheduleJob | string>;
  remove(id: string): Promise<true | string>;
  runs(id: string): Promise<ScheduleRun[] | string>;
  run(id: string, origins?: readonly string[]): Promise<true | Queued | string>;
  cancel(id: string): Promise<true | string>;
}
export interface ToolSpec { name: string; description: string; parameters: JsonSchema }

export interface ModelRequest {
  system: string;
  messages: Message[];
  tools: ToolSpec[];
  effort?: string;
  conversation?: string;
}

export interface ModelReply {
  content: string;
  calls: ToolCall[];
  finish: string;
  usage?: TokenUsage;
}

export interface TokenUsage { prompt: number; completion: number; cacheRead?: number; cacheWrite?: number }

export interface RetryInfo { reason: string; attempt: number; of: number; inSeconds: number }

export interface TryBudget { tries: number; waitedMs: number }

export interface CallHandlers { retry?: (info: RetryInfo) => void; budget?: TryBudget }

export interface StreamHandlers {
  text(delta: string): void;
  thought(delta: string): void;
  toolStarted(id: string, name: string): void;
  toolWriting?(piece: string): void;
  toolWritten?(call: ToolCall): void;
  retry?(info: RetryInfo): void;
  calling?(target: ModelTarget): void;
  budget?: TryBudget;
}

export interface ModelTarget { model: string; host: string }

export type EngineLogEntry = { conversation: string } & (
  | { at: "prompt"; qid?: string }
  | ({ at: "model_call" } & ModelTarget)
  | { at: "first_token"; ms: number }
  | { at: "retry"; reason: string; attempt: number; of: number }
  | { at: "error"; msg: string }
  | { at: "turn_end"; stop: string; ms: number }
  | { at: "declared_check"; check: string; passed: boolean; timedOut?: true; unconfined?: true }
  | { at: "save_failed"; error: string }
  | { at: "summary_ahead_failed"; error: string }
);

export interface Provider {
  readonly readsPdf?: boolean;
  readonly retries?: true;
  stream(req: ModelRequest, signal: AbortSignal, on: StreamHandlers): Promise<ModelReply>;
  complete(system: string, user: string, signal: AbortSignal, on?: CallHandlers): Promise<string>;
}

export interface WebProxy { url: string; token: string }

export interface ComputerCall {
  action: "capture" | "click" | "type" | "key" | "scroll" | "list" | "wait" | "drag";
  app?: string;
  target?: number;
  text?: string;
  keys?: string;
  x?: number;
  y?: number;
  button?: "right" | "middle";
  count?: 2;
  to?: number;
  to_x?: number;
  to_y?: number;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
  seconds?: number;
  mode?: "ax" | "som" | "vision";
}

export type ComputerCode = "background_unavailable" | "background_occluded" | "background_uipi_blocked" | "human_has_control" | "input_target_mismatch" | "permission_missing" | "blocked_by_policy";

export interface ComputerResult {
  reason?: ScreenReason;
  verdict: "delivered" | "unverified" | "refused";
  code?: ComputerCode;
  which?: string;
  next?: string;
  app?: string;
  tree?: string;
  image?: { mime: string; data: string };
}

export interface ComputerHelper {
  call(c: ComputerCall, signal?: AbortSignal, consent?: ComputerConsent, mode?: PermMode): Promise<ComputerResult>;
}

export type ComputerConsent = (ask: { app: string; about: "capture" | "input" | "foreground" }) => Promise<"once" | "app" | "no">;

export const AGENT_ACTIONS = ["list", "message", "wake", "stop", "assign", "plan", "approve", "refuse", "tasks", "add", "take", "update", "spawn", "close", "answer", "note", "withdraw", "watch"] as const;
export type AgentAct = (typeof AGENT_ACTIONS)[number];
export interface AgentRequest { action: AgentAct; to?: string; text?: string; task?: number; status?: TeamTaskStatus; after?: number[]; mode?: PermMode; model?: string; effort?: Effort; files?: string[]; group?: string }
export interface AgentControl { act(request: AgentRequest, from?: PromptFrom): string | Promise<string>; asker?(): string | undefined }

export interface Undone { label: string; changes: RestoreEntry[]; errors: string[]; kept: string[]; merged: string[]; large: string[] }

export interface ToolContext {
  home?: string;
  outside?: (text: string) => void;
  computer?: ComputerHelper;
  folder?: (tool: string) => string;
  folderRoot?: string;
  repository?: Repository;
  consent?: (ask: ScreenAsk) => Promise<"once" | "app" | "no">;
  keepOut?: (note: string, kind?: string) => void;
  keep?: <T extends { close(): void }>(key: string, make: () => T) => T;
  files?: FileState;
  likely?: readonly string[];
  code?: CodeSense;
  textChanged?: (path: string, before: string, after: string) => void;
  vision?: boolean;
  credentials?: () => { secrets: readonly string[]; origins: readonly string[] };
  show?: (part: Part) => void;
  shell?: ShellState;
  window?: number;
  cwd: string;
  root?: string;
  signal: AbortSignal;
  arrivals?: { any: AbortSignal; overdue: AbortSignal };
  emit: (e: EngineEvent) => void;
  allowPrivateNetwork: boolean;
  ownPages?: true;
  jobs: Jobs;
  env?: ChildEnv;
  backend?: Backend;
  sandbox?: Sandbox;
  unconfined?: true;
  recall?: Recall;
  search?: { url?: string; order?: string[]; navvied?: () => { server: string; token?: string } | undefined };
  webProxy?: WebProxy;
  schedule?: ScheduleBackend;
  colleagues?: AgentControl;
  origins?: readonly string[];
  media?: Media;
  skills?: () => SkillInfo[];
  memory?: MemoryPaths;
  said?: () => readonly string[];
  mode?: PermMode;
  untrusted?: boolean;
  seenOutside?: true;
  madeHere?: (file: string) => boolean;
  checks?: CheckStart;
  skillBook?: SkillBook;
  compare?: CompareChange;
  compareHeld?: CompareHold;
  skillApproval?: () => "ask" | "auto";
  live?: (chunk: string) => void;
  stopWork?: (id: string) => boolean;
  undo?: (everything: boolean) => Undone | undefined;
  report?: (meta: { code?: number | null; truncated?: boolean; timedOut?: boolean; background?: boolean; cached?: boolean; denied?: Denial; screen?: ScreenOutcome; picture?: PictureInfo; media?: MediaFile }) => void;
  call?: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string }>;
  helper?: (task: { description: string; prompt: string; agent?: string; background?: boolean; to?: string }, signal: AbortSignal) => Promise<string>;
  peers?: PeerBook;
  ask?: (questions: QuestionItem[], signal: AbortSignal) => Promise<string>;
  askSecret?: (question: string, signal: AbortSignal) => Promise<{ typed: string } | { why: string }>;
}

export interface PeerBook {
  names: string[];
  ask(name: string, message: string, context: string | undefined, signal: AbortSignal): Promise<PeerAnswer>;
}

export interface Tool extends ToolSpec {
  experimental?: true;
  needs?: Need;
  readOnly: boolean;
  givesWay?: true;
  goesOn?: true;
  keepsState?: true;
  beside?(args: Record<string, unknown>): "looks" | "works" | undefined;
  inPlan?: true;
  fromOutside?: true;
  askAfterOutside?: true;
  offeredWhen?(situation: { small: boolean; jobs: number; chat?: boolean; typable?: number; skills?: number; recall?: boolean; memory?: boolean; schedule?: boolean; colleagues?: boolean; skillBook?: boolean; computer?: boolean; code?: boolean; undo?: boolean }): boolean;
  fixArgs?(args: Record<string, unknown>): Record<string, unknown>;
  path?: { in: string; mayBeNew?: true };
  title(args: Record<string, unknown>): string;
  asks?(args: Record<string, unknown>, where: { cwd: string; root?: string }): { upload?: UploadAsk } | undefined;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

export interface SummaryReady { text: string; covers: number }
export interface SessionState { outsideSeen?: true; turnOpen?: true; rests?: true; summary?: SummaryReady; apart?: ApartWork[]; helpers?: KnownHelper[] }

export interface SessionStore {
  save(id: string, messages: Message[], state?: SessionState): void;
  load(id: string): Message[] | null;
  state?(id: string): SessionState | undefined;
  savedAt?(id: string): number;
  helpersOf?(id: string): SessionStore;
  remove?(id: string): void;
  list?(): SessionSummary[];
}

export interface SessionSummary { id: string; title: string; updated: number; messages: number; project?: string }
