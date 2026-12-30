import { ChildEnv, bunSpawn, OriginBook, OriginWatch, ConversationGate, joinedOrigins, originsOf } from "@navvied/engine";
import { StepClock } from "./step-clock.ts";
import { LineSplitter, RecentIds, type Command, type Effort, type EngineEvent, type ModelInfo, type PermMode, type PromptCommand, type PromptFrom } from "@navvied/protocol";
import { ALLOW, ALLOW_ALWAYS, DENY, EDIT, approvalChange, approvalOptions, onceOptions, fromOutsideName, hardBlock, judge, launch, secretsNow, withOrigin, NO_BACKGROUND, type AgentEngine, type Background, type OwnFolders, type Rules } from "@navvied/engine";
import { AskServer, type AskReply, type AskedCall } from "./ask-channel.ts";
import { buildArgv } from "./argv.ts";
import { Translator } from "./translate.ts";
import { Lending, type Lend } from "./lending.ts";
import { writeMcpConfig, type McpConfigFile } from "./mcp-config-file.ts";
import { TurnContext, type TurnSource } from "./turn-context.ts";
import { NO_UNDO_POINTS, ProgramSteps, turnNotEnded } from "./program-steps.ts";

export const DEFAULT_MODEL = "default";

export interface StreamEngineOptions {
  command: string;
  originBook?: OriginBook;
  bornOf?: readonly string[];
  args?: string[];
  model?: string;
  models?: ModelInfo[];
  efforts?: Effort[];
  entry?: { id: string; name: string };
  cwd: string;
  window: number;
  emit: (event: EngineEvent) => void;
  sessionId?: string;
  persona?: string;
  guard?: string;
  rules?: Rules;
  env?: Record<string, string>;
  signIn?: readonly string[];
  base?: NodeJS.ProcessEnv;
  cancelGraceMs?: number;
  heartbeatMs?: number;
  gate?: ConversationGate;
  lend?: Lend;
  context?: TurnSource;
  trusted?: () => boolean;
  own?: (conversation: string) => OwnFolders;
}

type Child = Bun.Subprocess<"pipe", "pipe", "pipe">;

export const GUARD_PROBE = "navvied-guard-probe";

const READ_ONLY = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "WebFetch", "WebSearch", "TodoWrite", "BashOutput"]);

function titleOf(name: string, args: Record<string, unknown>): string {
  const text = (v: unknown): string => (typeof v === "string" ? v.split("\n")[0]!.slice(0, 200) : "");
  if (name === "Bash") return `Run ${text(args.command)}`;
  if (name === "Write" || name === "Edit") return `${name === "Write" ? "Write" : "Edit"} ${text(args.file_path)}`;
  if (name === "WebFetch") return `Fetch ${text(args.url)}`;
  return `Use ${name}`;
}

const imageBlock = (i: NonNullable<PromptCommand["images"]>[number]) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } });

export class StreamEngine implements AgentEngine {
  #sessionId: string;
  readonly #o: StreamEngineOptions;
  readonly #tr: Translator;
  readonly #context: TurnContext;
  #programTurn = false;
  #epoch = 0;
  #writes: Promise<void> = Promise.resolve();
  #ending: Promise<void> = Promise.resolve();
  #closingTurn = false;
  #child: Child | undefined;
  #starting = false;
  #running: { mode: PermMode; effort: Effort | undefined; model: string | undefined; trusted: boolean } | undefined;
  #model: string | undefined;
  #effort: Effort | undefined;
  #busy = false;
  readonly #originsOfProgram = new Set<string>();
  readonly #originsThisTurn = new Set<string>();
  readonly #book: OriginBook;
  readonly #watch: OriginWatch;
  readonly #gate: ConversationGate;
  readonly #lending: Lending;
  #mcpConfig: McpConfigFile | undefined;
  #endsAfterTurn = false;
  readonly #qids = new RecentIds();
  #pending = new Set<string>();
  #prompts = new Map<string, { qid: string; text: string; images: number; from?: PromptFrom }>();
  #waiters: (() => void)[] = [];
  #stderr = "";
  #killTimer: ReturnType<typeof setTimeout> | undefined;
  #heartbeat: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  readonly #clock = new StepClock();
  readonly #ask = new AskServer((call, gone) => this.#decided(call, gone));
  readonly #steps = new ProgramSteps(() => this.#lending.tools);
  #cancelledWhileClosing = false;
  #guardOk = false;

  constructor(opts: StreamEngineOptions) {
    this.#o = opts;
    this.#book = opts.originBook ?? new OriginBook();
    this.#watch = new OriginWatch(this.#book, () => this.#refuseRemoved());
    this.#gate = opts.gate ?? new ConversationGate(this.#book);
    this.#lending = new Lending(opts.lend, () => this.#refusal());
    this.#sessionId = opts.sessionId ?? "";
    this.#model = opts.model;
    this.#context = new TurnContext(opts.context, opts.cwd, opts.window);
    this.#tr = new Translator({ window: opts.window, onCompacted: () => this.#context.forget(), onTaken: (uuid) => {
      this.#pending.delete(uuid);
      const p = this.#prompts.get(uuid);
      if (!p) return;
      this.#prompts.delete(uuid);
      this.#emit({ ev: "user", qid: p.qid, text: p.text, ...(p.images ? { images: p.images } : {}), ...(p.from ? { from: p.from } : {}) });
    } });
    const every = opts.heartbeatMs ?? 15_000;
    if (every > 0) { this.#heartbeat = setInterval(() => { if (this.#busy) this.#emit({ ev: "alive" }); }, every); this.#heartbeat.unref?.(); }
    if (opts.sessionId) this.#emit({ ev: "session", id: opts.sessionId });
    this.#announce();
  }

  #announce(): void {
    const { models, efforts } = this.#o;
    this.#emit({
      ev: "caps", steer: true, ...(this.#o.lend ? { questions: true as const } : {}), modes: ["ask", "edits", "plan", "auto", "bypass"], defaultMode: "auto", compact: false,
      ...(models?.length ? { models: models.map((m) => ({ ...m, current: m.id === (this.#model ?? DEFAULT_MODEL) })) } : this.#o.entry ? { models: [{ ...this.#o.entry, current: true }] } : {}),
      ...(efforts?.length ? { efforts } : {}),
      ...(this.#effort ? { effort: this.#effort } : {}),
    });
  }

  get #mode(): PermMode { return this.#gate.mode.current; }

  get sessionId(): string { return this.#sessionId; }

  handle(cmd: Command, grant?: string): void {
    switch (cmd.cmd) {
      case "prompt": return this.#promptFrom(cmd, grant);
      case "cancel": return this.#cancel();
      case "approve": return this.#answerFrom(cmd, grant);
      case "answer": case "job.stop": this.#lending.tools?.handle(cmd, grant); return;
      case "compact": this.#emit({ ev: "error", msg: "This engine cannot compact on demand." }); return;
      case "checkpoints": case "restore": this.#emit({ ev: "error", msg: NO_UNDO_POINTS }); return;
      case "model": return this.#useModel(cmd.id);
      case "effort": return this.#setEffort(cmd.level);
      case "load": this.#emit({ ev: "error", msg: "Start the program with --session <id> to continue a session." }); return;
    }
  }

  #worksFor(origins: readonly string[]): void {
    for (const origin of origins) {
      this.#originsOfProgram.add(origin);
      this.#originsThisTurn.add(origin);
    }
    this.#watch.hold(origins);
    if (this.#busy) this.#lending.tools?.programWorksFor(origins);
  }

  #allows(origins: Iterable<string>): boolean { return this.#book.allows([...origins]); }

  #answerFrom(cmd: Extract<Command, { cmd: "approve" }>, grant: string | undefined): void {
    if (!this.#allows(originsOf(grant))) return;
    if (this.#busy) this.#worksFor(originsOf(grant));
    this.#gate.approvals.answer(cmd.id, cmd.optionId, cmd.input, undefined, grant);
  }

  #promptFrom(cmd: PromptCommand, grant: string | undefined): void {
    const origins = joinedOrigins(this.#o.bornOf, originsOf(grant));
    if (!this.#allows(origins)) {
      if (this.#o.bornOf?.length) this.#emit({ ev: "done", stop: "cancelled" });
      return;
    }
    this.#prompt(cmd, origins);
    this.#worksFor(origins);
  }

  #refusal(): string | undefined {
    if (!this.#busy) return "No message is being answered, so nothing was run.";
    if (!this.#allows(this.#originsThisTurn)) return "The device that asked for this was removed.";
    return undefined;
  }

  #refuseRemoved(): void {
    if (this.#allows(this.#originsOfProgram)) return;
    if (!this.#busy) { this.#stopChild(); return; }
    this.#endsAfterTurn = true;
    if (!this.#allows(this.#originsThisTurn)) this.#cancel();
  }

  get busy(): boolean { return this.#busy; }

  get background(): Background { return this.#lending.tools?.background ?? NO_BACKGROUND; }

  async idle(): Promise<void> {
    if (!this.#busy) return;
    await new Promise<void>((resolve) => this.#waiters.push(resolve));
  }

  async shutdown(): Promise<void> {
    const child = this.#child;
    this.close();
    await child?.exited;
  }

  close(): void {
    this.#closed = true;
    this.#watch.release();
    this.#gate.approvals.denyAll();
    this.#endLending();
    this.#lending.tools?.close();
    this.#ask.close();
    if (this.#heartbeat) clearInterval(this.#heartbeat);
    if (this.#killTimer) clearTimeout(this.#killTimer);
    try { this.#child?.kill("SIGKILL"); } catch {  }
    this.#settle();
  }

  #dropPending(): void {
    const qids = [...this.#pending].flatMap((uuid) => { const q = this.#prompts.get(uuid)?.qid; return q ? [q] : []; });
    this.#pending.clear();
    if (qids.length) this.#emit({ ev: "dropped", qids, unread: true });
  }

  #prompt(cmd: PromptCommand, origins: readonly string[]): void {
    if (cmd.qid && !this.#qids.isNew(cmd.qid)) return;
    const mode: PermMode = cmd.mode ?? this.#mode;
    const effort = cmd.effort ?? this.#effort;
    if (!this.#busy && this.#child && (mode !== this.#running?.mode || effort !== this.#running?.effort || this.#model !== this.#running?.model || this.#trusted() !== this.#running?.trusted)) this.#stopChild();
    if (cmd.mode) this.#gate.mode.choose(mode, origins);
    this.#effort = effort;

    if (!this.#child && this.#o.guard && !this.#guardOk) {
      this.#busy = true;
      this.#checked = this.#checked.then(async () => {
        if (!this.#guardOk) {
          const why = await this.#checkGuard();
          if (why) {
            this.#emit({ ev: "error", msg: `navvied's guard could not be started for this program, so nothing was run: ${why}` });
            this.#emit({ ev: "done", stop: "error" });
            this.#busy = false;
            this.#settle();
            return;
          }
          this.#guardOk = true;
        }
        if (!this.#allows(origins)) { this.#emit({ ev: "done", stop: "cancelled" }); this.#busy = false; this.#settle(); return; }
        this.#sendPrompt(cmd, origins);
      });
      return;
    }
    this.#sendPrompt(cmd, origins);
  }

  #checked: Promise<void> = Promise.resolve();

  #trusted(): boolean { return this.#o.trusted?.() === true; }

  #sendPrompt(cmd: PromptCommand, origins: readonly string[]): void {
    if (!this.#child && !this.#start()) { this.#busy = false; this.#settle(); return; }
    const uuid = crypto.randomUUID();
    this.#tr.expect(uuid, cmd.qid);
    if (cmd.qid) { this.#prompts.set(uuid, { qid: cmd.qid, text: cmd.text, images: cmd.images?.length ?? 0, ...(cmd.from ? { from: cmd.from } : {}) }); this.#emit({ ev: "queued", qid: cmd.qid, text: cmd.text, ...(cmd.images?.length ? { images: cmd.images.length } : {}), ...(cmd.from ? { from: cmd.from } : {}) }); }
    this.#pending.add(uuid);
    this.#busy = true;
    const epoch = this.#epoch;
    this.#writes = this.#writes.then(async () => {
      await this.#ending;
      if (!this.#stillWanted(epoch, uuid)) return;
      this.#heard(cmd, origins);
      const context = await this.#context.changed(cmd.text);
      if (!this.#stillWanted(epoch, uuid)) return;
      const content = [...(context ? [{ type: "text", text: context }] : []), ...(cmd.text ? [{ type: "text", text: cmd.text }] : []), ...(cmd.images ?? []).map(imageBlock)];
      this.#programTurn = true;
      this.#write({ type: "user", uuid, message: { role: "user", content } });
    });
  }

  #stillWanted(epoch: number, uuid: string): boolean { return epoch === this.#epoch && !this.#tr.interrupting && this.#pending.has(uuid); }

  #heard(cmd: PromptCommand, origins: readonly string[]): void {
    if (this.#lending.tools) this.#lending.tools.programHeard(cmd.text, origins, cmd);
    else { this.#gate.outside.say(cmd.text); if (cmd.from) this.#gate.outside.note(cmd.text, cmd.from.name); }
  }

  #endUnwritten(): void {
    this.#endHostTurn();
    this.#epoch++;
    this.#dropPending();
    this.#emit({ ev: "done", stop: "cancelled" });
    this.#busy = false;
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

  #cancel(): void {
    this.#gate.approvals.denyAll();
    this.#lending.tools?.handle({ cmd: "cancel" });
    if (!this.#busy || !this.#child) return;
    if (this.#closingTurn) { this.#cancelledWhileClosing = true; return; }
    if (!this.#programTurn) { this.#endUnwritten(); return; }
    this.#tr.interrupting = true;
    this.#write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } });
    this.#killTimer = setTimeout(() => { try { this.#child?.kill("SIGKILL"); } catch {  } }, this.#o.cancelGraceMs ?? 5000);
  }

  #handed(): ChildEnv { return ChildEnv.scrubbed(this.#o.base ?? process.env, this.#o.signIn ? { keep: this.#o.signIn } : {}).with(this.#o.env); }

  #endLending(): void {
    this.#lending.close();
    this.#mcpConfig?.remove();
    this.#mcpConfig = undefined;
  }

  #start(): boolean {
    this.#endLending();
    const lent = this.#lending.open();
    this.#mcpConfig = lent && writeMcpConfig(lent);
    const persona = this.#lending.persona(this.#o.persona), trusted = this.#trusted();
    const argv = buildArgv({
      trusted,
      ...(this.#mcpConfig ? { mcpConfig: this.#mcpConfig.path } : {}),
      command: this.#o.command, ...(this.#o.args ? { args: this.#o.args } : {}), ...(this.#model ? { model: this.#model } : {}),
      mode: this.#mode, ...(this.#effort ? { effort: this.#effort } : {}), ...(this.#sessionId ? { resume: this.#sessionId } : {}),
      ...(persona ? { persona } : {}),
      ...(this.#o.guard ? { guard: this.#o.guard } : {}),
    });
    let child: Child;
    try {
      child = bunSpawn(launch(argv), { cwd: this.#o.cwd, env: this.#handed().with(this.#o.guard ? this.#ask.listen() : {}), stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    } catch (e) {
      this.#emit({ ev: "error", msg: `Could not start "${this.#o.command}": ${e instanceof Error ? e.message : String(e)}` });
      this.#emit({ ev: "done", stop: "error" });
      return false;
    }
    this.#child = child;
    this.#running = { mode: this.#mode, effort: this.#effort, model: this.#model, trusted };
    this.#stderr = "";
    this.#starting = true;
    this.#emit({ ev: "phase", name: "starting" });
    void this.#read(child);
    void this.#readStderr(child);
    void child.exited.then((code) => this.#exited(child, code));
    return true;
  }

  async #checkGuard(): Promise<string | undefined> {
    const shell = process.platform === "win32" ? (Bun.which("bash") ? ["bash", "-c"] : ["cmd", "/d", "/s", "/c"]) : ["sh", "-c"];
    let child: Bun.Subprocess<Uint8Array, "pipe", "pipe">;
    try {
      child = bunSpawn([...shell, this.#o.guard!], { cwd: this.#o.cwd, env: this.#handed().with(this.#ask.listen()), stdin: new TextEncoder().encode(JSON.stringify({ tool_name: GUARD_PROBE, tool_input: {}, cwd: this.#o.cwd })), stdout: "pipe", stderr: "pipe" });
    } catch (e) { return e instanceof Error ? e.message : String(e); }
    const timer = setTimeout(() => { try { child.kill(); } catch {  } }, 20_000);
    const [out, err, code] = await Promise.all([new Response(child.stdout as ReadableStream).text(), new Response(child.stderr as ReadableStream).text(), child.exited]);
    clearTimeout(timer);
    if (code === 0 && !out.trim()) return undefined;
    return (err.trim().split("\n").pop() || out.trim().split("\n").pop() || `it ended with code ${code}`).slice(0, 300);
  }

  async #decided(call: AskedCall, gone: AbortSignal): Promise<AskReply> {
    const reply = await this.#decide(call, gone);
    if (typeof call.tool_use_id === "string") { if (reply.decision === "deny") this.#steps.refused(call.tool_use_id); else this.#steps.allowed(call.tool_use_id); }
    return reply;
  }

  async #decide(call: AskedCall, gone: AbortSignal): Promise<AskReply> {
    const asked = typeof call.tool_name === "string" ? call.tool_name : "";
    if (asked === GUARD_PROBE) return { decision: "pass" };
    if (!this.#allows(this.#originsThisTurn)) return { decision: "deny", message: "The device that asked for this was removed." };
    if (this.#lending.isLent(asked)) return { decision: "allow" };
    const name = asked === "MultiEdit" || asked === "NotebookEdit" ? "Edit" : asked;
    const args = typeof call.tool_input === "object" && call.tool_input !== null && !Array.isArray(call.tool_input) ? call.tool_input as Record<string, unknown> : {};
    const cwd = typeof call.cwd === "string" && call.cwd ? call.cwd : this.#o.cwd;
    const mode = this.#mode;
    const settled: AskReply = mode === "plan" || mode === "bypass" ? { decision: "pass" } : { decision: "allow" };
    this.#gate.outside.record(name, args, cwd);
    const judged = judge({ mode, tool: { name, readOnly: READ_ONLY.has(asked) }, args, cwd, rules: this.#o.rules, allowed: this.#gate.allowed, knownUrl: () => true, outside: this.#gate.outside, secrets: secretsNow, own: this.#o.own?.(this.#sessionId ?? "") });
    if (judged.kind === "stop") return { decision: "deny", message: judged.message };
    if (judged.kind === "go") return settled;

    const { scope, risk } = judged;
    const { id, answer } = this.#gate.approvals.open();
    const editable = name === "Bash" && typeof args.command === "string" ? args.command : undefined;
    const change = approvalChange(name, args);
    const stopped = (): void => { this.#gate.approvals.answer(id, DENY); };
    gone.addEventListener("abort", stopped, { once: true });
    this.#emit({ ev: "approval", id, title: withOrigin(titleOf(name, args), judged.copied), options: judged.settings ? onceOptions(editable) : approvalOptions(scope.phrase, editable), ...(typeof call.tool_use_id === "string" ? { tool: call.tool_use_id } : {}), ...(change ? { change } : {}), ...(risk ? { risk: risk.reason } : {}), ...(judged.settings ? { settings: true as const } : {}) });
    const given = await answer;
    gone.removeEventListener("abort", stopped);
    this.#emit({ ev: "settled", id });
    if (given.optionId === ALLOW_ALWAYS) { for (const k of scope.keys ?? [scope.key]) this.#gate.allowed.allow(k, given.by); return settled; }
    if (given.optionId === EDIT && editable !== undefined && given.input?.trim()) {
      const edited = { ...args, command: given.input.trim() };
      const again = hardBlock(name, edited, cwd);
      if (again) return { decision: "deny", message: `Blocked: ${again}. navvied never does this.` };
      const rule = this.#o.rules?.check(name, edited);
      if (rule?.kind === "deny") return { decision: "deny", message: `Blocked by the permission rule ${rule.rule}.` };
      return { decision: "allow", input: edited };
    }
    if (given.optionId === ALLOW || given.optionId === EDIT) return settled;
    const said = given.input?.trim();
    return { decision: "deny", message: said ? `Not run. The person said: ${said}` : "The user denied this action." };
  }

  #stopChild(): void {
    const child = this.#child;
    this.#child = undefined;
    this.#running = undefined;
    this.#programTurn = false;
    this.#endLending();
    this.#originsOfProgram.clear();
    this.#endsAfterTurn = false;
    try { child?.kill("SIGTERM"); } catch (e) { process.emitWarning(`the program could not be stopped: ${e instanceof Error ? e.message : String(e)}`); }
  }

  async #read(child: Child): Promise<void> {
    const splitter = new LineSplitter();
    const decoder = new TextDecoder();
    const handle = (line: string): void => {
      let json: unknown;
      try { json = JSON.parse(line); } catch { return; }
      for (const e of this.#tr.feed(json)) this.#deliver(e);
    };
    try {
      for await (const chunk of child.stdout as unknown as AsyncIterable<Uint8Array>) {
        try { for (const line of splitter.push(decoder.decode(chunk, { stream: true }))) handle(line); } catch {  }
      }
      for (const line of splitter.flush()) handle(line);
    } catch {  }
  }

  async #readStderr(child: Child): Promise<void> {
    try { for await (const chunk of child.stderr as unknown as AsyncIterable<Uint8Array>) this.#stderr = (this.#stderr + new TextDecoder().decode(chunk)).slice(-2000); } catch {  }
  }

  #deliver(e: EngineEvent): void {
    if (this.#starting) { this.#starting = false; this.#emit({ ev: "phase", name: "" }); }
    if (e.ev === "tool" && this.#lending.shownByNavvied(e.name)) return;
    if (e.ev === "session") this.#sessionId = e.id;
    if (e.ev === "tool" && e.input !== undefined) this.#context.touch(e.name, e.input);
    this.#steps.seen(e);
    if (e.ev === "tool" && e.status !== "running" && typeof e.output === "string") {
      if (fromOutsideName(e.name)) this.#gate.outside.note(e.output);
      else if (e.name === "Read" || e.name === "Grep") this.#gate.outside.read(e.output);
    }
    if (e.ev === "done") {
      if (this.#killTimer) { clearTimeout(this.#killTimer); this.#killTimer = undefined; }
      if (this.#pending.size > 0 && e.stop === "end_turn") return;
      this.#dropPending();
      this.#programTurn = false;
      this.#gate.outside.reset();
      this.#closingTurn = true;
      this.#ending = this.#ending.then(() => this.#endTurn(e));
      return;
    }
    this.#emit(e);
  }

  async #endTurn(e: Extract<EngineEvent, { ev: "done" }>): Promise<void> {
    try { await this.#lending.tools?.programTurnEnded(e.stop === "end_turn"); } catch (error) { process.emitWarning(turnNotEnded(error)); }
    const cancelled = this.#cancelledWhileClosing;
    this.#closingTurn = false;
    this.#cancelledWhileClosing = false;
    this.#steps.clear();
    this.#emit(cancelled ? { ev: "done", stop: "cancelled" } : e);
    if (this.#pending.size) return;
    this.#busy = false;
    this.#settle();
  }

  #endHostTurn(): void {
    this.#steps.clear();
    this.#lending.tools?.programTurnEnded().catch((error: unknown) => { process.emitWarning(turnNotEnded(error)); });
  }

  #exited(child: Child, code: number): void {
    if (this.#child !== child) return;
    this.#child = undefined;
    this.#running = undefined;
    this.#programTurn = false;
    this.#endLending();
    if (this.#killTimer) { clearTimeout(this.#killTimer); this.#killTimer = undefined; }
    if (this.#closed) return;
    if (this.#busy && !this.#closingTurn) {
      const cancelled = this.#tr.interrupting;
      this.#tr.interrupting = false;
      if (!cancelled) {
        const detail = this.#stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
        this.#emit({ ev: "error", msg: `The agent process ended unexpectedly (exit ${code})${detail ? `: ${detail}` : ""}` });
      }
      this.#endHostTurn();
      this.#dropPending();
      this.#emit({ ev: "done", stop: cancelled ? "cancelled" : "error" });
      this.#busy = false;
      this.#settle();
    }
  }

  #write(message: unknown): void {
    try {
      const stdin = this.#child?.stdin as { write(data: string): unknown; flush?(): unknown } | undefined;
      stdin?.write(`${JSON.stringify(message)}\n`);
      stdin?.flush?.();
    } catch {  }
  }

  #settle(): void {
    this.#originsThisTurn.clear();
    if (this.#endsAfterTurn) this.#stopChild();
    for (const w of this.#waiters.splice(0)) w();
  }
  #emit(event: EngineEvent): void { this.#o.emit(this.#clock.stamp(event)); }
}
