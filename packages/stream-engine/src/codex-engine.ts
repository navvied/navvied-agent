import { StepClock } from "./step-clock.ts";
import type { ChildProcess } from "node:child_process";
import { ChildEnv, spawn, OriginBook, OriginWatch, ConversationGate, joinedOrigins, originsOf } from "@navvied/engine";
import { LineSplitter, RecentIds, type Command, type Effort, type EngineEvent, type ModelInfo, type PermMode, type PromptCommand } from "@navvied/protocol";
import { killTree, launch, usesProcessGroups, NO_BACKGROUND, type AgentEngine, type Background } from "@navvied/engine";
import { CodexTranslator, changedFiles, friendlyFailure } from "./codex-translate.ts";
import { NO_UNDO_POINTS, ProgramSteps, turnNotEnded } from "./program-steps.ts";
import { DEFAULT_MODEL } from "./stream-engine.ts";
import { Lending, TOOL_CALL_MS, type Lend, type Lent } from "./lending.ts";
import { TurnContext, type TurnSource } from "./turn-context.ts";

export interface CodexEngineOptions {
  originBook?: OriginBook;
  bornOf?: readonly string[];
  command: string;
  args?: string[];
  model?: string;
  cwd: string;
  window: number;
  emit: (event: EngineEvent) => void;
  sessionId?: string;
  env?: Record<string, string>;
  signIn?: readonly string[];
  base?: NodeJS.ProcessEnv;
  models?: ModelInfo[];
  efforts?: Effort[];
  persona?: string;
  entry?: { id: string; name: string };
  gate?: ConversationGate;
  lend?: Lend;
  context?: TurnSource;
  trusted?: () => boolean;
  held?: () => string | undefined;
}

export const CODEX_BEARER = "NAVVIED_MCP_BEARER";

const PART_BREAK = "\n\n---\n\n";

function codexServer(lent: Lent): string[] {
  const set = (key: string, value: string | number): string[] => ["-c", `mcp_servers.${lent.server}.${key}=${JSON.stringify(value)}`];
  return [...set("url", lent.url), ...set("bearer_token_env_var", CODEX_BEARER), ...set("default_tools_approval_mode", "approve"), ...set("tool_timeout_sec", TOOL_CALL_MS / 1000)];
}

const SANDBOX: Record<PermMode, string> = { auto: "workspace-write", plan: "read-only", ask: "workspace-write", edits: "workspace-write", bypass: "danger-full-access" };

export function codexArgv(o: { command: string; args?: string[]; model?: string; effort?: Effort; mode: PermMode; thread?: string; lent?: Lent; trusted?: boolean }): string[] {
  return [
    o.command, ...(o.args ?? []), "exec", ...(o.thread ? ["resume", o.thread] : []),
    "--json", "--skip-git-repo-check", "-c", `sandbox_mode="${SANDBOX[o.mode]}"`, ...(o.model ? ["-m", o.model] : []), ...(o.effort ? ["-c", `model_reasoning_effort="${o.effort}"`] : []), ...(o.lent ? codexServer(o.lent) : []), ...(o.trusted ? [] : ["-c", "project_doc_max_bytes=0"]), "-",
  ];
}

interface Asked { cmd: PromptCommand; origins: readonly string[] }

export class CodexEngine implements AgentEngine {
  readonly #o: CodexEngineOptions;
  readonly #qids = new RecentIds();
  readonly #queue: Asked[] = [];
  #atWork: readonly string[] = [];
  readonly #book: OriginBook;
  readonly #watch: OriginWatch;
  readonly #gate: ConversationGate;
  readonly #lending: Lending;
  readonly #context: TurnContext;
  readonly #steps = new ProgramSteps(() => this.#lending.tools, (name, input) => { const files = changedFiles(name, input); return files.length ? files.map((file_path) => ({ name, args: { file_path } })) : [{ name, args: input }]; });
  readonly #waiters: (() => void)[] = [];
  #tr: CodexTranslator;
  #child: ChildProcess | undefined;
  #model: string | undefined;
  #effort: Effort | undefined;
  #busy = false;
  #cancelled = false;
  #closed = false;
  readonly #clock = new StepClock();

  constructor(opts: CodexEngineOptions) {
    this.#o = opts;
    this.#book = opts.originBook ?? new OriginBook();
    this.#watch = new OriginWatch(this.#book, () => this.#refuseRemoved());
    this.#gate = opts.gate ?? new ConversationGate(this.#book);
    this.#lending = new Lending(opts.lend, () => this.#refusal());
    this.#model = opts.model;
    this.#context = new TurnContext(opts.context, opts.cwd, opts.window);
    this.#tr = new CodexTranslator(opts.window);
    this.#tr.threadId = opts.sessionId ?? "";
    if (opts.sessionId) this.#emit({ ev: "session", id: opts.sessionId });
    this.#announce();
  }

  #announce(): void {
    const { models, efforts } = this.#o;
    this.#emit({
      ev: "caps", steer: false, ...(this.#o.lend ? { questions: true as const } : {}), modes: ["auto", "plan"], defaultMode: "auto", compact: false,
      ...(models?.length ? { models: models.map((m) => ({ ...m, current: m.id === (this.#model ?? DEFAULT_MODEL) })) } : this.#o.entry ? { models: [{ ...this.#o.entry, current: true }] } : {}),
      ...(efforts?.length ? { efforts } : {}),
      ...(this.#effort ? { effort: this.#effort } : {}),
    });
  }

  get #mode(): PermMode { return this.#gate.mode.current; }

  get sessionId(): string { return this.#tr.threadId; }

  handle(cmd: Command, grant?: string): void {
    switch (cmd.cmd) {
      case "prompt": return this.#prompt({ cmd, origins: joinedOrigins(this.#o.bornOf, originsOf(grant)) });
      case "cancel": return this.#cancel();
      case "approve": return this.#approve(cmd, grant);
      case "answer": case "job.stop": this.#lending.tools?.handle(cmd, grant); return;
      case "compact": this.#emit({ ev: "error", msg: "This engine cannot compact on demand." }); return;
      case "checkpoints": case "restore": this.#emit({ ev: "error", msg: NO_UNDO_POINTS }); return;
      case "model": return this.#useModel(cmd.id);
      case "effort": return this.#setEffort(cmd.level);
      case "load": this.#emit({ ev: "error", msg: "Start the program with --session <id> to continue a thread." }); return;
    }
  }

  get busy(): boolean { return this.#busy; }

  get background(): Background { return this.#lending.tools?.background ?? NO_BACKGROUND; }

  async idle(): Promise<void> {
    if (!this.#busy) return;
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
  }

  async shutdown(): Promise<void> {
    const child = this.#child;
    const ended = child && child.exitCode === null && child.signalCode === null ? new Promise<void>((done) => child.once("exit", () => done())) : undefined;
    this.close();
    await ended;
  }

  close(): void {
    this.#closed = true;
    this.#watch.release();
    this.#queue.length = 0;
    this.#gate.approvals.denyAll();
    this.#lending.close();
    this.#lending.tools?.close();
    if (this.#child) killTree(this.#child);
    this.#settle();
  }

  #useModel(id: string): void {
    if (!this.#o.models?.length) { this.#emit({ ev: "error", msg: "This engine has only one model." }); return; }
    if (!this.#o.models.some((m) => m.id === id)) { this.#emit({ ev: "error", msg: `There is no model "${id}".` }); return; }
    this.#model = id === DEFAULT_MODEL ? undefined : id;
    this.#announce();
  }

  #setEffort(level: Effort | "auto"): void {
    if (level !== "auto" && !this.#o.efforts?.includes(level)) { this.#emit({ ev: "error", msg: this.#o.efforts?.length ? `This model does not have the effort level ${level}.` : "This model has no effort setting." }); return; }
    this.#effort = level === "auto" ? undefined : level;
    this.#announce();
  }

  #emit(e: EngineEvent): void { this.#o.emit(this.#clock.stamp(e)); }

  #settle(): void { for (const w of this.#waiters.splice(0)) w(); }

  #approve(cmd: Extract<Command, { cmd: "approve" }>, grant: string | undefined): void {
    const origins = originsOf(grant);
    if (!this.#book.allows(origins)) return;
    if (this.#busy) {
      this.#atWork = joinedOrigins(this.#atWork, origins);
      this.#watch.hold(origins);
      this.#lending.tools?.programWorksFor(origins);
    }
    this.#gate.approvals.answer(cmd.id, cmd.optionId, cmd.input, undefined, grant);
  }

  #refusal(): string | undefined {
    if (!this.#busy) return "No message is being answered, so nothing was run.";
    if (!this.#book.allows(this.#atWork)) return "The device that asked for this was removed.";
    return undefined;
  }

  #refuseRemoved(): void {
    this.#drop(this.#queue.filter((q) => !this.#book.allows(q.origins)));
    if (!this.#book.allows(this.#atWork)) this.#halt();
  }

  #prompt(asked: Asked): void {
    if (!this.#book.allows(asked.origins)) {
      if (this.#o.bornOf?.length) this.#emit({ ev: "done", stop: "cancelled" });
      return;
    }
    this.#watch.hold(asked.origins);
    const { cmd } = asked;
    if (cmd.qid && !this.#qids.isNew(cmd.qid)) return;
    if (cmd.mode === "ask") {
      this.#emit({ ev: "error", msg: "This computer's engine is a program you are signed in to, and it can only run in Auto or Plan: it cannot ask before each change." });
      this.#emit({ ev: "done", stop: "error" });
      return;
    }
    if (cmd.mode) this.#gate.mode.choose(cmd.mode, asked.origins);
    if (this.#busy) { this.#queue.push(asked); if (cmd.qid) this.#emit({ ev: "queued", qid: cmd.qid, text: cmd.text, ...(cmd.images?.length ? { images: cmd.images.length } : {}) }); return; }
    this.#run(asked);
  }

  #drop(waiting: readonly Asked[], unread = false): void {
    for (const item of waiting) this.#queue.splice(this.#queue.indexOf(item), 1);
    const qids = waiting.flatMap((q) => (q.cmd.qid ? [q.cmd.qid] : []));
    if (qids.length) this.#emit({ ev: "dropped", qids, ...(unread ? { unread: true as const } : {}) });
  }

  #cancel(): void {
    this.#drop([...this.#queue], true);
    this.#halt();
  }

  #halt(): void {
    this.#gate.approvals.denyAll();
    this.#lending.tools?.handle({ cmd: "cancel" });
    if (!this.#busy) return;
    this.#cancelled = true;
    if (this.#child) killTree(this.#child);
  }

  #run({ cmd, origins }: Asked): void {
    this.#atWork = origins;
    this.#busy = true;
    this.#cancelled = false;
    if (cmd.qid) {
      this.#emit({ ev: "user", qid: cmd.qid, text: cmd.text, ...(cmd.images?.length ? { images: cmd.images.length } : {}), ...(cmd.from ? { from: cmd.from } : {}) });
      this.#emit({ ev: "taken", qid: cmd.qid });
    }
    const held = this.#o.held?.();
    if (held) { this.#emit({ ev: "error", msg: held }); this.#finish("error"); return; }
    this.#lending.tools?.programHeard(cmd.text, origins, cmd);
    void this.#context.whole(cmd.text).then((context) => {
      if (this.#closed) return;
      if (this.#cancelled) { this.#finish("cancelled"); return; }
      this.#spawn(cmd, context);
    });
  }

  #spawn(cmd: PromptCommand, context: string | undefined): void {
    const lent = this.#lending.open();
    const persona = this.#lending.persona(this.#o.persona);
    const argv = codexArgv({ ...(lent ? { lent } : {}), trusted: this.#o.trusted?.() === true, command: this.#o.command, ...(this.#o.args ? { args: this.#o.args } : {}), ...(this.#model ? { model: this.#model } : {}), ...(this.#effort ? { effort: this.#effort } : {}), mode: this.#mode, ...(this.#tr.threadId ? { thread: this.#tr.threadId } : {}) });
    let child: ChildProcess;
    try {
      const [program, ...args] = launch(argv);
      child = spawn(program!, args, { cwd: this.#o.cwd, env: ChildEnv.scrubbed(this.#o.base ?? process.env, this.#o.signIn ? { keep: this.#o.signIn } : {}).with(this.#o.env).with(lent ? { [CODEX_BEARER]: lent.token } : {}), detached: usesProcessGroups(), windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      this.#emit({ ev: "error", msg: `Could not start "${this.#o.command}": ${e instanceof Error ? e.message : String(e)}` });
      this.#finish("error");
      return;
    }
    this.#child = child;
    let ended = false;
    let started = false;
    this.#emit({ ev: "phase", name: "starting" });
    let stderr = "";
    const splitter = new LineSplitter();
    const feed = (line: string): void => {
      let json: unknown;
      try { json = JSON.parse(line); } catch { return; }
      for (const e of this.#tr.feed(json)) {
        if (!started) { started = true; this.#emit({ ev: "phase", name: "" }); }
        if (e.ev === "done") { ended = true; this.#finish(e.stop, e); continue; }
        if (e.ev === "tool" && e.input !== undefined) this.#touched(e.name, e.input);
        if (e.ev === "tool" && this.#lending.shownByNavvied(e.name)) continue;
        this.#steps.seen(e);
        this.#emit(e);
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => { try { for (const line of splitter.push(chunk)) feed(line); } catch {  } });
    child.stdout?.on("end", () => { for (const line of splitter.flush()) feed(line); });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-2000); });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`${persona && !this.#tr.threadId ? `${persona}${PART_BREAK}` : ""}${context ? `${context}${PART_BREAK}` : ""}${cmd.text}\n`);
    child.on("error", (e) => {
      if (ended) return;
      ended = true;
      this.#emit({ ev: "error", msg: `Could not start "${this.#o.command}": ${e.message}` });
      this.#finish("error");
    });
    child.on("close", () => {
      if (this.#child === child) this.#child = undefined;
      if (ended) return;
      ended = true;
      if (this.#cancelled) { this.#finish("cancelled"); return; }
      const detail = stderr.trim().split("\n").filter((l) => !/^\d{4}-\d\d-\d\dT/.test(l)).pop();
      this.#emit({ ev: "error", msg: friendlyFailure(detail || "Codex ended without answering.") });
      this.#finish("error");
    });
  }

  #touched(name: string, input: unknown): void {
    this.#context.touch(name, input);
    for (const path of changedFiles(name, input)) this.#context.touchFile(path);
  }

  #finish(stop: string, event?: Extract<EngineEvent, { ev: "done" }>): void {
    this.#lending.close();
    this.#steps.clear();
    void this.#endHostTurn(stop === "end_turn" && !this.#cancelled).then(() => this.#finished(this.#cancelled ? "cancelled" : stop, this.#cancelled ? undefined : event));
  }

  async #endHostTurn(finished: boolean): Promise<void> {
    try { await this.#lending.tools?.programTurnEnded(finished); } catch (error) { process.emitWarning(turnNotEnded(error)); }
  }

  #finished(stop: string, event?: Extract<EngineEvent, { ev: "done" }>): void {
    this.#emit(event ?? { ev: "done", stop });
    this.#busy = false;
    this.#atWork = [];
    const next = this.#queue.shift();
    if (next && !this.#closed) { this.#run(next); return; }
    this.#settle();
  }
}
