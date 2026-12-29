import { OriginBook, OriginWork, joinedOrigins, originsOf } from "./origins.ts";
import { NotSaved } from "./file-lock.ts";
import { refusedForSize } from "./providers/size-refusal.ts";
import { MAX_ATTEMPTS, RetryProvider, type RetryOptions } from "./providers/retry.ts";
import { connectionDropped, ModelSilent, netFault } from "./providers/net.ts";
import { EmptyAnswer, ProviderError } from "./providers/provider-error.ts";
import { ChainFailed } from "./providers/fallback.ts";
import { STOPPED_PART_WAY, historyOf } from "./store.ts";
import { dirname, join, relative, resolve } from "node:path";
import { CHECK_STEP_ID, REFUSED, RecentIds, reordered, startsAnswerAgain, type McpPromptInfo, type ApprovalOption, type Command, type Effort, type EngineEvent, type FileNote, type ModelInfo, type PermMode, type PictureInfo, type PlanEntry, type QuestionItem, type PromptCommand, type SessionKind, type ScreenAsk, type UploadAsk, type PromptFrom, type PromptSender, type ScreenOutcome, type StopReason, type StoppedBy, type ToolOutcome, type TurnTokens } from "@navvied/protocol";
import { ALLOW, ALLOW_ALWAYS, DENY, EDIT, approvalOptions, onceOptions, type ApprovalAnswer } from "./approvals.ts";
import type { Checkpoint, Checkpoints } from "./checkpoints.ts";
import type { AgentEngine, Background, LentResult, LentSpec, LentTools } from "./contract.ts";
import { ConversationGate } from "./gate.ts";
import { KEEP_TAIL, compactMessages, estimateTokens, shouldCompact, summarise, withSummary } from "./context.ts";
import { AHEAD_AT, SummaryAhead } from "./summary-ahead.ts";
import { isPrivateHost } from "./tools/hosts.ts";
import { type CheckerSource, CodeSense } from "./code/index.ts";
import { type PathFound, pathForNew, pathFound } from "./tools/path-found.ts";
import { parseLenient } from "./lenient-json.ts";
import type { HookSaid, Hooks, PreVerdict } from "./hooks.ts";
import type { McpBrowse } from "./mcp-tools.ts";
import { inReach, keepRecord, outOfDateToTell, type OutOfDate, pendingEvent, pendingNotes, placeIn, proveTurnLessons, toldOutOfDate, type MemoryPaths, type Pending } from "./memory.ts";
import { STATE_WORDS } from "./state-words.ts";
import type { MediaFile, MediaShelf } from "./media/shelf.ts";
import { extractByModel, extractByRules, type Proposal } from "./memory-extract.ts";
import { personsWordsOf, unheardWords } from "./memory-support.ts";
import { approvalChange } from "./approval-change.ts";
import { Jobs } from "./jobs.ts";
import { MOST_QUESTIONS_PER_TURN, NOBODY_ANSWERS, QuestionBroker, answersText } from "./questions.ts";
import { isolate } from "./worktree.ts";
import { McpAnswers, type McpHost } from "./mcp-host.ts";
import { Sampler } from "./mcp-sampling.ts";
import { Elicitor } from "./mcp-elicit.ts";
import { jobLines, wakeText } from "./job-note.ts";
import type { EnvPolicy } from "./child-env.ts";
import { ChildEnv } from "./process-start.ts";
import { Redactor, hideIn, hideSecrets, redact, registerSecrets, secretsIn, secretsNow } from "./redact.ts";
import { originsIn } from "./tools/browser/credentials.ts";
import { forget, type ShellState } from "./tools/shell-state.ts";
import { modelSkills, skillsPrompt, type SkillInfo } from "./skills.ts";
import type { SkillBook } from "./skill-book.ts";
import type { CompareChange, CompareHold } from "./change-compare.ts";
import { messagesAsText, toolsInPrompt } from "./text-tools.ts";
import { TextToolCalls, dollarCommand } from "./text-tool-calls.ts";
import { localBackend, type Backend } from "./backend.ts";
import { CodeOffer, type CodeAfter } from "./code-offer.ts";
import { inMode, offeredIn } from "./permissions.ts";
import { approvalScope } from "./approval-scope.ts";
import { SETTINGS_RISK, commandPaths, judge, touchesSettings, type Judgement } from "./judge.ts";
import { ownedBy, type OwnFolders } from "./own-folders.ts";
import { DEFAULT_SETTING, Sandbox, type Denial, type Setting } from "./sandbox/index.ts";
import type { Repository } from "./repository.ts";
import { HELPER_WORDS } from "./helper-words.ts";
import { KeptFromNow, WorkApart, whyNotAgain, type ApartWork, type HelperTask } from "./apart.ts";
import { isConfined, profileTools } from "./profiles.ts";
import { personShell } from "./person-shell.ts";
import { hardBlock, nativePaths, type Paths, type Rules } from "./rules.ts";
import { homeFrom } from "./where.ts";
import { stepContext, systemPrompt, tellsDate, type StepContext } from "./prompt.ts";
import { noTokens, withCall } from "./turn-tokens.ts";
import { PLAN_TOOL_NAME, defaultTools } from "./tools/index.ts";
import { EXECUTE_CODE_TOOL } from "./tools/execute-code.ts";
import { PROMPTS, RESOURCES } from "./mcp-extras.ts";
import { browserHere } from "./tools/browser.ts";
import { COMPUTER_TOOL, computer } from "./tools/computer.ts";
import { INIT_NEEDS_A_PROJECT, INIT_REQUEST } from "./init-request.ts";
import { CUT_NOTE, cutNotice, cutWords } from "./connection-cut.ts";
import { Arrivals, FIRED, unlessFired } from "./arrivals.ts";
import { ANSWER_CUT, CUT_FOR_MESSAGE, INTERRUPTED, LEFT_BEHIND, PERSON_WROTE, WROTE_INSTEAD, WROTE_INSTEAD_OF_TYPING, helperGoesOn, stoppedNote, workGoesOn } from "./stop-words.ts";
import { ConversationTrail } from "./conversation-trail.ts";
import { checkStart, type CheckStart } from "./declared-checks.ts";
import { PASSED_CHECKS, PassedChecks } from "./passed-checks.ts";
import { rememberTool } from "./tools/remember.ts";
import { projectRootOf } from "./instructions.ts";
import { changedPaths, FILE_WRITERS, mapText, textOf, touchedPaths } from "./tools/changed.ts";
import { FileState } from "./tools/file-state.ts";
import { SPILL_DIR, abs, outputBudget, run, withinBudget } from "./tools/util.ts";
import { receive } from "./attachments.ts";
import { Vault } from "./redact.ts";
import { WEB_ALIASES } from "./tools/web-names.ts";
import { PageCache } from "./tools/web-cache.ts";
import { tmpdir } from "node:os";
import { AGENT_TOOL_NAME, agentTool } from "./tools/agent.ts";
import { ASK_TOOL_NAME } from "./tools/ask.ts";
import { ASK_AGENT_TOOL_NAME, askAgentTool } from "./tools/ask-agent.ts";
import { STALE_AFTER_STEPS, TODO_TOOL_NAME, parseTodos, staleNote, unfinished } from "./tools/todo.ts";
import { Outside, fromOutsideName, withOrigin } from "./taint.ts";
import { sourceOf, untrusted } from "./tools/untrusted.ts";
import type { AgentDef } from "./agents.ts";
import type { Media } from "./media/media.ts";
import { REPEAT_CLOSED, REPEAT_WARN, RepeatWatch, TextRepeatWatch, repeatNote, stepClosedNote, stepKey, callRepeatNote, textRepeatNote, thoughtRepeatNote } from "./repeat-watch.ts";
import type { AgentControl, ComputerHelper, EngineLogEntry, Message, ModelReply, Part, PeerBook, Provider, Recall, ScheduleBackend, SessionState, SessionStore, Tool, ToolCall, ToolContext, WebProxy } from "./types.ts";

interface McpPrompts { prompts(): Promise<McpPromptInfo[]>; prompt(server: string, name: string, args: Record<string, string>, signal: AbortSignal): Promise<string> }

type ApprovalAsk = { title: string; options: ApprovalOption[]; tool: string; screen?: ScreenAsk; upload?: UploadAsk; change?: Extract<EngineEvent, { ev: "approval" }>["change"]; risk?: string; settings?: true; personOnly?: true };

export interface ModelSwitch {
  models: ModelInfo[];
  current: string;
  efforts?: Effort[];
  use(id: string): { provider: Provider; window: number; small?: boolean; efforts?: Effort[]; persona?: string; reference?: string; vision?: boolean } | { error: string };
}

export interface EngineOptions {
  provider: Provider;
  codeOffer?: { mode?: "auto" | "always"; after?: CodeAfter };
  retry?: RetryOptions;
  attachments?: string;
  efforts?: Effort[];
  vision?: boolean;
  cwd: string;
  window: number;
  small?: boolean;
  emit: (event: EngineEvent) => void;
  log?: (entry: EngineLogEntry) => void;
  store?: SessionStore;
  sessionId?: string;
  persona?: string;
  secrets?: string[];
  reference?: string;
  instructions?: (request: { userText: string; touched: readonly string[]; small: boolean; conversation: string }) => string | undefined;
  prepare?: (request: { userText: string; conversation: string }) => Promise<void>;
  checkpoints?: Checkpoints;
  tools?: Tool[];
  applyPatch?: "auto" | "on" | "off";
  backend?: Backend;
  noQuestions?: boolean;
  escalate?: (question: ApprovalAsk) => Promise<ApprovalAnswer>;
  attended?: () => boolean;
  askWaitMs?: number;
  recall?: Recall;
  schedule?: ScheduleBackend;
  colleagues?: AgentControl;
  originBook?: OriginBook;
  bornOf?: readonly string[];
  gate?: ConversationGate;
  computer?: ComputerHelper | (() => ComputerHelper | undefined);
  toolFolder?: (tool: string) => string;
  toolFolderRoot?: () => string;
  repository?: Repository;
  shelf?: MediaShelf;
  allowPrivateNetwork?: boolean;
  peers?: PeerBook;
  outside?: true;
  within?: true;
  heartbeatMs?: number;
  summaryPauseMs?: number;
  code?: CodeSense;
  trusted?: () => boolean;
  checkers?: CheckerSource;
  now?: () => Date;
  switcher?: ModelSwitch;
  own?: (conversation: string) => { model?: string; effort?: Effort } | undefined;
  search?: { url?: string };
  webProxy?: WebProxy;
  media?: Media;
  skills?: () => SkillInfo[];
  held?: () => readonly { name: string; dir: string }[];
  ownFolders?: (conversation: string) => OwnFolders;
  hooks?: Hooks;
  agents?: AgentDef[];
  rules?: Rules;
  memory?: (conversation: string) => MemoryPaths;
  memoryExtract?: "off" | "rules" | "model";
  env?: EnvPolicy;
  home?: string;
  jobsDir?: string;
  backgroundChanged?: () => void;
  wake?: boolean;
  wakeGapMs?: number;
  toolOn?: (name: string) => boolean;
  skillBook?: SkillBook;
  compare?: CompareChange;
  compareHeld?: CompareHold;
  skillApproval?: () => "ask" | "auto";
  kind?: SessionKind;
  sandboxed?: boolean;
  confinement?: { setting?: () => Partial<Setting>; hide?: () => string[]; protect?: () => string[]; repositories?: () => readonly Repository[]; ready?: Promise<unknown> };
  model?: ModelInfo;
}

type LogLine = EngineLogEntry extends infer E ? (E extends unknown ? Omit<E, "conversation"> : never) : never;
const LOGGED_ERROR_CHARS = 300;
const THE_MODEL = "The model";

const WORK = "work";

interface Apart { stop: AbortController; id?: string }
interface Queued { qid?: string; text: string; images: NonNullable<PromptCommand["images"]>; attached?: string; parts?: Part[]; files?: FileNote[]; from?: PromptFrom; grants?: readonly string[]; person?: true; apart?: string }

function exampleArguments(schema: Record<string, unknown>): string {
  const props = (schema.properties ?? {}) as Record<string, { type?: string }>;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : Object.keys(props).slice(0, 2);
  const sample = (type: string | undefined): string => (type === "number" ? "0" : type === "boolean" ? "true" : '"..."');
  return `{${required.map((k) => `"${k}": ${sample(props[k]?.type)}`).join(", ")}}`;
}

const ALIASES: Record<string, string> = { ...WEB_ALIASES, bash: "Bash", shell: "Bash", terminal: "Bash", run: "Bash", execute_bash: "Bash", run_command: "Bash", exec: "Bash", sh: "Bash" };
const squash = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");

const ANSWERED = "[The person answered. Do it.]";
const NOBODY_NOTE = "[Nobody can answer. Pick the most reasonable option, say what you assumed, and do it.]";
const TODO_OPEN = "[The task list still has open steps. Do them, or say what blocks you.]";
const EXTRA = new Set(["WebSearch", "WebFetch", "Agent", "Agents", "Remember", "Recall", "SkillManage", "TodoWrite", "Schedule", "Transcribe", "Speak", "MakeImage", "MakeVideo", "LookAt", "Watch", "Browser", "NotebookEdit", RESOURCES, PROMPTS, COMPUTER_TOOL, ASK_AGENT_TOOL_NAME]);

export const SMALL_WINDOW = 40_000;
const LONGEST_WAKE_GAPS = 30;
const newsKey = (text: string): string => String(Bun.hash(text.replace(/\d+(?:\.\d+)?/g, "#")));
const STALE_CAPTURE_SHARE = 0.1;
const WAKE_GAP_MS = 2000;
const LIVE_EVERY_MS = 150;
const LIVE_MOST = 200_000;
const NOT_FOR_PROGRAMS = new Set([AGENT_TOOL_NAME]);
const HELPER_RULE = "Answer with what you found, with file paths and line numbers. No preamble and no list of what you did.";
const NOT_FOR_HELPERS = new Set([AGENT_TOOL_NAME, ASK_TOOL_NAME, TODO_TOOL_NAME, COMPUTER_TOOL, ASK_AGENT_TOOL_NAME]);

const typedByPerson = (sender: PromptSender): boolean => sender.from === undefined && sender.writer !== "model";


const asParts = (q: Queued): string | Part[] => {
  const text = [q.text, q.attached].filter(Boolean).join("\n\n");
  const rest: Part[] = [...q.images.map((i) => ({ type: "image" as const, mime: i.mime, data: i.data })), ...(q.parts ?? [])];
  return rest.length ? [...(text ? [{ type: "text" as const, text }] : []), ...rest] : text;
};

const refusesEffort = (e: unknown): boolean => (e as { status?: number } | undefined)?.status === 400 && /effort|reasoning|unknown (parameter|field|argument|name)|unrecognized (parameter|field|request argument)|unsupported (parameter|field)|extra inputs|additional properties|not permitted/i.test(e instanceof Error ? e.message : "");

const CUT_FINISHES: ReadonlySet<string> = new Set(["length", "max_tokens", "max_output_tokens", "model_length"]);
const DEAF_GRACE_MS = 2000;
const isReport = (q: Queued): boolean => !q.person && !q.from && !q.qid;
const CUT_BY_LIMIT_NOTE = "[Your last answer hit the output limit. Do not apologise, recap or repeat yourself. Break the remaining work into smaller pieces.]";
const CUT_CALL_NOT_RUN = "[not run: the answer was cut by the output limit]";
const RECOVERIES_WITHOUT_PROGRESS = 3;
const BLOCKED_FINISHES: ReadonlySet<string> = new Set(["content_filter", "content-filter", "safety", "refusal", "recitation", "prohibited_content", "blocklist", "spii", "sensitive"]);
const BLOCKED_SAID = "The model's service blocked this answer. Ask in other words, or choose another model.";
const ONLY_THOUGHT_NOTE = "[You thought, but gave no answer and used no tool. Give your answer now, or go on with a tool.]";
type Stuck = "repeats" | "cut" | "silent";
const STUCK_SAID: Readonly<Record<Stuck, string>> = {
  repeats: "Stopped: the model kept repeating itself and could not get past it. Send a message to go on, or choose another model.",
  silent: "Stopped: the model thought but gave no answer every time. Send a message to go on, or choose another model.",
  cut: "Stopped: the model's answer was cut by its output limit every time. Ask for a smaller piece, or raise the model's output limit.",
};
const isWhole = (call: ToolCall): boolean => { try { const args: unknown = JSON.parse(call.arguments || "{}"); return typeof args === "object" && args !== null; } catch { return false; } };
const LATE_ERRORS_MS = 5_000;
const SHORTENED_LEAST = 2_000;
const SHORTENED_NOTE = "\n[... cut out here: the whole result did not fit the model's context; ask for a smaller part ...]\n";
const FINISHED_STOPS: ReadonlySet<StopReason> = new Set(["end_turn", "stuck"]);
const refusesTools = (e: unknown): boolean => (e as { status?: number } | undefined)?.status === 400 && /does not support tools|tools? (is|are)? ?not supported|no tool (support|calling)/i.test(e instanceof Error ? e.message : "");

const BLIND = "This model cannot see pictures, so they were not sent.";
const REFUSES_PICTURES = /image|picture|vision|multimodal|multi-modal|modalit/i;

const retrying = (p: Provider, o?: RetryOptions): Provider => (p.retries ? p : new RetryProvider(p, o));

function hideArguments(args: string, hide: (t: string) => string): string {
  const parsed = parseLenient(args);
  return parsed ? JSON.stringify(hideIn(parsed, hide)) : hide(args);
}

function attempt<T>(fn: () => T): T | undefined {
  try { return fn(); } catch { return undefined; }
}

const TARGETS_NAMED = 5;
const COMMAND_SHOWN = 300;
const LOOKS_LIKE_A_PATH = /^[~.]|[/\\]/;
const outsideRisk = (command: string, cwd: string, home: string, hide: (text: string) => string): string => {
  const named = [...new Set(commandPaths(command, cwd, home).filter((n) => n.unknown === undefined && LOOKS_LIKE_A_PATH.test(n.word)).map((n) => n.path))].slice(0, TARGETS_NAMED);
  return hide(`Its own output says the sandbox stopped it. Outside the sandbox it runs with your rights ${named.length ? `and names ${named.join(", ")}` : `as: ${command.slice(0, COMMAND_SHOWN)}`}.`);
};

export class Engine implements AgentEngine, LentTools {
  sessionId: string;
  readonly #o: Required<Pick<EngineOptions, "provider" | "cwd" | "window" | "emit" | "allowPrivateNetwork">> & EngineOptions;
  readonly #tools: Tool[];
  #trail: ConversationTrail;
  #checks: CheckStart;
  get #on(): Tool[] {
    const on = this.#o.toolOn, media = this.#o.media;
    return (on ? this.#tools.filter((t) => on(t.name)) : this.#tools.filter((t) => !t.experimental)).filter((t) => !t.needs || media?.has(t.needs)).filter((t) => t.name !== COMPUTER_TOOL || this.#computer !== undefined);
  }
  #computer: ComputerHelper | undefined;
  #askComputer(): ComputerHelper | undefined {
    const c = this.#o.computer;
    return typeof c === "function" ? attempt(c) : c;
  }
  readonly #disposers: (() => void)[] = [];
  readonly #kept = new Map<string, { close(): void }>();
  #loading: Promise<void>[] = [];
  readonly #connections: (McpPrompts & Partial<McpBrowse>)[] = [];
  readonly #gate: ConversationGate;
  #programWrites: Promise<unknown> = Promise.resolve();
  readonly #questions = new QuestionBroker();
  readonly #mcpAnswers: McpAnswers;
  readonly #expired = new Map<string, QuestionItem[]>();
  #asked = 0;
  #todos: PlanEntry[] = [];
  #sinceTodo = 0;
  #continued = false;
  #questioned = false;
  #questionEnd: "none" | "answered" | "nobody" = "none";
  #sinceAnswer = 0;
  readonly #background = new Map<string, AbortController>();
  readonly #helpers = new Set<Promise<void>>();
  readonly #apart = new WorkApart(() => this.#o.backgroundChanged?.());
  #readsAnswer = false;
  #leaving = false;
  #relay: Promise<unknown> = Promise.resolve();
  readonly #queue: Queued[] = [];
  #wantModel: string | undefined;
  #ownTaken: string | undefined;
  #messages: Message[] = [];
  readonly #codeOffer: CodeOffer;
  get #kind(): SessionKind { return this.#o.kind ?? "agent"; }
  #effort: Effort | undefined;
  #provider: Provider;
  #window: number;
  #small: boolean;
  #vision: boolean | undefined;
  readonly #files = new FileState();
  #pictures: { part: Part; call: string }[] = [];
  readonly #keptOut = new Map<Message, string>();
  readonly #keptView = new WeakMap<Message, Message>();
  #turnOpen = false;
  readonly #arrivals = new Arrivals();
  #reports: Queued[] = [];
  #stoppedBy: StoppedBy = "person";
  #restsAfterStop = false;
  #restedBefore = false;
  #saveFailed = false;
  readonly #notes = new Map<string, string>();
  readonly #kinds = new Map<string, string>();
  readonly #keptKind = new Map<Message, string>();
  #persona: string | undefined;
  #reference: string | undefined;
  #model: string | undefined;
  #efforts: Effort[] | undefined;
  readonly #noEffort = new Set<string>();
  readonly #noTools = new Set<string>();
  #busy = false;
  readonly #qids = new RecentIds();
  #turnQid: string | undefined;
  #turnFrom: PromptFrom | undefined;
  #turnTokens: TurnTokens = noTokens();
  #hooked = false;
  #learnedTo = 0;
  #noting: string[] = [];
  #keptByModel = false;
  #pendingSeen: Set<string> | undefined;
  #programTurnEnding: Promise<void> | undefined;
  #stopHooked = false;
  #cancelled = false;
  readonly #origins: OriginWork;
  readonly #jobs: Jobs;
  readonly #sandbox: Sandbox;
  #watchWakes = 0;
  readonly #newsTold = new Map<string, number>();
  #wokeAt = -Infinity;
  #wakeTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #ahead: SummaryAhead;
  readonly #code: CodeSense | undefined;
  #hosted = false;
  readonly #vault = new Vault();
  readonly #typed = new Set<string>();
  #handedSecrets = false;
  #hidden = new WeakMap<Message, Message>();
  #hiddenFor = "";
  readonly #shell: ShellState = {};
  readonly #paths: Paths;
  readonly #offered = new Set<string>();
  readonly #told = new Map<keyof StepContext, string>();
  readonly #touched = new Set<string>();
  readonly #closing = new AbortController();
  #abort = new AbortController();
  #lastContext = 0;
  #written = new Set<string>();
  #checkpoint: Checkpoint | undefined;
  #running: Promise<void> = Promise.resolve();
  #heartbeat: ReturnType<typeof setInterval> | undefined;

  constructor(opts: EngineOptions) {
    this.#paths = { ...nativePaths, home: opts.home ?? homeFrom() };
    this.#o = { allowPrivateNetwork: false, ...opts };
    this.#computer = this.#askComputer();
    this.#codeOffer = new CodeOffer(opts.codeOffer?.after, opts.codeOffer?.mode === "always");
    this.#provider = retrying(opts.provider, opts.retry);
    this.#mcpAnswers = new McpAnswers(
      new Sampler({
        run: async (system, messages, signal, text) => (await this.#provider.stream({ system, messages, tools: [] }, AbortSignal.any([signal, this.#abort.signal]), { text, thought: () => undefined, toolStarted: () => undefined })).content,
        model: () => this.#model ?? "the model in use",
        attended: () => this.#canAsk(),
        bypass: () => this.#mode === "bypass",
        approve: (ask) => this.#approve(ask),
        hide: (text) => this.#vault.hide(text, this.#secrets()).text,
      }),
      new Elicitor({
        ask: (questions, signal, server) => this.#question(questions, AbortSignal.any([signal, this.#abort.signal]), `mcp:${server}`),
        attended: () => this.#canAsk(),
        secret: (value) => { this.#typed.add(value); },
      }),
    );
    this.#window = opts.window;
    this.#small = opts.small === true;
    this.#vision = opts.vision;
    registerSecrets(opts.secrets ?? []);
    this.#persona = opts.persona;
    this.#reference = opts.reference;
    this.#model = opts.switcher?.current;
    this.#efforts = opts.switcher?.efforts ?? opts.efforts;
    this.#tools = profileTools(opts.kind ?? "agent", [...(opts.tools ?? defaultTools({ applyPatch: opts.applyPatch })), ...(opts.computer !== undefined && !opts.tools?.some((t) => t.name === COMPUTER_TOOL) ? [computer] : [])], { sandboxed: opts.sandboxed === true }).map((t) => (t.name === AGENT_TOOL_NAME && opts.agents?.length ? agentTool(opts.agents) : t));
    if (opts.peers?.names.length && (opts.kind ?? "agent") === "agent") this.#tools.push(askAgentTool(opts.peers.names));
    this.sessionId = opts.sessionId ?? crypto.randomUUID();
    this.#origins = new OriginWork(opts.originBook ?? new OriginBook(), () => this.#refuseRemoved(), opts.bornOf);
    this.#gate = opts.gate ?? new ConversationGate(this.#origins.book);
    this.#jobs = new Jobs((e) => { this.#emit(e); this.#o.backgroundChanged?.(); }, Date.now, { session: this.sessionId, ...(opts.jobsDir ? { dir: opts.jobsDir } : {}), env: () => ChildEnv.scrubbed(process.env, opts.env), onNews: () => this.#wakeNow(), ...(opts.wake ? { wake: true } : {}), origins: { atWork: () => this.#origins.current(), allows: (of) => this.#origins.book.allows(of), hold: (of) => this.#origins.hold(of) } });
    this.#sandbox = new Sandbox({ home: this.#paths.home!, setting: () => ({ ...DEFAULT_SETTING, ...opts.confinement?.setting?.() }), extra: () => [this.#attachmentDir()], ...(opts.confinement?.hide ? { hide: opts.confinement.hide } : {}), ...(opts.confinement?.protect ? { protect: opts.confinement.protect } : {}), ...(opts.confinement?.repositories ? { repositories: opts.confinement.repositories } : {}), ...(opts.ownFolders ? { own: () => opts.ownFolders!(this.sessionId) } : {}), ...(opts.sandboxed ? { nested: true } : {}) });
    const kept = opts.sessionId ? opts.store?.state?.(opts.sessionId) : undefined;
    this.#trail = this.#newTrail(kept);
    this.#checks = this.#freshChecks();
    if (opts.sessionId && opts.store) { this.#messages = opts.store.load(opts.sessionId) ?? []; this.#restoreTodos(); }
    this.#code = opts.code ?? (this.#kind === "agent" && !opts.outside && (!opts.backend || opts.backend.id === "local") ? new CodeSense({ cwd: opts.cwd, repository: opts.repository, checkers: opts.checkers, tell: (msg) => this.#emit({ ev: "notice", msg }), sandbox: this.#sandbox, env: opts.env, trusted: opts.trusted }) : undefined);
    this.#ahead = new SummaryAhead({
      make: async (messages, signal) => hideSecrets(await summarise(messages, this.#provider, signal), this.#secrets()),
      ready: () => this.#save(),
      failed: (e) => this.#log({ at: "summary_ahead_failed", error: e instanceof Error ? e.message : String(e) }),
    }, opts.summaryPauseMs);
    this.#ahead.restore(this.#messages, kept?.summary);
    this.#restoreApart(kept);
    const every = opts.heartbeatMs ?? 15_000;
    if (every > 0) {
      this.#heartbeat = setInterval(() => { if (this.#busy) this.#emit({ ev: "alive" }); }, every);
      this.#heartbeat.unref?.();
    }
    if (!opts.gate) this.#emit({ ev: "session", id: this.sessionId });
    this.#jobs.recover();
    if (!opts.gate) this.#announce();
    if (kept?.turnOpen) this.#emit({ ev: "notice", msg: STOPPED_PART_WAY });
    if (this.#messages.length) this.#emit({ ev: "usage", ctx: estimateTokens(this.#messages), win: this.#window, out: 0 });
    queueMicrotask(() => { this.#takeUpApart(); });
  }

  handle(cmd: Command, grant?: string): void {
    switch (cmd.cmd) {
      case "prompt": return this.#prompt(cmd, originsOf(grant), typedByPerson(cmd));
      case "cancel": return this.#cancel(cmd.by);
      case "job.stop": if (!this.#jobs.stop(cmd.id)) this.#stopApart(cmd.id); return;
      case "unsend": return this.#unsend(cmd.qid);
      case "queue.order": return this.#orderQueue(cmd.qids);
      case "approve": if (this.#takesPartInTheTurn(grant)) this.#gate.approvals.answer(cmd.id, cmd.optionId, cmd.input, cmd.unasked, grant); return;
      case "answer": if (this.#takesPartInTheTurn(grant)) this.#answered(cmd.id, cmd.answers, originsOf(grant)); return;
      case "compact": return this.#compactCommand();
      case "init": if (this.#kind === "agent") this.#prompt({ cmd: "prompt", text: INIT_REQUEST }, originsOf(grant), false); else { this.#emit({ ev: "error", msg: INIT_NEEDS_A_PROJECT }); this.#emit({ ev: "done", stop: "error" }); } return;
      case "model": return this.#useModel(cmd.id);
      case "effort": return this.#setEffort(cmd.level);
      case "mode": if (this.#kind === "agent") { this.#gate.mode.choose(cmd.mode, originsOf(grant)); this.#announce(); } return;
      case "load": return this.#load(cmd.id);
      case "sessions": return this.#emit({ ev: "sessions", items: this.#o.store?.list?.() ?? [] });
      case "checkpoints": return this.#listCheckpoints();
      case "restore": return this.#restore(cmd.id, cmd.preview === true);
      case "mcp.prompts": void this.#mcpPrompts(); return;
      case "mcp.prompt": void this.#mcpPrompt(cmd, originsOf(grant)); return;
      case "mcp.resources": void this.#mcpResources(cmd.server); return;
      case "mcp.resource": void this.#mcpResource(cmd.server, cmd.uri); return;
      case "mcp.tools": void this.#mcpTools(cmd.query, cmd.server); return;
    }
  }

  async #mcpPrompts(): Promise<void> {
    await Promise.all(this.#loading.splice(0));
    this.#emit({ ev: "mcp.prompts", items: (await Promise.all(this.#connections.map((c) => c.prompts().catch(() => [])))).flat() });
  }

  async #mcpResources(server?: string): Promise<void> {
    await Promise.all(this.#loading.splice(0));
    const got = await Promise.all(this.#connections.map((c) => c.resources?.(server)));
    const problems = got.flatMap((g) => g?.problems ?? []);
    this.#emit({ ev: "mcp.resources", items: got.flatMap((g) => g?.items ?? []), ...(problems.length ? { problems } : {}) });
  }

  async #mcpResource(server: string, uri: string): Promise<void> {
    await Promise.all(this.#loading.splice(0));
    let why = `No connected program "${server}" has documents.`;
    for (const c of this.#connections) {
      if (!c.readResource) continue;
      try { this.#emit({ ev: "mcp.resource", server, uri, contents: await c.readResource(server, uri, this.#closing.signal) }); return; }
      catch (e) { why = e instanceof Error ? e.message : String(e); }
    }
    this.#emit({ ev: "error", msg: `The document could not be read: ${why}` });
  }

  async #mcpTools(query?: string, server?: string): Promise<void> {
    await Promise.all(this.#loading.splice(0));
    const got = this.#connections.map((c) => c.find?.(query, server));
    this.#emit({ ev: "mcp.tools", query: query ?? "", items: got.flatMap((g) => g?.items ?? []).slice(0, 50), total: got.reduce((n, g) => n + (g?.total ?? 0), 0) });
  }

  get #mode(): PermMode { return this.#gate.mode.current; }

  set #mode(next: PermMode) { this.#gate.mode.choose(next, this.#origins.current()); }

  #takesPartInTheTurn(grant: string | undefined): boolean {
    if (!this.#origins.book.allows(originsOf(grant))) return false;
    if (this.#busy) this.#origins.atWorkOn(originsOf(grant));
    return true;
  }

  async #mcpPrompt(cmd: Extract<Command, { cmd: "mcp.prompt" }>, grants: readonly string[]): Promise<void> {
    await Promise.all(this.#loading.splice(0));
    const offers = await Promise.all(this.#connections.map(async (c) => ((await c.prompts().catch(() => [])).some((p) => p.server === cmd.server && p.name === cmd.name) ? c : undefined)));
    const from = offers.find((c) => c !== undefined);
    if (!from) { this.#emit({ ev: "error", msg: `No connected program "${cmd.server}" has a prompt "${cmd.name}".` }); return; }
    try { this.#prompt({ cmd: "prompt", text: await from.prompt(cmd.server, cmd.name, cmd.args ?? {}, this.#closing.signal) }, grants, false); }
    catch (e) { this.#emit({ ev: "error", msg: `The prompt "${cmd.name}" could not be fetched: ${e instanceof Error ? e.message : String(e)}` }); }
  }

  get mcpHost(): McpHost { return this.#mcpAnswers; }

  addTools(tools: Tool[], dispose?: () => void): void {
    for (const t of tools) if (!this.#tools.some((x) => x.name === t.name)) this.#tools.push(t);
    if (dispose) this.#disposers.push(dispose);
  }

  loadTools(load: Promise<{ tools: Tool[]; close(): void; problems?: { server: string; reason: string; signin?: true }[] } & Partial<McpPrompts> & Partial<McpBrowse>>): void {
    this.#loading.push(load.then((c) => {
      if (this.#closing.signal.aborted) { attempt(() => c.close()); return; }
      this.addTools(c.tools, () => c.close());
      if (c.prompts && c.prompt) this.#connections.push({ prompts: c.prompts, prompt: c.prompt, ...(c.resources ? { resources: c.resources } : {}), ...(c.readResource ? { readResource: c.readResource } : {}), ...(c.find ? { find: c.find } : {}) });
      for (const p of c.problems ?? []) {
        this.#emit({ ev: "notice", msg: `The connected program "${p.server}" could not be used: ${p.reason}` });
        if (p.signin) this.#emit({ ev: "mcp.signin", server: p.server, state: "needed" });
      }
    }, () => undefined));
  }

  programHeard(text: string, origins: readonly string[], sender: PromptSender = {}): void {
    const begins = !this.#busy;
    if (begins) {
      this.#busy = true;
      this.#cancelled = false;
      this.#abort = new AbortController();
      this.#origins.turnBegins();
      this.#computer = this.#askComputer();
      this.#pendingSeen = new Set(this.#pendingNow().map((p) => p.id));
    } else this.#gate.outside.say(text);
    this.#take({ text, images: [], grants: origins, ...(sender.from ? { from: sender.from } : {}), ...(typedByPerson(sender) ? { person: true as const } : {}) }, begins);
  }

  programUsed(name: string, args: Record<string, unknown>): void {
    if (!this.#busy) return;
    this.#keptPassedChecks().noteCall(name, args, this.#checks);
    this.#trailed().noteCall(name, args);
  }

  programWorksFor(origins: readonly string[]): void {
    this.#origins.atWorkOn(origins);
  }

  programTurnEnded(finished = false): Promise<void> {
    if (!this.#busy) return Promise.resolve();
    this.#programTurnEnding ??= this.#endProgramTurn(finished).finally(() => { this.#programTurnEnding = undefined; });
    return this.#programTurnEnding;
  }

  async #endProgramTurn(finished: boolean): Promise<void> {
    if (finished && !this.#cancelled) await this.#proveAtTheEnd().catch((error: unknown) => { process.emitWarning(STATE_WORDS.endCheckNotRun(error instanceof Error ? error.message : String(error))); });
    this.#announcePending();
    this.#abort.abort();
    this.#questions.closeAll();
    this.#busy = false;
    this.#origins.turnBegins();
  }

  #lentNow(): Tool[] {
    return this.#on.filter((t) => !NOT_FOR_PROGRAMS.has(t.name) && this.#usable(t));
  }

  async programTools(): Promise<LentSpec[]> {
    await Promise.all(this.#loading);
    await this.#o.media?.refresh();
    return this.#lentNow().map(({ name, description, parameters, readOnly }) => ({ name, description, parameters, readOnly }));
  }

  async programCall(name: string, args: Record<string, unknown>, gone: AbortSignal): Promise<LentResult> {
    await Promise.all(this.#loading);
    const offered = this.#lentNow();
    if (offered.find((t) => t.name === name)?.readOnly) return this.#lentCall(name, args, offered, gone);
    const result = this.#programWrites.then(() => this.#lentCall(name, args, offered, gone));
    this.#programWrites = result.catch(() => undefined);
    return result;
  }

  async #lentCall(name: string, args: Record<string, unknown>, offered: Tool[], gone: AbortSignal): Promise<LentResult> {
    if (!this.#busy || this.#cancelled || gone.aborted) return { text: "[interrupted]", images: [], failed: true };
    const call: ToolCall = { id: `lent_${crypto.randomUUID()}`, name, arguments: JSON.stringify(args) };
    let failed = true;
    const output = await this.#runTool(call, offered, { ended: (how) => { failed = how; } }, gone);
    const images = this.#pictures.filter((p) => p.call === call.id).flatMap((p) => (p.part.type === "image" ? [p.part] : []));
    this.#pictures = this.#pictures.filter((p) => p.call !== call.id);
    this.#messages.push({ role: "assistant", toolCalls: [call] }, { role: "tool", toolCallId: call.id, content: this.#notes.get(call.id) ?? output });
    this.#notes.delete(call.id);
    this.#kinds.delete(call.id);
    this.#announcePending();
    const news = this.#jobs.news();
    this.#jobs.told(news.map((n) => n.id));
    return { text: [output, ...news.flatMap(jobLines)].join("\n"), images, failed };
  }

  get busy(): boolean { return this.#busy; }

  get background(): Background { return { helpers: this.#apart.size + Number(this.#readsAnswer), commands: this.#jobs.running }; }

  async idle(): Promise<void> {
    for (;;) {
      await this.#running;
      if (this.#cancelled || this.#leaving || !this.#helpers.size) return;
      await Promise.race(this.#helpers);
    }
  }

  get closing(): AbortSignal { return this.#closing.signal; }

  async shutdown(): Promise<void> {
    this.close();
    await this.#jobs.stopped();
  }

  close(): void {
    if (!this.#closing.signal.aborted && this.#hooked) void this.#o.hooks?.end?.({ reason: "closed" }).then((r) => { for (const note of r.notes) this.#emit({ ev: "notice", msg: note }); }).catch(() => undefined);
    this.#closing.abort();
    clearTimeout(this.#wakeTimer);
    this.#ahead.giveUp();
    if (!this.#o.code) this.#code?.close();
    this.#cancel("closing");
    for (const c of this.#background.values()) c.abort();
    this.#jobs.close();
    this.#sandbox.close();
    forget(this.#shell);
    this.#origins.release();
    for (const dispose of this.#disposers.splice(0)) attempt(dispose);
    for (const kept of this.#kept.values()) attempt(() => kept.close());
    this.#kept.clear();
    if (this.#heartbeat) clearInterval(this.#heartbeat);
  }

  #prompt(cmd: PromptCommand, from: readonly string[], typed: boolean, apart?: string): void {
    this.#log({ at: "prompt", ...(cmd.qid ? { qid: cmd.qid } : {}) });
    const grants = this.#origins.bornWith(from);
    if (!this.#origins.book.allows(grants)) {
      if (this.#o.bornOf?.length) this.#emit({ ev: "done", stop: "cancelled" });
      return;
    }
    this.#origins.hold(grants);
    if (cmd.qid && !this.#qids.isNew(cmd.qid)) return;
    this.#restsAfterStop = false;
    if (typed) { this.#watchWakes = 0; this.#newsTold.clear(); }
    if (cmd.mode && this.#kind === "agent" && cmd.mode !== this.#mode) { this.#gate.mode.choose(cmd.mode, grants); this.#announce(); }
    this.#takeOwn();
    if (cmd.effort) this.#effort = cmd.effort;
    const item: Queued = { text: cmd.text, images: cmd.images ?? [], ...(cmd.qid ? { qid: cmd.qid } : {}), ...(cmd.from ? { from: cmd.from } : {}), ...(typed ? { person: true as const } : {}), ...(grants.length ? { grants } : {}), ...(apart ? { apart } : {}) };
    this.#attach(item, cmd);
    if (this.#busy) { this.#queue.push(item); this.#arrivals.follow(this.#queue); if (item.qid) this.#emit({ ev: "queued", qid: item.qid, text: item.text, ...(item.images.length ? { images: item.images.length } : {}), ...(item.files?.length ? { files: item.files } : {}), ...(item.from ? { from: item.from } : {}) }); return; }
    this.#busy = true;
    this.#running = this.#turn(item);
  }

  #takeOwn(): void {
    const own = attempt(() => this.#o.own?.(this.sessionId)), key = JSON.stringify([this.sessionId, own?.model, own?.effort]);
    if (!own || key === this.#ownTaken) return;
    this.#ownTaken = key;
    if (own.model && this.#o.switcher && own.model !== (this.#wantModel ?? this.#model)) this.#wantModel = own.model;
    if (own.effort) this.#effort = own.effort;
  }

  #attachmentDir(): string {
    return isConfined(this.#kind) ? join(this.#o.cwd, "attachments") : join(this.#o.attachments ?? join(tmpdir(), "navvied-attachments"), this.sessionId);
  }

  #attach(item: Queued, cmd: PromptCommand): void {
    let blind = false;
    const told: string[] = [];
    if (this.#vision === false && item.images.length) {
      told.push(`${item.images.length === 1 ? "A picture was" : `${item.images.length} pictures were`} attached but not shown to you: this model cannot see pictures.`);
      item.images = [];
      blind = true;
    }
    if (cmd.files?.length && !this.#takesFiles()) {
      item.files = cmd.files.map((f) => ({ name: f.name, kind: "refused" as const, note: REFUSED.noFiles }));
      told.push(cmd.files.map((f) => `not attached: ${f.name}. ${REFUSED.noFiles}`).join("\n\n"));
      this.#emit({ ev: "notice", msg: REFUSED.noFiles });
    } else if (cmd.files?.length) {
      const r = receive(cmd.files, { dir: this.#attachmentDir(), ...(this.#vision !== undefined ? { vision: this.#vision } : {}), budget: outputBudget(this.#window), readsPdf: this.#provider.readsPdf === true });
      if (r.text) told.push(this.#unseen(r.text));
      if (r.parts.length) item.parts = r.parts;
      item.files = r.notes;
      blind ||= r.blind;
    }
    if (told.length) item.attached = told.join("\n\n");
    if (blind) this.#emit({ ev: "notice", msg: BLIND });
  }

  #takesFiles(): boolean {
    const info = this.#o.switcher ? this.#o.switcher.models.find((m) => m.id === (this.#wantModel ?? this.#model)) : this.#o.model;
    return info?.files !== false;
  }

  #dropEffort(): void {
    this.#noEffort.add(this.#model ?? "");
    this.#effort = undefined;
    this.#efforts = undefined;
    this.#announce();
    this.#emit({ ev: "notice", msg: "This model does not take an effort setting, so it runs on Auto." });
  }

  #learnBlind(): boolean {
    let found = false;
    for (const m of this.#messages) {
      if (typeof m.content === "string" || !m.content?.some((p) => p.type === "image")) continue;
      found = true;
      m.content = m.content.map((p): Part => (p.type === "image" ? { type: "text", text: "[a picture was attached here; this model cannot see pictures]" } : p));
    }
    if (found) { this.#vision = false; this.#announce(); }
    return found;
  }

  #failed(e: unknown): EngineEvent {
    const model = this.#modelName();
    const said = e instanceof ChainFailed ? e.message : e instanceof ModelSilent || e instanceof EmptyAnswer ? e.words(model) : connectionDropped(e) ? cutWords(model) : e instanceof Error ? e.message : String(e);
    const fault = e instanceof ProviderError ? e.fault : netFault(e);
    return { ev: "error", msg: REFUSES_PICTURES.test(said) && this.#learnBlind() ? BLIND : said, ...(e instanceof ProviderError && e.status !== undefined ? { status: e.status } : {}), ...(fault ? { fault } : {}) };
  }

  #exclusive(work: () => Promise<StopReason>, settled?: () => void): void {
    this.#busy = true;
    this.#abort = new AbortController();
    this.#running = (async () => {
      let stop: StopReason = "error";
      try { stop = await work(); } catch (e) { this.#emit(this.#failed(e)); }
      const next = this.#queue.shift();
      if (next) { this.#running = this.#turn(next); await this.#running; return; }
      this.#busy = false;
      this.#keepReports();
      settled?.();
      this.#emit({ ev: "done", stop });
      this.#wakeNow();
    })();
  }

  #dropQueue(): void {
    const waiting = this.#queue.splice(0), qids = waiting.flatMap((q) => (q.qid ? [q.qid] : []));
    this.#reports.push(...waiting.filter(isReport));
    if (qids.length) this.#emit({ ev: "dropped", qids, unread: true });
  }

  #unsend(qid: string): void {
    const at = this.#queue.findIndex((q) => q.person && q.qid === qid);
    if (at < 0) return;
    this.#queue.splice(at, 1);
    this.#arrivals.follow(this.#queue);
    this.#emit({ ev: "dropped", qids: [qid] });
  }

  #orderQueue(qids: readonly string[]): void {
    const ofThePerson = (q: Queued): string | undefined => (q.person ? q.qid : undefined);
    this.#queue.splice(0, this.#queue.length, ...reordered(this.#queue, qids, ofThePerson));
    this.#emit({ ev: "queue.order", qids: this.#queue.flatMap((q) => ofThePerson(q) ?? []) });
  }

  #keepReports(): void { for (const report of this.#reports.splice(0)) this.#take(report); }

  #report(work: ApartWork): void {
    if (this.#closing.signal.aborted || this.#apart.get(work.id) !== work) return;
    const text = work.answer ?? "", grants = work.origins;
    if (!this.#origins.book.allows(grants)) { this.#apart.over(work.id); this.#save(); return; }
    if (!this.#restsAfterStop) return this.#prompt({ cmd: "prompt", text }, grants, false, work.id);
    this.#reports.push({ text, images: [], grants, apart: work.id });
    if (!this.#busy) this.#keepReports();
  }

  #putDownApart(): void {
    if (!this.#apart.size) return;
    this.#apart.putDown();
    this.#save();
  }

  #cancel(by: StoppedBy = "person"): void {
    if (by === "closing" && !this.#leaving) { this.#leaving = true; this.#restedBefore = this.#restsAfterStop; this.#putDownApart(); }
    this.#restsAfterStop = true;
    if (!this.#busy) return;
    this.#stoppedBy = by;
    this.#dropQueue();
    this.#halt();
  }

  #sayStopped(): void {
    const running = [...this.#jobs.list().filter((job) => job.status === "running").map((job) => job.id), ...this.#background.keys()];
    this.#messages.push({ role: "user", content: stoppedNote(this.#stoppedBy, running), context: true });
    this.#stoppedBy = "person";
  }

  #refuseRemoved(): void {
    const waiting = this.#queue.filter((q) => !this.#origins.book.allows(q.grants ?? []));
    if (waiting.length) this.#queue.splice(0, this.#queue.length, ...this.#queue.filter((q) => !waiting.includes(q)));
    for (const { apart } of waiting) if (apart) this.#apart.over(apart);
    const qids = waiting.flatMap((q) => (q.qid ? [q.qid] : []));
    if (qids.length) this.#emit({ ev: "dropped", qids });
    for (const id of this.#origins.takeRemovedWork()) this.#stopApart(id);
    if (!this.#origins.allowedNow()) {
      this.#halt();
    }
    this.#jobs.stopRevoked();
  }

  #halt(): void {
    this.#cancelled = true;
    this.#abort.abort();
    this.#gate.approvals.denyAll();
    this.#questions.closeAll();
  }

  #announce(): void {
    const sw = this.#o.switcher;
    this.#emit({
      ev: "caps", steer: true, unsend: true, queueOrder: true, ...(this.#kind === "agent" ? { questions: true as const, init: true as const } : {}), ...(this.#kind === "chat" ? { kind: "chat" as const, modes: [] } : { modes: ["ask", "edits", "plan", "auto", "bypass"] as PermMode[], defaultMode: "auto" as const, mode: this.#mode }), compact: true,
      ...(this.#o.checkpoints && this.#kind === "agent" ? { checkpoints: true } : {}),
      ...(sw ? { models: sw.models.map((m) => ({ ...m, current: m.id === (this.#wantModel ?? this.#model) })) } : this.#o.model ? { models: [{ ...this.#o.model, current: true }] } : {}),
      ...(this.#efforts?.length ? { efforts: this.#efforts } : {}),
      ...(this.#effort ? { effort: this.#effort } : {}),
      ...(this.#vision !== undefined ? { vision: this.#vision } : {}),
    });
  }

  #useModel(id: string): void {
    const sw = this.#o.switcher;
    if (!sw) { this.#emit({ ev: "error", msg: "This engine has only one model." }); return; }
    if (id === (this.#wantModel ?? this.#model)) return;
    const check = sw.use(id);
    if ("error" in check) { this.#emit({ ev: "error", msg: check.error }); return; }
    if (this.#busy) { this.#wantModel = id; this.#announce(); return; }
    this.#wantModel = id;
    this.#exclusive(async () => {
      const fits = await this.#applyWantedModel();
      this.#lastContext = estimateTokens(this.#messages);
      return fits ? "end_turn" : "error";
    }, () => this.#emit({ ev: "usage", ctx: this.#lastContext, win: this.#window, out: 0 }));
  }

  async #applyWantedModel(): Promise<boolean> {
    const id = this.#wantModel;
    const sw = this.#o.switcher;
    if (!id || !sw) return true;
    this.#wantModel = undefined;
    if (id === this.#model) return true;
    const next = sw.use(id);
    if ("error" in next) { this.#emit({ ev: "error", msg: next.error }); return false; }
    let fits = !shouldCompact(estimateTokens(this.#messages), next.window);
    for (const keep of [KEEP_TAIL, 2]) {
      if (fits) break;
      await this.#compact(false, keep);
      fits = !shouldCompact(estimateTokens(this.#messages), next.window);
    }
    if (fits) {
      this.#provider = retrying(next.provider, this.#o.retry);
      this.#window = next.window;
      this.#small = next.small === true;
      if (next.persona !== undefined) this.#persona = next.persona;
      if (next.reference !== undefined) this.#reference = next.reference;
      this.#model = id;
      this.#efforts = this.#noEffort.has(id) ? undefined : next.efforts;
      this.#vision = next.vision;
      if (this.#effort && !next.efforts?.includes(this.#effort)) this.#effort = undefined;
    } else this.#emit({ ev: "error", msg: "The last messages are longer than that model can read, so nothing was changed. Choose a model with more room." });
    this.#announce();
    return fits;
  }

  #setEffort(level: Effort | "auto"): void {
    if (level === "auto") { this.#effort = undefined; this.#announce(); return; }
    if (!this.#efforts?.includes(level)) { this.#emit({ ev: "error", msg: this.#efforts?.length ? `This model does not have the effort level ${level}.` : "This model has no effort setting." }); return; }
    this.#effort = level;
    this.#announce();
  }

  #compactCommand(): void {
    if (this.#busy) { this.#emit({ ev: "error", msg: "Wait for the current turn to finish, then compact." }); return; }
    this.#exclusive(async () => ((await this.#compact(true)) ? "compacted" : "error"));
  }

  #keptForUndo<T>(keep: () => T): T | undefined {
    try { return keep(); } catch (error) {
      if (!(error instanceof NotSaved)) process.emitWarning(`an undo point could not be kept: ${error instanceof Error ? error.message : String(error)}`);
      this.#emit({ ev: "notice", msg: `No undo point was kept for this message.${error instanceof NotSaved ? ` ${error.message}` : ""}` });
      return undefined;
    }
  }

  #listCheckpoints(): void {
    const store = this.#o.checkpoints;
    if (!store) { this.#emit({ ev: "error", msg: "Checkpoints are not enabled for this session." }); return; }
    this.#emit({ ev: "checkpoints", items: store.info() });
  }

  #newTrail(kept: SessionState | undefined): ConversationTrail { return new ConversationTrail(this.#o.cwd, this.#paths, (name) => this.#tools.some((t) => t.name === name && t.fromOutside === true) || fromOutsideName(name), kept?.outsideSeen === true); }

  #freshChecks(): CheckStart { return checkStart(projectRootOf(this.#o.cwd, this.#paths.home)); }

  #sessionState(): SessionState { const summary = this.#ahead.kept(this.#messages); return { ...(summary ? { summary } : {}), ...(this.#trailed().outsideSeen ? { outsideSeen: true as const } : {}), ...(this.#turnOpen ? { turnOpen: true as const } : {}), ...this.#apartState() }; }

  #apartState(): Pick<SessionState, "apart" | "rests"> {
    if (!this.#apart.size) return {};
    const secrets = this.#secrets(), rests = this.#leaving ? this.#restedBefore : this.#restsAfterStop;
    return { apart: this.#apart.saved((work) => this.#origins.behindHelper(work.id) ?? work.origins, (text) => this.#vault.hide(text, secrets).text), ...(rests ? { rests: true as const } : {}) };
  }

  #passedChecks(): PassedChecks | undefined { return this.#kept.get(PASSED_CHECKS) as PassedChecks | undefined; }

  #keptPassedChecks(): PassedChecks {
    const kept = this.#passedChecks() ?? new PassedChecks();
    this.#kept.set(PASSED_CHECKS, kept);
    return kept;
  }

  #trailed(): ConversationTrail { this.#trail.catchUp(this.#messages); return this.#trail; }

  async #checkAtTheEnd(tools: readonly Tool[]): Promise<boolean> {
    return (await this.#proveAtTheEnd()) && !this.#passedChecks()!.hasLesson && tools.some((t) => t.name === rememberTool.name);
  }

  async #proveAtTheEnd(): Promise<boolean> {
    const checks = this.#passedChecks();
    if (!checks || this.#trailed().outsideSeen || (this.#o.backend && this.#o.backend.id !== "local")) return false;
    const proof = await checks.atTheEnd(this.#checks, (file) => this.#trail.wrote(file), (check, budgetMs) => this.#runDeclaredCheck(check, budgetMs)), memory = this.#memory();
    if (!proof) return false;
    if (memory && proveTurnLessons(memory, checks.since, proof)) this.#emit(pendingEvent(memory));
    return true;
  }

  async #runDeclaredCheck(check: string, budgetMs: number): Promise<boolean> {
    await this.#o.confinement?.ready;
    await this.#sandbox.free(this.#abort.signal);
    const root = this.#checks.root, where = localBackend.prepare(check, root, root);
    const launch = this.#sandbox.confine(where.argv, { root, cwd: where.cwd });
    if (!launch.confined) { this.#log({ at: "declared_check", check, passed: false, unconfined: true }); return false; }
    const id = `${CHECK_STEP_ID}${crypto.randomUUID()}`, startedAt = Date.now();
    this.#emit({ ev: "tool", id, name: "Bash", status: "running", input: { command: check }, check: true });
    const r = await run(launch.argv, { cwd: where.cwd, signal: this.#abort.signal, timeoutMs: budgetMs, env: ChildEnv.scrubbed(process.env, this.#o.env), hand: launch });
    const passed = r.code === 0 && !r.timedOut && !r.interrupted;
    this.#emit({ ev: "tool", id, name: "Bash", status: passed ? "done" : "error", output: redact(r.output, this.#secrets()), code: r.code, startedAt, ms: Date.now() - startedAt, check: true });
    this.#log({ at: "declared_check", check, passed, ...(r.timedOut ? { timedOut: true } : {}) });
    return passed;
  }

  async holdCommands(): Promise<() => void> {
    const release = this.#sandbox.hold();
    this.#jobs.stopAll();
    await this.#jobs.stopped();
    return release;
  }

  #restore(id: string, preview: boolean): void {
    const store = this.#o.checkpoints;
    if (!store) { this.#emit({ ev: "error", msg: "Checkpoints are not enabled for this session." }); return; }
    if (this.#busy) { this.#emit({ ev: "error", msg: "Wait for the current turn to finish before restoring." }); return; }
    if (preview) {
      const changes = store.preview(id);
      if (changes) this.#emit({ ev: "restore", id, preview: true, changes });
      else this.#emit({ ev: "error", msg: "That checkpoint was not found." });
      return;
    }
    const done = store.restore(id);
    if (!done) { this.#emit({ ev: "error", msg: "That checkpoint was not found." }); return; }
    for (const msg of done.errors) this.#emit({ ev: "error", msg });
    this.#emit({ ev: "restore", id, preview: false, changes: done.changes, ...(done.undoId ? { undoId: done.undoId } : {}) });
  }

  #load(id: string): void {
    if (this.#busy) { this.#emit({ ev: "error", msg: "Wait for the current turn to finish before loading another session." }); return; }
    const saved = this.#o.store?.load(id);
    if (!saved) { this.#emit({ ev: "error", msg: "That session was not found." }); return; }
    const kept = this.#o.store?.state?.(id), another = id !== this.sessionId;
    if (another) this.#leaveConversation();
    this.#messages = saved;
    if (kept?.turnOpen) this.#emit({ ev: "notice", msg: STOPPED_PART_WAY });
    this.#ahead.restore(saved, kept?.summary);
    this.#trail = this.#newTrail(kept);
    this.#learnedTo = 0;
    this.#offered.clear();
    this.#told.clear();
    this.#touched.clear();
    this.#restoreTodos();
    this.sessionId = id;
    if (another) this.#restoreApart(kept);
    this.#emit({ ev: "loaded", id, items: historyOf(saved) });
    this.#emit({ ev: "usage", ctx: estimateTokens(saved), win: this.#window, out: 0 });
    this.#jobs.turnTo(id);
    this.#takeUpApart();
  }

  #leaveConversation(): void {
    this.#putDownApart();
    const left = [...this.#background];
    this.#background.clear();
    for (const [id, work] of left) { this.#origins.helperEnded(id); work.abort(); }
  }

  #restoreApart(kept: SessionState | undefined): void {
    this.#apart.restore(kept?.apart ?? []);
    this.#restsAfterStop = kept?.rests === true;
  }

  #takeUpApart(): void {
    if (!this.#o.wake || this.#leaving) return;
    const left = this.#apart.takeLeft();
    for (const work of left) {
      if (!this.#origins.book.allows(work.origins)) { this.#apart.over(work.id); continue; }
      const why = work.answer === undefined ? whyNotAgain(work, this.#helperStore()?.savedAt?.(work.task?.conversation ?? "") ?? 0) : undefined;
      if (why !== undefined) this.#apart.answered(work, why, work.origins);
      if (work.answer === undefined && work.task) this.#helpAgain(work, work.task);
    }
    if (left.length) this.#save();
    for (const work of left) if (work.answer !== undefined) this.#report(work);
  }

  #helpAgain(work: ApartWork, task: HelperTask): void {
    const own = new AbortController(), kept = new KeptFromNow();
    kept.keepIn(this.#helperStore());
    this.#origins.helperTakenUp(work.id, work.origins);
    this.#goOnApart(work, own, this.#helper(work.id, task, own.signal, kept, { origins: work.origins, shown: () => false, answeredBy: (by) => this.#origins.helperJoined(work.id, by) }));
  }

  #helperStore(): SessionStore | undefined {
    const conversation = this.sessionId, store = this.#o.store?.helpersOf?.(conversation);
    return store && {
      load: (id) => store.load(id),
      state: (id) => store.state?.(id),
      savedAt: (id) => store.savedAt?.(id) ?? 0,
      save: (id, messages, state) => { if (!this.#closing.signal.aborted && this.sessionId === conversation) store.save(id, this.#withoutSecrets(messages), state); },
    };
  }

  async #turn(first: Queued): Promise<void> {
    const began = Date.now();
    this.#turnOpen = true;
    this.#ahead.turnBegins(!this.#hosted);
    this.#cancelled = false;
    this.#origins.turnBegins();
    this.#abort = new AbortController();
    this.#computer = this.#askComputer();
    let stop: StopReason = "end_turn";
    try {
      let next: Queued | undefined = first;
      while (next) {
        const admitted: Queued | undefined = this.#o.hooks?.prompt ? await this.#admitted(next, this.#o.hooks.prompt) : next;
        if (!admitted) { next = this.#queue.shift(); continue; }
        await this.#applyWantedModel();
        this.#take(admitted, true);
        this.#keptByModel = false;
        this.#pendingSeen = new Set(this.#pendingNow().map((p) => p.id));
        this.#noting = this.#heard().map((f) => f.text);
        next = undefined;
        stop = await this.#steps();
        this.#save();
        if (this.#cancelled) break;
        next = this.#queue.shift();
      }
      if (this.#cancelled) stop = "cancelled";
    } catch (e) {
      if (this.#cancelled) stop = "cancelled";
      else {
        this.#emit(this.#failed(e));
        stop = "error";
      }
      this.#save();
    } finally {
      try { await this.#applyWantedModel(); } catch (e) { this.#emit({ ev: "notice", msg: `The model could not be changed: ${e instanceof Error ? e.message : String(e)}` }); }
      if (stop === "end_turn") await this.#learn();
      this.#announcePending();
      const ended = this.#o.hooks ? await this.#o.hooks.stop({ reason: stop, ...(stop === "cancelled" ? { by: typeof this.#stoppedBy === "string" ? this.#stoppedBy : "agent" as const } : {}), active: this.#stopHooked }).catch((): { notes: string[]; block?: string; said?: HookSaid[] } => ({ notes: [] })) : undefined;
      for (const note of ended?.notes ?? []) this.#emit({ ev: "notice", msg: note });
      this.#hookSaid(ended?.said);
      const behind = this.#origins.current();
      const again: Queued | undefined = ended?.block && stop === "end_turn" && !this.#stopHooked && !this.#closing.signal.aborted && this.#origins.book.allows(behind) ? { text: `[A hook asks you to continue]\n${ended.block}`, images: [], grants: behind } : undefined;
      this.#stopHooked = again !== undefined;
      const closed = stop === "cancelled" && this.#stoppedBy === "closing";
      const rest = FINISHED_STOPS.has(stop) ? this.#queue.shift() ?? again ?? this.#woken() : stop === "cancelled" && !closed ? this.#queue.shift() : undefined;
      if (stop === "cancelled") this.#sayStopped();
      this.#readsAnswer = false;
      if (!rest) { this.#busy = false; this.#dropQueue(); }
      this.#keepReports();
      this.#origins.turnBegins();
      this.#log({ at: "turn_end", stop, ms: Date.now() - began });
      this.#turnOpen = closed || rest !== undefined;
      this.#save();
      this.#emit({ ev: "done", stop });
      if (!rest && this.#nearlyFull() && !this.#closing.signal.aborted) this.#ahead.startWhenIdle(() => this.#messages);
      if (rest) { this.#running = this.#turn(rest); await this.#running; }
    }
  }

  async #admitted(item: Queued, judged: NonNullable<Hooks["prompt"]>): Promise<Queued | undefined> {
    this.#origins.atWorkOn(item.grants);
    const verdict = await judged({ text: item.text, first: !this.#hooked }, this.#abort.signal).catch((): { notes: string[]; block?: string; context?: string; said?: HookSaid[] } => ({ notes: [] }));
    this.#hooked = true;
    for (const note of verdict.notes) this.#emit({ ev: "notice", msg: note });
    this.#hookSaid(verdict.said);
    if (!verdict.block) return verdict.context ? { ...item, text: `${item.text}\n\n[Added by the user's hook]\n${verdict.context}` } : item;
    this.#emit({ ev: "error", msg: `Blocked by a hook: ${verdict.block}` });
    if (item.qid) this.#emit({ ev: "dropped", qids: [item.qid] });
    if (item.apart) this.#apart.over(item.apart);
    return undefined;
  }

  async #takeWaiting(): Promise<boolean> {
    let took = false;
    for (let item = this.#queue[0]; item && !this.#cancelled; item = this.#queue[0]) {
      const admitted = this.#o.hooks?.prompt ? await this.#admitted(item, this.#o.hooks.prompt) : item;
      if (this.#queue[0] !== item) continue;
      this.#queue.shift();
      if (admitted) { this.#take(admitted); took = true; }
    }
    this.#arrivals.follow(this.#queue);
    return took;
  }

  #personWaits(): boolean { return this.#queue.some((q) => q.person); }

  #woken(): Queued | undefined {
    if (!this.#o.wake || this.#restsAfterStop || this.#closing.signal.aborted) return undefined;
    const news = this.#jobs.news().filter((n) => n.wake);
    if (!news.length) return undefined;
    const text = wakeText(news, (id) => this.#jobs.tail(id)), onlyWatched = news.every((n) => !n.ended);
    const wait = this.#pauseBefore(text, onlyWatched ? this.#watchWakes : 0) - (Date.now() - this.#wokeAt);
    clearTimeout(this.#wakeTimer);
    this.#wakeTimer = undefined;
    if (wait > 0) { this.#wakeTimer = setTimeout(() => { this.#wakeTimer = undefined; this.#wakeNow(); }, wait); this.#wakeTimer.unref?.(); return undefined; }
    if (onlyWatched) this.#watchWakes++;
    this.#noteNews(text);
    this.#wokeAt = Date.now();
    this.#jobs.told(news.map((n) => n.id));
    return { text, images: [], qid: crypto.randomUUID(), grants: this.#jobs.originsBehind(news.map((n) => n.id)) };
  }

  #pauseBefore(text: string, waits = 0): number {
    const gap = this.#o.wakeGapMs ?? WAKE_GAP_MS;
    return Math.min(gap * 2 ** Math.max(waits, this.#newsTold.get(newsKey(text)) ?? 0), gap * LONGEST_WAKE_GAPS);
  }

  #noteNews(text: string): void { const key = newsKey(text); this.#newsTold.set(key, (this.#newsTold.get(key) ?? 0) + 1); }

  #wakeNow(): void {
    if (this.#busy) return;
    const item = this.#woken();
    if (!item) return;
    this.#busy = true;
    this.#running = this.#turn(item);
  }

  #colleaguesOfTurn(control: AgentControl): AgentControl {
    const from = this.#turnFrom;
    return { act: (request) => control.act(request, from) };
  }

  #take(q: Queued, startsTurn = false): void {
    for (const v of secretsIn(q.text)) this.#typed.add(v);
    if (startsTurn) { this.#codeOffer.begin(q.text); this.#asked = 0; this.#continued = false; this.#questioned = false; this.#questionEnd = "none"; this.#sinceAnswer = 0; this.#mcpAnswers.newTurn(); this.#gate.outside.reset(); this.#checks = this.#freshChecks(); this.#passedChecks()?.newTurn(); this.#gate.outside.say(q.text); if (this.#o.outside === true) this.#gate.outside.note(""); this.#turnQid = q.qid; this.#turnFrom = q.from; this.#turnTokens = noTokens(); }
    if (q.from) { this.#gate.outside.note(q.text, q.from.name); this.#turnFrom ??= q.from; }
    if (startsTurn && this.#kind === "agent") this.#checkpoint = this.#keptForUndo(() => this.#o.checkpoints?.begin(q.text || "Message", [this.#o.cwd, ...this.#written]));
    if (q.qid) {
      this.#emit({ ev: "user", qid: q.qid, text: q.text, ...(q.images.length ? { images: q.images.length } : {}), ...(q.files?.length ? { files: q.files } : {}), ...(q.from ? { from: q.from } : {}) });
      this.#emit({ ev: "taken", qid: q.qid });
    }
    this.#origins.atWorkOn(q.grants);
    const said: Message = { role: "user", content: asParts(q), ...this.#saidFrom(q.grants), ...(q.person ? { person: true as const } : {}), ...(q.from || this.#o.outside === true ? { outside: true as const } : {}), ...(q.attached || q.parts?.length ? { typed: q.text } : {}) };
    this.#messages.push(said);
    if (q.apart) this.#answerRead(q.apart);
    this.#save();
  }

  #answerRead(id: string): void {
    this.#readsAnswer = this.#busy;
    this.#apart.over(id);
    if (!this.#apart.size) attempt(() => this.#o.store?.dropHelpersOf?.(this.sessionId));
  }

  #saidFrom(origins: readonly string[] | undefined = this.#origins.current()): { origins?: string[] } {
    return origins.length ? { origins: [...origins] } : {};
  }

  async #learn(): Promise<void> {
    const how = this.#o.memoryExtract ?? "rules", paths = this.#memory();
    const said = this.#unlearned();
    this.#learnedTo = this.#messages.length;
    if (!said.length || !this.#learns()) return;
    try {
      const found = this.#keptByModel ? [] : extractByRules(said);
      if (how === "model" && !this.#keptByModel) for (const f of await extractByModel((system, user, signal) => this.#provider.complete(system, user, signal), said.map((m) => m.text))) if (!found.some((x) => x.text.toLowerCase() === f.text.toLowerCase())) found.push(f);
      const today = (this.#o.now?.() ?? new Date()).toISOString().slice(0, 10);
      for (const f of found) {
        const words = said.map((m) => m.text), personal = personsWordsOf(f.text, words), theirs = personal !== undefined, unheard = theirs ? [] : unheardWords(f.text, words);
        const result = keepRecord(paths!, { action: "add", scope: placeIn(paths!, f.scope), text: personal?.text ?? f.text }, { today, origin: theirs ? "user" : "self", source: theirs ? "message" : "tool", n: f.n ?? said.at(-1)!.n, ...(personal?.whole ? {} : { stage: true, ...(unheard.length ? { unsupported: unheard } : {}) }) });
        if (result.saved) this.#emit({ ev: "memory.remembered", ...result.saved });
        else if (result.secret) this.#emit({ ev: "notice", msg: result.said });
        else if (personal?.whole) process.emitWarning(STATE_WORDS.noteNotLearned(result.said));
      }
    } catch (error) { process.emitWarning(STATE_WORDS.noteNotLearned(error instanceof Error ? error.message : String(error))); }
  }

  #pendingNow(): Pending[] {
    const paths = this.#memory();
    return (paths && attempt(() => pendingNotes(paths))) ?? [];
  }

  #announcePending(): void {
    const now = this.#pendingNow(), seen = this.#pendingSeen, paths = this.#memory();
    this.#pendingSeen = new Set(now.map((p) => p.id));
    const tell = paths ? this.#tellOutOfDate(paths) : 0;
    if (paths && (tell || (seen && now.some((p) => !seen.has(p.id))))) this.#emit(pendingEvent(paths));
  }

  #tellOutOfDate(paths: MemoryPaths): number {
    let tell: OutOfDate[];
    try { tell = outOfDateToTell(paths); } catch (error) { process.emitWarning(STATE_WORDS.notToldOutOfDate(error instanceof Error ? error.message : String(error))); return 0; }
    for (const t of tell) this.#emit({ ev: "notice", msg: STATE_WORDS.outOfDate(t.title) });
    try { toldOutOfDate(tell); } catch (error) { process.emitWarning(STATE_WORDS.toldNotKept(error instanceof Error ? error.message : String(error))); }
    return tell.length;
  }

  #memory(): MemoryPaths | undefined {
    const m = attempt(() => this.#o.memory?.(this.sessionId));
    return m && { ...inReach(m, [...this.#touched]), known: () => this.#secrets() };
  }

  #learns(): boolean { return (this.#o.memoryExtract ?? "rules") !== "off" && this.#o.memory !== undefined && this.#kind !== "chat"; }

  #unlearned(): { n: number; text: string }[] { return this.#personSaid(this.#learnedTo); }

  #personSaid(from = 0): { n: number; text: string }[] {
    const said: { n: number; text: string }[] = [];
    let n = 0;
    for (const [at, m] of this.#messages.entries()) {
      if (m.context) continue;
      n += 1;
      if (at < from || !m.person || !this.#origins.book.allows(m.origins ?? [])) continue;
      const text = (m.typed ?? (typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" "))).split("\n\n[Added by the user's hook]")[0]!;
      if (text.trim()) said.push({ n, text });
    }
    return said;
  }

  #heard(): Proposal[] { return this.#learns() ? extractByRules(this.#unlearned()) : []; }

  #lastUserText(): string {
    const m = [...this.#messages].reverse().find((x) => x.role === "user" && !x.context);
    return !m ? "" : typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" ");
  }

  #unfinishedTurn(): string | undefined {
    if (this.#continued || this.#cancelled || this.#mode === "plan" || this.#queue.length) return undefined;
    if (!this.#questioned && this.#todos.some((e) => e.status !== "completed")) return TODO_OPEN;
    if (this.#questionEnd !== "none" && this.#sinceAnswer === 0) return this.#questionEnd === "answered" ? ANSWERED : NOBODY_NOTE;
    return undefined;
  }

  #usable(t: Tool): boolean {
    if (t.name === "Recall") return this.#o.recall !== undefined;
    if (t.name === "Remember") return this.#o.memory !== undefined;
    if (t.name === "SkillManage") return this.#o.skillBook !== undefined && this.#kind !== "chat";
    if (t.name === "Schedule") return this.#o.schedule !== undefined;
    if (t.name === "Agents") return this.#o.colleagues !== undefined;
    if (t.name === COMPUTER_TOOL) return this.#computer !== undefined;
    return t.name === "Browser" ? browserHere() : true;
  }

  #offeredTools(): Tool[] {
    return [...this.#offered].flatMap((name) => this.#on.find((t) => t.name === name) ?? []);
  }

  #fresh(key: keyof StepContext, value: string | undefined): string | undefined {
    if (!value || this.#told.get(key) === value) return undefined;
    this.#told.set(key, value);
    return value;
  }

  #tell(now: StepContext, small: boolean): void {
    const news = this.#jobs.news();
    const toldAlso = new Set((this.#told.get("also") ?? "").split(", "));
    const also = now.also?.some((n) => !toldAlso.has(n)) ? this.#fresh("also", now.also.join(", ")) : undefined;
    const replaces = { skills: this.#told.has("skills"), instructions: this.#told.has("instructions") };
    const date = this.#fresh("date", now.date), skills = this.#fresh("skills", now.skills), instructions = this.#fresh("instructions", now.instructions);
    const noted = this.#keptByModel ? [] : this.#noting;
    const text = stepContext({ ...(date ? { date } : {}), noted, ...(now.proven ? { proven: now.proven } : {}), ...(also ? { also: now.also } : {}), finished: news.flatMap(jobLines), ...(skills ? { skills } : {}), ...(instructions ? { instructions } : {}), replaces }, small);
    this.#jobs.told(news.map((n) => n.id));
    this.#noting = [];
    if (text) this.#messages.push({ role: "user", content: text, context: true });
  }

  async #makeRoom(): Promise<boolean> {
    const before = estimateTokens(this.#messages);
    if (await this.#compact() && estimateTokens(this.#messages) < before) return true;
    if (this.#cancelled) return false;
    const longest = this.#messages.reduce((most, m, i) => (m.role === "tool" && typeof m.content === "string" && m.content.length > (this.#messages[most]?.content?.length ?? 0) ? i : most), -1);
    const message = this.#messages[longest], text = message?.content;
    if (!message || typeof text !== "string" || text.length <= SHORTENED_LEAST) return false;
    const side = Math.floor(text.length / 4);
    this.#messages[longest] = { ...message, content: `${text.slice(0, side)}${SHORTENED_NOTE}${text.slice(-side)}` };
    this.#keptOut.delete(message);
    this.#keptKind.delete(message);
    return true;
  }

  #goOnAfterCut(said: string): void {
    if (said.trim()) this.#messages.push({ role: "assistant", content: said }, { role: "user", content: CUT_NOTE, ...this.#saidFrom() });
    this.#emit({ ev: "notice", msg: cutNotice(this.#modelName()) });
  }

  async #steps(): Promise<StopReason> {
    if (this.#loading.length) await Promise.all(this.#loading.splice(0));
    await this.#o.media?.refresh();
    const repeats = new RepeatWatch();
    let cuts = 0, withoutProgress = 0;
    const cutSaid = new Set<string>();
    const goesOn = (note: string, why: Stuck): boolean => {
      if (++withoutProgress > RECOVERIES_WITHOUT_PROGRESS) { this.#emit({ ev: "error", msg: STUCK_SAID[why] }); return false; }
      this.#messages.push({ role: "user", content: note, ...this.#saidFrom() });
      return true;
    };
    for (;;) {
      if (await this.#takeWaiting()) { repeats.reset(); withoutProgress = 0; }
      if (this.#cancelled) return "end_turn";
      if (shouldCompact(this.#lastContext, this.#window)) await this.#compact();
      if (this.#cancelled) return "end_turn";

      const small = this.#small;
      const skills = modelSkills(attempt(() => this.#o.skills?.()) ?? []);
      for (const t of offeredIn(this.#on, { small, jobs: this.#jobs.running + this.#worksOn(), chat: this.#kind === "chat", typable: this.#jobs.typable, skills: skills.length, recall: (this.#o.recall?.recent(1).length ?? 0) > 0, memory: this.#o.memory !== undefined, schedule: this.#o.schedule !== undefined, colleagues: this.#o.colleagues !== undefined, skillBook: this.#o.skillBook !== undefined, computer: this.#computer !== undefined, code: this.#codeOffer.offered })) this.#offered.add(t.name);
      const allowedNow = (t: Tool): boolean => this.#mode !== "plan" || t.readOnly || t.inPlan === true;
      const tools = inMode(this.#mode, this.#offeredTools());
      const also = this.#on.filter((t) => EXTRA.has(t.name) && this.#usable(t) && allowedNow(t) && !tools.some((o) => o.name === t.name)).map((t) => t.name);
      try { await this.#o.prepare?.({ userText: this.#lastUserText(), conversation: this.sessionId }); } catch {}
      const instructions = attempt(() => this.#o.instructions?.({ userText: this.#lastUserText(), touched: [...this.#touched], small, conversation: this.sessionId }));
      const proven = this.#passedChecks()?.takeProven();
      this.#tell({ ...(tellsDate(small, this.#kind === "chat", tools.map((t) => t.name)) ? { date: (this.#o.now?.() ?? new Date()).toISOString().slice(0, 10) } : {}), also, ...(proven && tools.some((t) => t.name === rememberTool.name) ? { proven } : {}), ...(skills.length ? { skills: skillsPrompt(skills, small)! } : {}), ...(instructions ? { instructions } : {}) }, small);
      const known = [...tools.map((t) => t.name), ...also];
      this.#announcePending();
      const written = new TextToolCalls(Object.fromEntries(tools.map((t) => [t.name, t.parameters as { properties?: Record<string, { type?: string }> }])), `text${this.#messages.length}_`);
      let thinkingSince: number | undefined;
      const endThought = (): void => { if (thinkingSince !== undefined) { this.#emit({ ev: "thought_end", ms: Date.now() - thinkingSince }); thinkingSince = undefined; } };
      let received = "", spoke = false, thought = false, overtaken = false;
      const saying = new TextRepeatWatch(), thinking = new TextRepeatWatch(), writing = new TextRepeatWatch(true), stepStop = new AbortController();
      const started = new Map<string, string>();
      const dropStarted = (why: string, outcome: ToolOutcome = "skipped"): void => { for (const [id, name] of started) this.#emit({ ev: "tool", id, name, status: "error", output: why, outcome }); started.clear(); };
      const messageCame = this.#arrivals.person;
      const giveWay = (): void => { if (messageCame.aborted && !stepStop.signal.aborted) { overtaken = true; stepStop.abort(); } };
      const said = (text: string): void => { if (text && !stepStop.signal.aborted) { endThought(); received += text; this.#emit({ ev: "text", text }); if (saying.see(text)) stepStop.abort(); } };
      let calledAt = 0;
      let heard = true;
      const hear = (): void => { if (!heard) { heard = true; this.#log({ at: "first_token", ms: Date.now() - calledAt }); } };
      const ask = (effort: Effort | undefined): Promise<ModelReply> => this.#provider.stream(
        {
          system: systemPrompt({ cwd: this.#o.cwd, platform: process.platform, ...(this.#persona ? { persona: this.#persona } : {}), ...(this.#reference ? { reference: this.#reference } : {}), tools: known, named: also, small, ...(this.#o.colleagues ? { agents: true } : {}), ...(this.#kind === "chat" ? { kind: "chat" as const, sandboxed: this.#o.sandboxed === true } : {}) }, this.#mode) + (this.#noTools.has(this.#model ?? "") ? `\n\n${toolsInPrompt(tools)}` : ""),
          messages: this.#noTools.has(this.#model ?? "") ? messagesAsText(this.#messages) : this.#messages,
          tools: this.#noTools.has(this.#model ?? "") ? [] : tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
          ...(effort ? { effort } : {}),
          conversation: this.sessionId,
        },
        AbortSignal.any([this.#abort.signal, stepStop.signal]),
        {
          text: (text) => { hear(); spoke = true; said(written.push(text)); },
          thought: (text) => { if (stepStop.signal.aborted) return; hear(); spoke = true; thought = true; thinkingSince ??= Date.now(); this.#emit({ ev: "thought", text }); if (thinking.see(text)) stepStop.abort(); },
          toolStarted: (id, name) => { hear(); spoke = true; endThought(); if (name !== PLAN_TOOL_NAME) started.set(id, name); if (name !== PLAN_TOOL_NAME) this.#emit({ ev: "tool", id, name, status: "running", progress: 0 });},
          toolWriting: (piece) => { if (!stepStop.signal.aborted && writing.see(piece)) stepStop.abort(); },
          retry: (info) => this.#emit({ ev: "retry", ...info }),
          calling: (target) => { calledAt = Date.now(); heard = false; this.#hosted = !isPrivateHost(target.host.replace(/:\d+$/, "")); this.#log({ at: "model_call", ...target }); },
        },
      );
      let model: ModelReply | undefined;
      messageCame.addEventListener("abort", giveWay, { once: true });
      giveWay();
      while (!model && !stepStop.signal.aborted) {
        try { model = await ask(this.#effort); }
        catch (e) {
          if (this.#cancelled || stepStop.signal.aborted) break;
          if (refusedForSize(e) && await this.#makeRoom()) continue;
          if (tools.length && !this.#noTools.has(this.#model ?? "") && refusesTools(e)) { this.#noTools.add(this.#model ?? ""); continue; }
          if (this.#effort && refusesEffort(e)) { this.#dropEffort(); continue; }
          if (spoke && connectionDropped(e) && ++cuts < MAX_ATTEMPTS) break;
          messageCame.removeEventListener("abort", giveWay);
          throw e;
        }
      }
      messageCame.removeEventListener("abort", giveWay);
      if (this.#cancelled || (overtaken && !model)) {
        said(written.finish());
        endThought();
        dropStarted(this.#cancelled ? INTERRUPTED : PERSON_WROTE, this.#cancelled ? "skipped" : "redirected");
        if (received.trim()) this.#messages.push({ role: "assistant", content: received }, ...(this.#cancelled ? [] : [{ role: "user" as const, content: ANSWER_CUT, context: true as const }]));
        continue;
      }
      if (saying.found || thinking.found || writing.found) {
        endThought();
        const writingIn = [...started.values()].at(-1) ?? "";
        dropStarted(CUT_CALL_NOT_RUN);
        const kept = saying.found ? saying.kept(received) : received.trimEnd();
        if (kept) this.#messages.push({ role: "assistant", content: kept });
        if (!goesOn(saying.found ? textRepeatNote(saying.unit(received)) : writing.found ? callRepeatNote(writingIn) : thoughtRepeatNote, "repeats")) return "stuck";
        continue;
      }
      if (!model) { said(written.finish()); endThought(); dropStarted(CUT_CALL_NOT_RUN); this.#goOnAfterCut(received); continue; }
      cuts = 0;

      said(written.finish());
      endThought();
      let reply: ModelReply = written.calls.length || written.shown !== model.content ? { ...model, content: written.shown, calls: [...model.calls, ...written.calls] } : model;
      const finish = model.finish.toLowerCase(), cut = CUT_FINISHES.has(finish) || (!finish && reply.calls.some((call) => !isWhole(call))), broken = cut ? reply.calls.filter((call) => !isWhole(call)) : [];
      if (broken.length) {
        for (const call of broken) this.#emit({ ev: "tool", id: call.id, name: call.name, status: "error", output: CUT_CALL_NOT_RUN, outcome: "skipped" });
        reply = { ...reply, calls: reply.calls.filter((call) => !broken.includes(call)) };
      }
      if (cut && !reply.calls.length) {
        const progressed = !broken.length && reply.content.trim() !== "" && !cutSaid.has(reply.content);
        cutSaid.add(reply.content);
        if (reply.content) this.#messages.push({ role: "assistant", content: reply.content });
        if (progressed) { withoutProgress = 0; this.#messages.push({ role: "user", content: CUT_BY_LIMIT_NOTE, ...this.#saidFrom() }); }
        else if (!goesOn(CUT_BY_LIMIT_NOTE, "cut")) return "stuck";
        continue;
      }
      if (BLOCKED_FINISHES.has(finish) && !reply.calls.length) {
        if (reply.content) this.#messages.push({ role: "assistant", content: reply.content });
        this.#emit({ ev: "error", msg: BLOCKED_SAID });
        return "error";
      }
      if (!reply.calls.length && !reply.content.trim() && thought) {
        if (!goesOn(ONLY_THOUGHT_NOTE, "silent")) return "stuck";
        continue;
      }
      const typed = !reply.calls.length && tools.some((t) => t.name === "Bash") ? dollarCommand(reply.content) : undefined;
      if (typed) reply = { ...reply, calls: [{ id: `text${this.#messages.length}_$`, name: "Bash", arguments: JSON.stringify({ command: typed }) }] };
      this.#lastContext = reply.usage?.prompt || estimateTokens(this.#messages);
      this.#turnTokens = withCall(this.#turnTokens, this.#lastContext, reply.usage);
      this.#emit({ ev: "usage", ctx: this.#lastContext, win: this.#window, out: reply.usage?.completion ?? 0, turn: { ...this.#turnTokens } });
      if (reply.content || reply.calls.length) this.#messages.push({ role: "assistant", ...(reply.content ? { content: reply.content } : {}), ...(reply.calls.length ? { toolCalls: reply.calls } : {}) });

      if (!reply.calls.length) {
        if (this.#mode === "plan" && reply.content.trim()) this.#emit({ ev: "plan_proposal", id: `plan${this.#messages.length}` });
        else {
          await this.#code?.settled(LATE_ERRORS_MS);
          const late = this.#code?.late();
          if (late) { this.#messages.push({ role: "user", content: `[After your last change]${this.#unseen(late)}`, ...this.#saidFrom() }); continue; }
          if (await this.#checkAtTheEnd(tools)) continue;
          const note = this.#unfinishedTurn();
          if (note) { this.#continued = true; this.#messages.push({ role: "user", content: note, ...this.#saidFrom() }); continue; }
        }
        return "end_turn";
      }
      if (this.#mode === "plan" && this.#presentPlan(reply)) return "end_turn";
      this.#sinceTodo++;
      this.#sinceAnswer += reply.calls.length;
      this.#save();

      const together = reply.calls.length > 1 && reply.calls.every((c) => { const t = tools.find((x) => x.name === c.name); return t?.readOnly === true; });
      if (together) {
        const outputs = await Promise.all(reply.calls.map((call) => (this.#cancelled ? INTERRUPTED : this.#personWaits() ? this.#passedOver(call) : this.#runTool(call, tools))));
        reply.calls.forEach((call, i) => this.#answer(call, outputs[i]!));
      } else {
        for (const call of reply.calls.slice(1)) this.#emit({ ev: "tool", id: call.id, name: call.name, status: "running", queued: true, ...this.#inputOf(call) });
        for (const call of reply.calls) {
          if (this.#cancelled) {
            this.#emit({ ev: "tool", id: call.id, name: call.name, status: "error", output: "[interrupted]", outcome: "skipped", ...this.#inputOf(call) });
            this.#messages.push({ role: "tool", toolCallId: call.id, content: "[interrupted]" });
            continue;
          }
          if (this.#personWaits()) { this.#answer(call, this.#passedOver(call)); continue; }
          const output = await this.#runTool(call, tools);
          this.#answer(call, output);
          if (call !== reply.calls.at(-1)) this.#save();
        }
      }
      const times = repeats.see(stepKey(reply.calls, reply.calls.map((call) => this.#messages.findLast((m) => m.role === "tool" && m.toolCallId === call.id)?.content)));
      if (times === 1) withoutProgress = 0;
      const note = this.#codeOffer.note();
      const last = this.#messages.at(-1);
      if (times === REPEAT_WARN && last?.role === "tool") last.content = `${last.content}\n${repeatNote}`;
      if (note && last?.role === "tool" && this.#mode !== "plan" && this.#on.some((t) => t.name === EXECUTE_CODE_TOOL)) last.content = `${last.content}\n${note}`;
      const late = this.#code?.late();
      if (late && last?.role === "tool") last.content = `${last.content}${this.#unseen(late)}`;
      if (cut && last?.role === "tool") last.content = `${last.content}\n${CUT_BY_LIMIT_NOTE}`;
      this.#showPictures();
      this.#save();
      if (times >= REPEAT_CLOSED && !this.#cancelled && !this.#queue.length && !goesOn(stepClosedNote, "repeats")) return "stuck";
      if (this.#hosted && this.#nearlyFull() && !this.#cancelled) this.#ahead.start(this.#messages);
    }
  }

  #passedOver(call: ToolCall): string {
    this.#emit({ ev: "tool", id: call.id, name: call.name, status: "error", output: PERSON_WROTE, outcome: "redirected", ...this.#inputOf(call) });
    return PERSON_WROTE;
  }

  async #leftWhenDeaf(work: Promise<string>, signal: AbortSignal): Promise<string> {
    const answer = await unlessFired(work, signal);
    if (answer !== FIRED) return answer;
    const patience = new AbortController(), grace = setTimeout(() => patience.abort(), DEAF_GRACE_MS);
    try { const late = await unlessFired(work, patience.signal); return late === FIRED ? LEFT_BEHIND : late; } finally { clearTimeout(grace); }
  }

  #answered(id: string, answers: string[][], grants: readonly string[]): void {
    if (this.#questions.answer(id, answers)) return;
    const late = this.#expired.get(id);
    if (!late) return;
    this.#expired.delete(id);
    this.#prompt({ cmd: "prompt", text: `You asked, and the person has answered now:\n${answersText(late, answers)}` }, grants, false);
  }

  #notify(kind: "approval" | "question", message: string): void {
    void this.#o.hooks?.notify?.({ kind, message }).then((r) => { for (const note of r.notes) this.#emit({ ev: "notice", msg: note }); }).catch(() => undefined);
  }

  #approveNow(ask: ApprovalAsk, gone: AbortSignal): Promise<ApprovalAnswer> { return this.#approve(ask, gone, this.#arrivals.person); }

  async #approve(ask: ApprovalAsk, gone?: AbortSignal, messageCame?: AbortSignal): Promise<ApprovalAnswer> {
    if (messageCame?.aborted) return { optionId: DENY, overtaken: true };
    if (this.#o.escalate) return this.#o.escalate(ask).then((given) => { this.#origins.atWorkOn(originsOf(given.by)); return given; });
    const { id, answer } = this.#gate.approvals.open();
    this.#emit({ ev: "approval", id, ...ask });
    this.#notify("approval", ask.title);
    const withdrawn = (): void => { this.#gate.approvals.answer(id, DENY, undefined, true); };
    const giveWay = (): void => { this.#gate.approvals.overtake(id); };
    gone?.addEventListener("abort", withdrawn, { once: true });
    messageCame?.addEventListener("abort", giveWay, { once: true });
    return answer.finally(() => { gone?.removeEventListener("abort", withdrawn); messageCame?.removeEventListener("abort", giveWay); this.#emit({ ev: "settled", id }); });
  }

  #canAsk(): boolean { return !this.#o.noQuestions && !!attempt(() => this.#o.attended?.()); }
  async #consent(ask: ScreenAsk, tool: string, gone: AbortSignal): Promise<"once" | "app" | "no"> {
    if (this.#o.noQuestions && !this.#o.escalate) return "no";
    const lines = ask.lines.map((l) => this.#vault.hide(l).text);
    const given = await this.#approveNow({ title: `Computer: ${ask.about} ${ask.app}`, options: approvalOptions(ask.app), tool, screen: { ...ask, lines } }, gone);
    if (given.optionId === ALLOW_ALWAYS) return given.by ? "once" : "app";
    return given.optionId === ALLOW ? "once" : "no";
  }

  async #askPerson(questions: QuestionItem[], signal: AbortSignal, tool: string): Promise<string> {
    this.#questioned = true;
    this.#sinceAnswer = 0;
    this.#questionEnd = "nobody";
    if (!this.#canAsk()) return NOBODY_ANSWERS;
    if (this.#asked >= MOST_QUESTIONS_PER_TURN) return "You have asked enough in this turn. Decide yourself, say what you assumed, and go on.";
    this.#asked++;
    const given = await this.#question(questions, signal, tool);
    if (given) { this.#questionEnd = "answered"; return answersText(questions, given); }
    if (this.#personWaits()) { this.#questionEnd = "answered"; return WROTE_INSTEAD; }
    return signal.aborted ? "[interrupted]" : `No answer came in time. ${NOBODY_ANSWERS}`;
  }

  async #askSecret(question: string, signal: AbortSignal, tool: string): Promise<{ typed: string } | { why: string }> {
    this.#questioned = true;
    if (!this.#canAsk()) return { why: "Nobody can type it now. Say what the person has to run themselves, and go on with the rest." };
    if (this.#asked >= MOST_QUESTIONS_PER_TURN) return { why: "You have asked enough in this turn. Stop the program and say what is still needed." };
    this.#asked++;
    const typed = (await this.#question([{ question: this.#vault.hide(question).text, secret: true }], signal, tool))?.[0]?.[0];
    if (!typed) return { why: signal.aborted ? INTERRUPTED : this.#personWaits() ? WROTE_INSTEAD_OF_TYPING : "The person did not type it, so nothing was sent to the program. Do not ask again: say what is needed, or go on without it." };
    this.#typed.add(typed);
    this.#handedSecrets = true;
    registerSecrets([typed]);
    return { typed };
  }

  async #question(questions: QuestionItem[], signal: AbortSignal, tool: string): Promise<string[][] | undefined> {
    const messageCame = this.#arrivals.person;
    if (messageCame.aborted) return undefined;
    const { id, answer } = this.#questions.open();
    this.#emit({ ev: "question", id, questions, tool });
    this.#notify("question", questions[0]?.question ?? "The agent has a question");
    const wait = this.#o.askWaitMs ?? 0;
    const timer = wait > 0 ? setTimeout(() => { if (!tool.startsWith("mcp:") && !this.#o.gate && !questions.some((q) => q.secret)) this.#expired.set(id, questions); for (const old of [...this.#expired.keys()].slice(0, -20)) this.#expired.delete(old); this.#questions.close(id); }, wait) : undefined;
    const stop = (): void => this.#questions.close(id);
    for (const end of [signal, messageCame]) end.addEventListener("abort", stop, { once: true });
    try { return await answer; }
    finally { clearTimeout(timer); for (const end of [signal, messageCame]) end.removeEventListener("abort", stop); this.#emit({ ev: "settled", id }); }
  }

  #restoreTodos(): void {
    this.#todos = []; this.#sinceTodo = 0;
    for (const m of [...this.#messages].reverse()) {
      const call = m.role === "assistant" ? [...(m.toolCalls ?? [])].reverse().find((c) => c.name === TODO_TOOL_NAME) : undefined;
      if (!call) continue;
      const parsed = parseTodos(parseLenient(call.arguments)?.todos);
      if ("entries" in parsed) this.#todos = parsed.entries;
      return;
    }
  }

  #answer(call: ToolCall, output: string): void {
    const note = this.#notes.get(call.id);
    const kind = this.#kinds.get(call.id) ?? "";
    const message: Message = { role: "tool", toolCallId: call.id, content: this.#toolMessage(output, call.name) };
    this.#messages.push(message);
    if (note) { this.#keptOut.set(message, note); this.#keptKind.set(message, kind); this.#forgetOlderCaptures(false); }
  }

  #forgetOlderCaptures(always: boolean): void {
    const newest = new Map<string, Message>();
    for (const message of this.#keptOut.keys()) newest.set(this.#keptKind.get(message) ?? "", message);
    const stale = [...this.#keptOut.keys()].filter((m) => newest.get(this.#keptKind.get(m) ?? "") !== m);
    if (!always && estimateTokens(stale) <= this.#window * STALE_CAPTURE_SHARE) return;
    for (const message of stale) {
      const note = this.#keptOut.get(message)!;
      const at = this.#messages.indexOf(message);
      if (at >= 0) this.#messages[at] = { ...message, content: note };
      this.#keptOut.delete(message);
      this.#keptKind.delete(message);
    }
  }

  #showPictures(): void {
    const all = this.#pictures.splice(0);
    for (const own of [false, true]) {
      const group = all.filter((p) => this.#notes.has(p.call) === own);
      if (!group.length) continue;
      const message: Message = { role: "user", content: [{ type: "text", text: "The picture from the tool result above:" }, ...group.map((p) => p.part)], ...this.#saidFrom() };
      this.#messages.push(message);
      if (own) { this.#keptOut.set(message, [...new Set(group.map((p) => this.#notes.get(p.call)!))].join(" ")); this.#keptKind.set(message, this.#kinds.get(group[0]!.call) ?? ""); this.#forgetOlderCaptures(false); }
    }
    this.#notes.clear();
    this.#kinds.clear();
  }

  #toolMessage(output: string, tool: string): string {
    this.#codeOffer.count(tool, output);
    if (this.#sinceTodo < STALE_AFTER_STEPS || !this.#todos.some((e) => e.status !== "completed")) return output;
    const steps = this.#sinceTodo;
    this.#sinceTodo = 0;
    return `${output}\n${staleNote(steps)}`;
  }

  #presentPlan(reply: ModelReply): boolean {
    const exit = reply.calls.find((c) => c.name === PLAN_TOOL_NAME);
    if (!exit) return false;
    let plan = "";
    try { plan = String((JSON.parse(exit.arguments || "{}") as { plan?: unknown }).plan ?? "").trim(); } catch {}
    for (const c of reply.calls) this.#messages.push({ role: "tool", toolCallId: c.id, content: c === exit ? "Plan presented to the user for approval." : "Skipped: planning is finished." });
    this.#emit({ ev: "text", text: `${reply.content ? "\n\n" : ""}${plan}\n` });
    this.#emit({ ev: "plan_proposal", id: `plan${this.#messages.length}` });
    return true;
  }

  #relayApproval(ask: ApprovalAsk, parent: string, answeredBy: (origins: readonly string[]) => void): Promise<ApprovalAnswer> {
    const asked = this.#relay.then(() => this.#approve({ ...ask, title: `A helper asks: ${ask.title}`, tool: `${parent}.${ask.tool}` })).then((given) => { answeredBy(originsOf(given.by)); return given; });
    this.#relay = asked.catch(() => undefined);
    return asked;
  }

  async #delegate(parent: string, task: { description: string; prompt: string; agent?: string; background?: boolean }, signal: AbortSignal, overdue?: AbortSignal): Promise<string> {
    const given: HelperTask = { prompt: task.prompt, ...(task.agent ? { agent: task.agent } : {}), mode: this.#mode, modeFrom: this.#gate.mode.lentBy, conversation: crypto.randomUUID() };
    const own = new AbortController(), kept = new KeptFromNow();
    let id: string | undefined;
    const worked = this.#helper(parent, given, own.signal, kept, { origins: this.#origins.current(), shown: () => id === undefined, answeredBy: (by) => (id === undefined ? this.#origins.atWorkOn(by) : this.#origins.helperJoined(id, by)) });
    const letGo = (): string => {
      const work = this.#apart.start("helper", task.description || task.prompt.slice(0, 60), given);
      id = work.id;
      this.#origins.helperStarted(id);
      kept.keepIn(this.#helperStore());
      this.#goOnApart(work, own, worked);
      return id;
    };
    if (task.background) return `Helper ${letGo()} started in the background. Its answer arrives as a message when it ends; go on with other work.`;
    return this.#orGoesOn(worked, own, signal, overdue, () => helperGoesOn(letGo()));
  }

  async #orGoesOn(worked: Promise<string>, own: AbortController, signal: AbortSignal, overdue: AbortSignal | undefined, letGo: () => string): Promise<string> {
    const stop = (): void => own.abort();
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const answer = overdue ? await unlessFired(worked, overdue) : await worked;
      return answer === FIRED ? (signal.aborted ? await worked : letGo()) : answer;
    } finally { signal.removeEventListener("abort", stop); }
  }

  #goOnApart(work: ApartWork, own: AbortController, worked: Promise<string>): void {
    const { id } = work;
    this.#background.set(id, own);
    this.#save();
    const handed: Promise<void> = worked.catch((e: unknown) => `Error: it could not finish: ${e instanceof Error ? e.message : String(e)}`).then((result) => {
      this.#helpers.delete(handed);
      if (this.#background.get(id) !== own || this.#closing.signal.aborted) return;
      this.#background.delete(id);
      const answer = `${HELPER_WORDS.title(work)}\n${result}`;
      this.#apart.answered(work, answer, this.#origins.helperEnded(id));
      if (this.#origins.book.allows(work.origins)) this.#emit({ ev: "notice", msg: HELPER_WORDS.notice(work) });
      this.#save();
      const told = this.#newsTold.has(newsKey(answer)), pause = told ? this.#pauseBefore(answer) : 0;
      this.#noteNews(answer);
      const deliver = (): void => this.#report(work);
      if (pause) setTimeout(deliver, pause).unref?.(); else deliver();
    });
    this.#helpers.add(handed);
  }

  #worksOn(): number { return [...this.#background.keys()].filter((id) => id.startsWith(WORK)).length; }

  #stopApart(id: string): boolean {
    const work = this.#background.get(id);
    work?.abort();
    return work !== undefined;
  }

  async #helper(parent: string, task: HelperTask, signal: AbortSignal, store: KeptFromNow, { origins, shown, answeredBy }: { origins: readonly string[]; shown: () => boolean; answeredBy: (origins: readonly string[]) => void }): Promise<string> {
    const def = task.agent ? this.#o.agents?.find((a) => a.name === task.agent) : undefined, begun = (store.load(task.conversation)?.length ?? 0) > 0;
    const mode = this.#origins.book.allows(task.modeFrom) ? task.mode : this.#mode, writes = mode !== "plan";
    if (begun) await Promise.all(this.#loading);
    let answer = "";
    let steps = 0;
    const copy = writes && def?.isolation === "worktree" ? await isolate(this.#o.repository, this.#o.cwd, task.copy) : undefined;
    if (copy && "error" in copy) return `Error: ${copy.error}`;
    if (copy) { task.copy = copy.base; if (!shown()) this.#save(); }
    const allowed = this.#on.filter((t) => (!def?.tools || def.tools.includes(t.name)) && !NOT_FOR_HELPERS.has(t.name) && (writes || t.readOnly));
    const helper = new Engine({
      ...(this.#code && !copy ? { code: this.#code } : {}),
      home: this.#paths.home!,
      ...(copy?.repository ?? this.#o.repository ? { repository: copy?.repository ?? this.#o.repository } : {}),
      ...(this.#o.confinement ? { confinement: copy ? { ...this.#o.confinement, repositories: () => [copy.repository] } : this.#o.confinement } : {}),
      sessionId: task.conversation, store,
      provider: this.#provider, originBook: this.#origins.book, bornOf: origins, cwd: copy?.dir ?? this.#o.cwd, window: this.#window, small: this.#small, heartbeatMs: 0,
      ...(this.#o.switcher ? { switcher: { ...this.#o.switcher, current: this.#model ?? this.#o.switcher.current } } : {}),
      allowPrivateNetwork: this.#o.allowPrivateNetwork, noQuestions: true,
      ...(this.#o.noQuestions ? {} : { escalate: (ask: ApprovalAsk) => this.#relayApproval(ask, parent, answeredBy) }),
      tools: allowed,
      ...(this.#o.rules ? { rules: this.#o.rules } : {}),
      ...(this.#o.hooks ? { hooks: this.#o.hooks } : {}),
      persona: `${this.#persona ? `${this.#persona}\n\n` : ""}${def ? `You are the helper "${def.name}". ${def.prompt}\n\n` : ""}${HELPER_RULE}`,
      ...(this.#o.instructions ? { instructions: (r) => this.#o.instructions!({ ...r, conversation: this.sessionId }) } : {}),
      ...(this.#o.search ? { search: this.#o.search } : {}),
      ...(this.#o.webProxy ? { webProxy: this.#o.webProxy } : {}),
      ...(this.#o.media ? { media: this.#o.media } : {}),
      ...(this.#o.skills ? { skills: this.#o.skills } : {}),
      emit: (e) => {
        if (e.ev === "text") answer += e.text;
        else if (e.ev === "tool") { if (startsAnswerAgain(e) && e.input !== undefined) { answer = ""; steps++; } if (shown()) this.#emit({ ...e, id: `${parent}.${e.id}`, parent }); }
        else if (e.ev === "error") answer += `\n[the helper had a problem: ${e.msg}]`;
      },
    });
    const stop = (): void => helper.handle({ cmd: "cancel" });
    signal.addEventListener("abort", stop, { once: true });
    let said: string;
    try {
      if (def?.model) helper.handle({ cmd: "model", id: def.model });
      helper.handle({ cmd: "prompt", text: begun ? HELPER_WORDS.goOn : task.prompt, mode, ...(def?.effort ? { effort: def.effort } : {}) });
      await helper.idle();
      said = signal.aborted ? "[interrupted]" : (answer.trim() || (steps ? "The helper looked around but wrote no answer." : "The helper wrote no answer."));
    } finally { signal.removeEventListener("abort", stop); await helper.shutdown(); }
    return `${said}${copy ? await copy.finish() : ""}`;
  }

  #toolFor(name: string, offered: Tool[]): Tool | undefined {
    const wanted = ALIASES[name.toLowerCase()] ?? name;
    const exact = offered.find((t) => t.name === wanted) ?? offered.find((t) => squash(t.name) === squash(wanted));
    if (exact) return exact;
    const known = this.#on.find((t) => t.name === wanted) ?? this.#on.find((t) => squash(t.name) === squash(wanted));
    return known && (this.#mode !== "plan" || known.readOnly || known.inPlan) ? known : undefined;
  }

  #within(parent: ToolCall, offered: Tool[], work?: Apart): NonNullable<ToolContext["call"]> {
    let n = 0;
    const reachable = [...offered, ...this.#on.filter((t) => EXTRA.has(t.name))].filter((t, i, all) => t.name !== EXECUTE_CODE_TOOL && all.findIndex((o) => o.name === t.name) === i && this.#toolFor(t.name, offered) === t);
    return async (name, args) => {
      if (!reachable.some((t) => t.name === name)) return { ok: false, text: `Error: a script cannot call ${name || "that"}. It can call: ${reachable.map((t) => t.name).join(", ")}.` };
      let failed = false;
      const text = await this.#runTool({ id: `${parent.id}.${++n}`, name, arguments: JSON.stringify(args) }, offered, { parent: parent.id, ended: (f) => { failed = f; }, ...(work ? { work } : {}) });
      return { ok: !failed, text };
    };
  }

  async #runTool(call: ToolCall, offered: Tool[], nested?: { parent?: string; ended: (failed: boolean) => void; work?: Apart }, gone?: AbortSignal): Promise<string> {
    if (!this.#origins.allowedNow()) return "[interrupted]";
    const signal = nested?.work?.stop.signal ?? (gone ? AbortSignal.any([this.#abort.signal, gone]) : this.#abort.signal);
    let t0 = Date.now();
    let calledWith: { input?: unknown } = this.#inputOf(call);
    const withInput = (e: EngineEvent): EngineEvent => {
      if (e.ev !== "tool") return e;
      if (e.status === "running") { if (e.input !== undefined) calledWith = { input: e.input }; return e; }
      return { ...e, ...calledWith };
    };
    const emit = (raw: EngineEvent): void => {
      const e = withInput(raw);
      if (nested && e.ev === "tool") { if (e.status !== "running") nested.ended(e.status === "error"); if (!nested.work?.id) this.#emit(nested.parent ? { ...e, parent: nested.parent } : e); } else this.#emit(e);
    };
    const fail = (message: string, outcome?: ToolOutcome): string => { emit({ ev: "tool", id: call.id, name: call.name, status: "error", output: message, startedAt: t0, ms: Date.now() - t0, ...(outcome ? { outcome } : {}) }); return message; };
    const tool = this.#toolFor(call.name, offered);
    const off = tool ? undefined : this.#tools.find((t) => !this.#on.includes(t) && (t.name === call.name || squash(t.name) === squash(call.name)));
    if (off) return fail(`Error: the tool ${off.name} is turned off by the person. Do not look for a way around it: say what you could not do.`);
    if (!tool) return fail(`Error: there is no tool "${call.name}". Use one of: ${offered.map((t) => t.name).join(", ")}${this.#mode === "plan" ? " (plan mode only allows reading)" : ""}.${offered.some((t) => t.name === "Bash") ? ' To run a command: Bash {"command": "ls -la"}' : ""}`);

    let args = parseLenient(call.arguments);
    if (!args) return fail(`Error: the arguments for ${call.name} must be a JSON object such as ${exampleArguments(tool.parameters)}. Send them again.`);
    const flaw = (a: Record<string, unknown>): string | undefined => {
      const missing = (Array.isArray(tool.parameters.required) ? (tool.parameters.required as string[]) : []).filter((k) => a[k] === undefined);
      if (missing.length) return `Error: ${tool.name} needs ${missing.join(", ")}: ${exampleArguments(tool.parameters)}. Send the call again with it.`;
      const bad = FILE_WRITERS.has(tool.name) ? this.#vault.restore(textOf(a)).unknown : [];
      return bad.length ? `Error: ${bad[0]} is not a value you can write: it stands for a secret you were not shown, or one this conversation does not know any more. To keep a value as it is, write the [hidden:N] mark that Read gave for it; otherwise ask the person for the value.` : undefined;
    };
    if (tool.fixArgs) args = tool.fixArgs(args);
    const problem = flaw(args);
    if (problem) return fail(problem);
    let placed: PathFound | undefined;
    const named = tool.path && args[tool.path.in];
    if (tool.path && typeof named === "string" && named) {
      const where = { cwd: this.#o.cwd, ...(this.#paths.home ? { home: this.#paths.home } : {}), repository: this.#o.repository, signal };
      placed = tool.path.mayBeNew ? pathForNew(named, where) : await pathFound(named, where).catch(() => undefined);
      if (placed?.path) args = { ...args, [tool.path.in]: placed.path };
    }
    emit({ ev: "tool", id: call.id, name: tool.name, status: "running", input: this.#shown(args) });

    let hookAsk: string | undefined, hookContext: string | undefined;
    if (this.#o.hooks) {
      const before = await this.#o.hooks.pre({ tool: tool.name, input: args }, signal).catch((): PreVerdict => ({ notes: [] }));
      for (const note of before.notes) this.#emit({ ev: "notice", msg: note });
      this.#hookSaid(before.said, call.id, tool.name);
      if (before.block) return fail(`Blocked by a hook: ${before.block}`, "blocked");
      if (before.updatedInput) {
        const changed = tool.fixArgs ? tool.fixArgs({ ...args, ...before.updatedInput }) : { ...args, ...before.updatedInput };
        const wrong = flaw(changed);
        if (wrong) return fail(`Blocked by a hook: it changed the input to something ${tool.name} cannot take. ${wrong}`, "blocked");
        args = changed;
        emit({ ev: "tool", id: call.id, name: tool.name, status: "running", input: this.#shown(args) });
      }
      hookAsk = before.ask;
      hookContext = before.context;
    }

    if (tool.name === "Bash") await personShell();
    const judgedByMode = judge({ mode: this.#mode, tool, args, cwd: this.#o.cwd, paths: this.#paths, rules: this.#o.rules, allowed: this.#gate.allowed, knownUrl: (u) => this.#knownUrl(u), readable: this.#readable(), outside: this.#gate.outside, secrets: () => this.#secrets(), held: () => this.#held(), own: this.#own() });
    const judged: Judgement = hookAsk && judgedByMode.kind === "go" ? { kind: "ask", scope: approvalScope(tool.name, args, this.#o.cwd), strange: false } : judgedByMode;
    if (judged.kind === "stop") return fail(judged.message, "blocked");
    if (judged.kind === "ask") {
      const { scope, risk, strange } = judged;
      if (this.#o.noQuestions && !this.#o.escalate) return fail(`Blocked: this needs the person's say-so${risk ? ` (${risk.reason})` : ""}, and a helper cannot ask. Do not try again; say what you wanted to do.`, "blocked");
      {
        const change = approvalChange(tool.name, this.#shown(args));
        const asked = attempt(() => tool.asks?.(args!, { cwd: this.#o.cwd, ...(isConfined(this.#kind) || this.#o.outside || this.#o.within ? { root: this.#o.cwd } : {}) }))?.upload;
        const upload = asked ? { ...asked, path: this.#vault.hide(asked.path).text } : undefined;
        const editable = tool.name === "Bash" && typeof args.command === "string" ? this.#vault.hide(args.command).text : undefined;
        const given = await this.#approveNow({ title: this.#vault.hide(withOrigin(strange ? `Open an address that was not in your request: ${String(args.url)}` : attempt(() => tool.title(args!)) ?? `Run ${tool.name}`, judged.copied)).text, options: judged.settings ? onceOptions(editable) : approvalOptions(scope.phrase, editable), tool: call.id, ...(upload ? { upload } : {}), ...(change ? { change } : {}), ...(risk ? { risk: risk.reason } : hookAsk ? { risk: `A hook asks first: ${hookAsk}` } : {}), ...(judged.settings ? { settings: true as const } : {}) }, signal);
        if (given.optionId === ALLOW_ALWAYS) for (const k of scope.keys ?? [scope.key]) this.#gate.allowed.allow(k, given.by);
        else if (given.optionId === EDIT && editable !== undefined && given.input?.trim()) {
          const typed = this.#vault.restore(given.input.trim());
          if (typed.unknown.length) return fail(`Not run: ${typed.unknown.join(", ")} stands for a secret that is not known any more. Read the file again for its mark, or give the value.`, "blocked");
          args = { ...args, command: typed.text };
          const again = hardBlock(tool.name, args, this.#o.cwd, this.#paths);
          if (again) return fail(`Blocked: ${again}. navvied never does this.`, "blocked");
          const rule = this.#o.rules?.check(tool.name, args);
          if (rule?.kind === "deny") return fail(`Blocked by the permission rule ${rule.rule}.`, "blocked");
          emit({ ev: "tool", id: call.id, name: tool.name, status: "running", input: this.#shown(args) });
        } else if (signal.aborted) return fail("[interrupted]", "stopped");
        else if (given.overtaken) return fail(PERSON_WROTE, "redirected");
        else if (given.optionId !== ALLOW && given.optionId !== EDIT) {
          const said = given.input?.trim();
          return fail(said ? `Not run. The person said: ${this.#vault.hide(said).text}` : given.unasked ? "Not run: nobody could be asked, so it was refused." : "The user denied this action.", "denied");
        }
      }
    }
    if (signal.aborted) return fail("[interrupted]", "stopped");
    if (!tool.readOnly) this.#beforeWrite(tool.name, args);
    t0 = Date.now();

    let pending = "", sent = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const flush = (): void => { timer = undefined; if (pending) { emit({ ev: "tool", id: call.id, name: tool.name, status: "running", live: pending }); pending = ""; } };
    const safe = new Redactor();
    let over = false;
    const live = (raw: string): void => { const chunk = safe.push(raw); if (over || !chunk || sent > LIVE_MOST) return; sent += chunk.length; pending += chunk; timer ??= setTimeout(flush, LIVE_EVERY_MS); };
    let meta: { denied?: Denial; code?: number | null; truncated?: boolean; timedOut?: boolean; background?: boolean; cached?: boolean; screen?: ScreenOutcome; picture?: PictureInfo; media?: MediaFile } = {};
    let output: string, overtaken = false, apart: Apart | undefined;
    try {
      this.#gate.outside.record(tool.name, args, this.#o.cwd);
      this.#keptPassedChecks().noteCall(tool.name, args, this.#checks);
      for (const p of touchedPaths(tool.name, args, { cwd: this.#o.cwd, home: this.#paths.home! })) this.#touched.add(resolve(this.#o.cwd, p));
      const changes: [string, string, string][] = [];
      if (tool.goesOn && !tool.readOnly && !nested) apart = { stop: new AbortController() };
      const cutShort = apart?.stop.signal ?? (tool.readOnly && !tool.givesWay && !nested ? AbortSignal.any([signal, this.#arrivals.overdue]) : signal);
      const execute = (unconfined?: true): Promise<string> => this.#leftWhenDeaf(tool.run(this.#restored(tool.name, args), { ...(this.#code ? { code: this.#code, textChanged: (path: string, before: string, after: string) => { changes.push([path, before, after]); } } : {}), ...(placed?.likely ? { likely: placed.likely } : {}), cwd: this.#o.cwd, home: this.#paths.home!, ...(isConfined(this.#kind) || this.#o.outside || this.#o.within ? { root: this.#o.cwd } : {}), signal: cutShort, ...(nested ? {} : { arrivals: this.#arrivals }), emit: (e) => { if (e.ev === "plan") { this.#todos = e.entries; this.#sinceTodo = 0; } this.#emit(e.ev === "plan" ? { ...e, ...(this.#turnQid ? { qid: this.#turnQid } : {}), tool: call.id } : e.ev === "browser" ? { ...e, tool: call.id } : e); }, ask: (q, s) => this.#askPerson(q, s, call.id), askSecret: (question: string, stop: AbortSignal) => this.#askSecret(question, stop, call.id), live, report: (m) => { meta = { ...meta, ...m }; }, allowPrivateNetwork: this.#o.allowPrivateNetwork, window: this.#window, shell: this.#shell, jobs: this.#jobs, env: ChildEnv.scrubbed(process.env, this.#o.env), credentials: () => ({ secrets: this.#secrets(), origins: this.#named() }), ...(this.#o.backend ? { backend: this.#o.backend } : {}), ...(this.#o.recall ? { recall: this.#o.recall } : {}), ...(this.#o.peers ? { peers: this.#o.peers } : {}), ...(this.#o.schedule ? { schedule: this.#o.schedule, origins: this.#origins.current() } : {}), ...(this.#o.colleagues ? { colleagues: this.#colleaguesOfTurn(this.#o.colleagues) } : {}), ...(this.#o.search ? { search: this.#o.search } : {}), ...(this.#o.repository ? { repository: this.#o.repository } : {}), ...(this.#o.toolFolder ? { folder: this.#o.toolFolder, ...(this.#o.toolFolderRoot ? { folderRoot: this.#o.toolFolderRoot() } : {}) } : {}), ...(this.#computer ? { computer: this.#computer, consent: (ask: ScreenAsk) => this.#consent(ask, call.id, signal) } : {}), outside: (text) => { this.#gate.outside.note(text); this.#trail.noteOutside(); }, ...(this.#o.media ? { media: this.#o.media } : {}), ...(this.#o.webProxy ? { webProxy: this.#o.webProxy } : {}), ...(this.#o.skills ? { skills: this.#o.skills } : {}), ...(this.#o.memory ? { memory: this.#memory()!, said: () => this.#personSaid().map((m) => m.text) } : {}), helper: (task, signal) => this.#delegate(call.id, task, signal, nested ? undefined : this.#arrivals.overdue), files: this.#files, show: (p) => { this.#pictures.push({ part: p, call: call.id }); }, keepOut: (note, kind) => { this.#notes.set(call.id, note); this.#kinds.set(call.id, kind ?? ""); }, ...(this.#vision !== undefined ? { vision: this.#vision } : {}), mode: this.#mode, ...(this.#gate.outside.seen ? { untrusted: true } : {}), ...(this.#trailed().outsideSeen ? { seenOutside: true as const } : {}), madeHere: (file) => this.#trail.wrote(file), checks: this.#checks, ...(this.#o.skillBook ? { skillBook: this.#o.skillBook } : {}), ...(this.#o.skillApproval ? { skillApproval: this.#o.skillApproval } : {}), ...(this.#o.compare ? { compare: this.#o.compare } : {}), ...(this.#o.compareHeld ? { compareHeld: this.#o.compareHeld } : {}), call: this.#within(call, offered, apart), stopWork: (id: string) => this.#stopApart(id), keep: (key, make) => { let v = this.#kept.get(key); if (!v) { v = make(); this.#kept.set(key, v); } return v as ReturnType<typeof make>; }, sandbox: this.#sandbox, ...(unconfined ? { unconfined } : {}) }), cutShort);
      if (tool.name === "Bash") await this.#o.confinement?.ready;
      output = apart ? await this.#mayGoOn(tool, attempt(() => tool.title(args!)) ?? tool.name, apart, execute(), signal) : await execute();
      if (cutShort.aborted && !signal.aborted) { overtaken = true; output = CUT_FOR_MESSAGE; }
      if (tool.name === "Read" && typeof args.file_path === "string") this.#code?.saw(abs(this.#o.cwd, args.file_path, this.#paths.home));
      for (const change of changes) output += await this.#code!.changed(...change);
      if (placed?.note) output = `${placed.note}\n${output}`;
      if (meta.denied && tool.name === "Bash") { const { denied, ...rest } = meta; meta = rest; output = await this.#afterSandbox(call.id, args, denied, output, execute, signal); }
    } catch (e) { output = `Error: ${e instanceof Error ? e.message : String(e)}`; }
    over = true;
    clearTimeout(timer);
    flush();
    if (apart?.id) meta = { ...meta, background: true };
    else if (tool.name === "Read" || tool.name === "Grep" || FILE_WRITERS.has(tool.name)) output = this.#unseen(output);
    else if (tool.name === COMPUTER_TOOL) output = this.#vault.hide(output).text;
    else if (this.#handedSecrets || (tool.fromOutside && this.#typed.size)) output = this.#vault.hide(output, this.#secrets()).text;
    if (tool.name === "Read" || tool.name === "Grep") this.#gate.outside.read(output);
    const media = meta.media && !this.#notes.has(call.id) ? this.#o.shelf?.keep(meta.media) : undefined;
    const note = this.#notes.get(call.id);
    if (!nested?.parent) output = withinBudget(tool.name, output, this.#window);
    if (!apart?.id) output = this.#framed(tool, output);
    const stopped = signal.aborted || output.endsWith("[interrupted]");
    const outcome: ToolOutcome | undefined = meta.timedOut ? "timeout" : stopped ? "stopped" : overtaken ? "redirected" : meta.background ? "background" : undefined;
    const failed = output.startsWith("Error:") || outcome === "timeout" || outcome === "stopped" || overtaken;
    if (tool.name === "Remember" && /^(Remembered|Replaced|Merged with|Not kept yet|That is already remembered)/.test(output)) this.#keptByModel = true;
    emit({ ev: "tool", id: call.id, name: tool.name, status: failed ? "error" : "done", output: note ?? output, startedAt: t0, ms: Date.now() - t0, ...(meta.code !== undefined ? { code: meta.code } : {}), ...(meta.truncated ? { truncated: true as const } : {}), ...(meta.cached ? { cached: true as const } : {}), ...(meta.screen ? { screen: meta.screen } : {}), ...(meta.picture ? { picture: meta.picture } : {}), ...(media ? { media } : {}), ...(outcome ? { outcome } : {}) });
    if (this.#o.hooks) {
      const after = await this.#o.hooks.post({ tool: tool.name, input: args, output: note ?? output }, signal).catch((): { notes: string[]; context?: string; said?: HookSaid[] } => ({ notes: [] }));
      for (const note of after.notes) this.#emit({ ev: "notice", msg: note });
      this.#hookSaid(after.said, call.id, tool.name);
      hookContext = [hookContext, after.context].filter(Boolean).join("\n") || undefined;
    }
    return hookContext ? `${output}\n\n[Added by the user's hook]\n${hookContext}` : output;
  }

  #framed(tool: Tool, output: string): string {
    if (!tool.fromOutside) return output;
    const framed = output.startsWith("Error:") ? output : untrusted(sourceOf(tool.name), output);
    this.#gate.outside.note(framed);
    return framed;
  }

  #mayGoOn(tool: Tool, title: string, apart: Apart, worked: Promise<string>, signal: AbortSignal): Promise<string> {
    const what = this.#vault.hide(title).text;
    return this.#orGoesOn(worked, apart.stop, signal, this.#arrivals.overdue, () => {
      const work = this.#apart.start(WORK, what), id = apart.id = work.id;
      this.#origins.workGoesOn(id);
      const shown = worked.then((late) => this.#framed(tool, withinBudget(tool.name, this.#vault.hide(late, this.#secrets()).text, this.#window)));
      this.#goOnApart(work, apart.stop, shown);
      return workGoesOn(id, what);
    });
  }

  #hookSaid(said: readonly HookSaid[] | undefined, step?: string, tool?: string): void {
    for (const s of said ?? []) this.#emit({ ev: "hook", event: s.event, decision: s.decision, hook: this.#vault.hide(s.hook).text, ...(s.source ? { source: s.source } : {}), ...(step ? { step } : {}), ...(tool ? { tool } : {}), ...(s.reason ? { reason: this.#vault.hide(s.reason).text } : {}) });
  }

  #nearlyFull(): boolean { return this.#lastContext > this.#window * AHEAD_AT; }

  #adopt(next: Message[]): void {
    const open = unfinished(this.#todos);
    if (open && typeof next[0]?.content === "string") next[0] = { ...next[0], content: `${next[0].content}\n\n${open}` };
    const summed = joinedOrigins(next[0]?.origins, ...this.#messages.filter((m) => !next.includes(m)).map((m) => m.origins));
    if (next[0] && summed.length) next[0] = { ...next[0], origins: summed };
    this.#messages = next;
    this.#told.clear();
    for (const message of [...this.#keptOut.keys()]) if (!next.includes(message)) { this.#keptOut.delete(message); this.#keptKind.delete(message); }
    this.#emit({ ev: "summarized" });
    this.#lastContext = estimateTokens(next);
    this.#emit({ ev: "usage", ctx: this.#lastContext, win: this.#window, out: 0 });
    this.#save();
  }

  async #compact(manual = false, keep: number = KEEP_TAIL): Promise<boolean> {
    this.#emit({ ev: "phase", name: "compacting" });
    if (this.#o.hooks?.compact) for (const note of (await this.#o.hooks.compact({ manual }, this.#abort.signal).catch(() => ({ notes: [] as string[] }))).notes) this.#emit({ ev: "notice", msg: note });
    try {
      const hide = (t: string): string => hideSecrets(t, this.#secrets()), ahead = manual || keep !== KEEP_TAIL ? undefined : await this.#ahead.take(this.#messages, this.#abort.signal);
      if (ahead) this.#adopt(withSummary(hide(ahead.text), this.#messages.slice(ahead.covers)));
      this.#forgetOlderCaptures(true);
      if (ahead && !shouldCompact(estimateTokens(this.#messages), this.#window)) return true;
      const next = await compactMessages(this.#messages, this.#provider, this.#abort.signal, keep, { retry: (info) => this.#emit({ ev: "retry", ...info }), hide });
      if (!next) { if (manual) this.#emit({ ev: "error", msg: "Nothing to compact yet — the conversation is still short." }); return ahead !== undefined; }
      this.#adopt(next);
      return true;
    } catch (e) {
      this.#emit({ ev: "error", msg: `Couldn't compact: ${e instanceof Error ? e.message : String(e)}` });
      return false;
    } finally { this.#emit({ ev: "phase", name: "" }); }
  }

  #beforeWrite(tool: string, args: Record<string, unknown>): void {
    for (const file of changedPaths(tool, args)) {
      const target = resolve(this.#o.cwd, file);
      this.#written.add(target);
      if (this.#checkpoint) this.#keptForUndo(() => this.#o.checkpoints?.add(this.#checkpoint!, target));
    }
  }

  #save(): void {
    try {
      this.#o.store?.save(this.sessionId, this.#withoutSecrets(this.#keptOut.size ? this.#messages.map((m) => this.#keptViewOf(m)) : this.#messages), this.#sessionState());
      this.#saveFailed = false;
    } catch (e) {
      this.#log({ at: "save_failed", error: e instanceof Error ? e.message : String(e) });
      if (!this.#saveFailed) this.#emit({ ev: "notice", msg: `The conversation could not be saved: ${e instanceof Error ? e.message : String(e)}` });
      this.#saveFailed = true;
    }
  }

  #keptViewOf(m: Message): Message {
    const note = this.#keptOut.get(m);
    if (note === undefined) return m;
    const had = this.#keptView.get(m);
    if (had?.content === note) return had;
    const view = { ...m, content: note };
    this.#keptView.set(m, view);
    return view;
  }

  #withoutSecrets(messages: readonly Message[]): Message[] {
    const secrets = this.#secrets(), key = secrets.join("\0");
    if (key !== this.#hiddenFor) { this.#hiddenFor = key; this.#hidden = new WeakMap(); }
    const hide = (t: string): string => this.#vault.hide(t, secrets).text;
    return messages.map((m) => {
      const known = this.#hidden.get(m);
      if (known) return known;
      const content = typeof m.content === "string" ? hide(m.content) : m.content?.map((p) => (p.type === "text" ? { ...p, text: hide(p.text) } : p));
      const toolCalls = m.toolCalls?.map((c) => ({ ...c, arguments: hideArguments(c.arguments, hide) }));
      const kept: Message = { ...m, ...(content !== undefined ? { content } : {}), ...(toolCalls ? { toolCalls } : {}) };
      this.#hidden.set(m, kept);
      return kept;
    });
  }

  #inputOf(call: ToolCall): { input?: Record<string, unknown> } {
    const input = parseLenient(call.arguments);
    return input ? { input: this.#shown(input) } : {};
  }

  #shown(args: Record<string, unknown>): Record<string, unknown> {
    const secrets = this.#secrets();
    return hideIn(args, (t) => this.#vault.hide(t, secrets).text) as Record<string, unknown>;
  }

  #secrets(): string[] { return [...new Set([...secretsNow(), ...this.#typed])].sort((a, b) => b.length - a.length); }

  #named(): string[] {
    const found = new Set<string>();
    for (const m of this.#messages) if (m.role === "user" && !m.context) for (const o of originsIn(typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" "))) found.add(o);
    return [...found];
  }

  #knownUrl(url: unknown): boolean {
    if (typeof url !== "string") return false;
    const key = (u: string): string => PageCache.key(u).replace(/\/$/, "");
    const urls = (t: string): string[] => (t.match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ""));
    const names = new Map<string, string>();
    const known = new Set<string>();
    for (const m of this.#messages) {
      const text = typeof m.content === "string" ? m.content : (m.content ?? []).map((p) => (p.type === "text" ? p.text : "")).join(" ");
      if (m.role === "assistant") for (const c of m.toolCalls ?? []) names.set(c.id, c.name);
      else if ((m.role === "user" && !m.context) || (m.role === "tool" && ["WebSearch", "WebFetch"].includes(names.get(m.toolCallId ?? "") ?? ""))) for (const u of urls(text)) known.add(key(u));
    }
    return known.has(key(url));
  }

  async #afterSandbox(id: string, args: Record<string, unknown>, d: Denial, first: string, execute: (unconfined: true) => Promise<string>, gone: AbortSignal): Promise<string> {
    const what = d.kind === "write" ? "write" : "open";
    const told = `the command was stopped by the sandbox: it tried to ${what} ${d.path}`;
    const own = this.#own(), settings = own !== undefined && (ownedBy(d.path, own) || touchesSettings("Bash", args, this.#o.cwd, own, this.#paths.home!));
    return this.#askOutside(id, args, told, first, execute, gone, relative(this.#o.cwd, d.path).startsWith(".."), settings);
  }

  async #askOutside(id: string, args: Record<string, unknown>, told: string, first: string, execute: (unconfined: true) => Promise<string>, gone: AbortSignal, away: boolean, settings: boolean): Promise<string> {
    const again = judge({ mode: this.#mode, tool: { name: "Bash", readOnly: false }, args, cwd: this.#o.cwd, paths: this.#paths, rules: this.#o.rules, allowed: this.#gate.allowed, knownUrl: (u) => this.#knownUrl(u), outside: this.#gate.outside, own: this.#own() });
    if (again.kind === "stop") return `${first}\n[${told}. It may not run outside it either. ${again.message}]`;
    const why = this.#mode === "plan" ? "Plan mode changes nothing, so it was not run outside the sandbox."
      : this.#mode === "auto" && !away ? "That place is inside what the sandbox allows, so this is a fault of the sandbox and nobody was asked. Try another way, or tell the person."
        : this.#o.noQuestions && !this.#o.escalate ? "Nobody can be asked here, so it was not run outside the sandbox."
          : undefined;
    if (why) return `${first}\n[${told}. ${why}]`;
    const command = this.#vault.hide(String(args.command ?? "")).text;
    const change = approvalChange("Bash", { command });
    const given = await this.#approveNow({ title: `Run outside the sandbox: ${command.slice(0, 300)}`, options: onceOptions(), tool: id, ...(change ? { change } : {}), risk: settings ? SETTINGS_RISK.reason : outsideRisk(String(args.command ?? ""), this.#o.cwd, this.#paths.home!, (t) => this.#vault.hide(t).text), personOnly: true, ...(settings ? { settings: true as const } : {}) }, gone);
    if (given.overtaken) return `${first}\n[${told}. The person sent a new message before saying whether it may run outside it, so it was not run again.]`;
    if (given.optionId !== ALLOW) { const said = given.input?.trim(); return `${first}\n[${told}. ${given.unasked ? "Nobody could be asked to run it outside the sandbox, so it was refused" : "The person was asked to run it outside the sandbox and said no"}${said ? `: ${this.#vault.hide(said).text}` : ""}. Do not look for a way around it: use another place, or say what you could not do.]`; }
    const output = await execute(true);
    return `${output}\n[ran outside the sandbox: ${told}; the person allowed it]`;
  }

  #own(): OwnFolders | undefined { return this.#o.ownFolders?.(this.sessionId); }

  #held(): readonly { name: string; dir: string }[] { return this.#o.held ? (attempt(() => this.#o.held?.()) ?? []) : (attempt(() => this.#o.skills?.()) ?? []).filter((s) => !s.trusted); }

  #readable(): string[] {
    const m = this.#memory();
    return [SPILL_DIR, this.#attachmentDir(), ...(m ? [m.project, m.user, m.conversation, m.team].filter((f): f is string => f !== undefined) : []), ...(attempt(() => this.#o.skills?.()) ?? []).filter((s) => s.trusted).map((s) => s.dir)];
  }

  #restored(tool: string, args: Record<string, unknown>): Record<string, unknown> {
    return FILE_WRITERS.has(tool) ? mapText(args, (t) => this.#vault.restore(t).text) : args;
  }

  #unseen(text: string): string {
    const h = this.#vault.hide(text);
    return h.count ? `${h.text}\n[${h.count} secret ${h.count === 1 ? "value is" : "values are"} hidden as [hidden:N] marks; write a mark in Edit or Write to keep that value as it is]` : h.text;
  }

  #emit(event: EngineEvent): void {
    if (event.ev === "error") this.#log({ at: "error", msg: hideSecrets(event.msg, this.#secrets()).slice(0, LOGGED_ERROR_CHARS) });
    else if (event.ev === "retry") this.#log({ at: "retry", reason: event.reason, attempt: event.attempt, of: event.of });
    attempt(() => this.#o.emit(event));
  }

  #log(entry: LogLine): void { if (this.#o.log) attempt(() => this.#o.log!({ conversation: this.sessionId, ...entry } as EngineLogEntry)); }

  #modelName(): string {
    const info = this.#o.switcher ? this.#o.switcher.models.find((m) => m.id === this.#model) : this.#o.model;
    return info?.name ?? THE_MODEL;
  }
}
