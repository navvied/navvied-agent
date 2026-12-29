import { showWarningsOn } from "../screen-warnings.ts";
import { NotSaved, STATE_WORDS, homeFrom } from "@navvied/engine";
import type { ToHub } from "../providers/link.ts";
import { resolve } from "node:path";
import { PERM_MODES, encodeQr, qrText, agentTurn, type AgentAskInfo, type CheckpointInfo, type EngineEvent, type MemoryHeld, MEMORY_PAGE_MOST, type PermMode } from "@navvied/protocol";
import type { Options } from "../args.ts";
import { MODE_LABEL, renderBanner } from "../banner.ts";
import { customCommands, PluginState } from "../plugins.ts";
import { projectTrustFor } from "../project-trust.ts";
import { lookRefusal } from "../look.ts";
import { accountPath, configPath, personalFolder, pluginStatePath, computerKeyPath, hostedModelsPath, isConfigured, loadConfig, updateStampPath } from "../config.ts";
import { DEFAULT_SERVER, readAccount } from "../account.ts";
import { ensureHostedModels } from "../hosted-refresh.ts";
import { computerIdentity, savedComputerId } from "../computer-identity.ts";
import { login, signOutScreen } from "../login-ui.ts";
import { autoUpdate } from "./auto-update.ts";
import { makeSuggest } from "../complete.ts";
import { SLASH_COMMANDS } from "../slash.ts";
import { slashTarget } from "../slash-line.ts";
import { BackgroundNotices } from "../background-notices.ts";
import { askAgentRequest, askApproval, askPlan, newRequests } from "../approval-ui.ts";
import { answeredLines, askQuestions } from "../question-ui.ts";
import { effortLabel, effortRows, modelRows } from "../model-ui.ts";
import { openScreen } from "../open-screen.ts";
import { Presenter } from "../presenter.ts";
import { hubMenus } from "./hub-menus.ts";
import { listComputers } from "../account-client.ts";
import { agentLines, crewScreen, type CrewPort } from "../crew-screen.ts";
import { awayPorts } from "../crew-ports.ts";
import { Kit } from "../providers/kit.ts";
import { talkToComputer } from "../relay-client.ts";
import { relayUrlFor } from "../computer.ts";
import { askToPair } from "./web.ts";
import { showDevices } from "../devices-ui.ts";
import { launchOf } from "../conversation.ts";
import { EngineWindow } from "../engine-window.ts";
import { UNDO_REMEMBERED, memoryListed, rememberedText, undoRemembered } from "../memory-screen.ts";
import { EXPORT_ROW, accountMemoryRows, writeExport } from "../memory-ui.ts";
import { VERSION } from "../help.ts";
import { COPY_WORDS } from "../copy-words.ts";
import type { Dock, IO } from "../io.ts";
import { expandMentions, extractAttachments, previewChips } from "../mentions.ts";
import { Renderer, ago, paint } from "../render.ts";
import { currentTheme, resolveTheme, setTheme } from "../theme.ts";
import { EXIT } from "./run.ts";
import { columnsOf } from "../tui/columns.ts";

const NAMES_ITS_OWN_FILE = /^(Read|Wrote|Changed|Could not (read|write|change))\b/;

function stepsText(log: readonly { title: string; mark: string; ms?: number; input: string; output: string; notes?: string[] }[], color: boolean, room: number): string {
  return log.map((st, i) => {
    const lines = st.output.trimEnd().split("\n");
    const shown = lines.slice(0, room).map((l) => `      ${paint(color, "dim", !Number.isFinite(room) ? l : l.length > 160 ? `${l.slice(0, 159)}…` : l)}`).join("\n");
    const more = lines.length > room ? `\n      ${paint(color, "faint", `… ${lines.length - room} more lines (Ctrl+O or /output shows everything)`)}` : "";
    const ran = st.input && !NAMES_ITS_OWN_FILE.test(st.title) ? `\n   ${paint(color, "dim", "ran:")} ${st.input.replace(/\s+/g, " ").slice(0, 200)}` : "";
    const notes = (st.notes ?? []).map((n) => `\n      ${paint(color, "faint", n)}`).join("");
    return `${paint(color, "bold", `${i + 1}. ${st.mark} ${st.title}`)}${st.ms !== undefined ? paint(color, "dim", `  ${st.ms < 100 ? "<0.1" : (st.ms / 1000).toFixed(1)} s`) : ""}${ran}${st.output.trim() ? `\n${shown}${more}` : ""}${notes}`;
  }).join("\n\n");
}


export const CHAT_HELP = `Commands
${SLASH_COMMANDS.map((c) => `  ${`/${c.name}${c.args ? ` ${c.args}` : ""}`.padEnd(24)}${c.desc}`).join("\n")}

Keys
  Shift+Tab    Switch mode
  Ctrl+O       Read every step of this turn in full (scroll with the arrows; Esc closes)
  Esc          Stop what it is doing (Ctrl+C does too; press it twice to quit)
  PageUp       Scroll back (PageDown comes forward; the mouse wheel works too)
  @ then Tab   Pick a file; its contents are sent along with your message
  y or n       Answer an approval question
  Select text  Hold Fn (Terminal), Option (iTerm2) or Shift (others) while dragging`;

export async function chatCommand(initial: string | undefined, options: Options, io: IO): Promise<number> {
  let mode: PermMode = options.mode ?? "auto";
  let current: { entry: string; modelName: string; where: string; notes: string[]; cwd: string } | undefined;
  let conversation: string | undefined;
  let failure = "";
  let away: { id: string; name: string } | undefined;
  const cwd = options.cwd ?? process.cwd();
  const shown = new Map<string, string>();
  const renderer = new Renderer(io, { thinking: options.thinking, status: () => ({ model: current?.modelName ?? "", mode }) });
  const presenter = io.interactive && io.live ? new Presenter(io, renderer, { cwd: () => current?.cwd ?? cwd, thinking: options.thinking, steps: (() => { const f = loadConfig(configPath(io.env, options.config), io.env); return f.ok ? (f.value?.steps ?? "list") : "list"; })(), display: (qid) => shown.get(qid), takesBack: () => capsNow?.unsend === true, reorders: () => capsNow?.queueOrder === true }) : undefined;
  const view = presenter ?? renderer;
  let before: PermMode = mode === "plan" ? "auto" : mode;
  let busy = false;
  let approval: string | undefined;
  const asksShown = new Set<string>();
  let proposed = false;
  const takingBack = new Set<string>();
  let capsNow: Extract<EngineEvent, { ev: "caps" }> | undefined;
  let capsFor: string | undefined;
  let switching = false;
  let switchingHandover = false;
  let summarised = false;
  let effortFlag = options.effort;
  let listed: CheckpointInfo[] = [];
  let restoring: string | undefined;
  let checkpointsAsked = false;
  let listAsked = false;
  let searchAsked: string | undefined;
  const say = (text: string): void => { io.stderr.write(`${text}\n`); };
  let dock: Dock | undefined;
  let updated = false;
  let modes: readonly PermMode[] = PERM_MODES;
  let context: { ctx: number; win: number } | undefined;
  let stopChecking = (): void => {};
  const promptMark = `${paint(io.color, "cyan", "❯")} `;
  const marker = (): void => { if (io.interactive) { dock?.refresh(); io.prompt(promptMark, 'Ask anything, for example: "explain this project"'); } };
  const working = (): void => { if (io.interactive) io.prompt(promptMark, "Working. Type to add instructions, or press Esc to stop."); };

  let menus: ReturnType<typeof hubMenus> | undefined;
  let modelReady: (() => void) | undefined;
  let atRest = (): void => {};
  const heldBack: string[] = [];
  const sayBetweenReplies = (text: string): void => { if (busy) heldBack.push(text); else say(text); };
  const notices = new BackgroundNotices();
  const emit = (e: EngineEvent): void => {
    notices.learn(e);
    const bg = (e as { bg?: string }).bg;
    if (bg !== undefined) {
      const notice = notices.noticeOf(e, bg);
      if (notice) say(`${notice.tone === "done" ? paint(io.color, "cyan", "✓") : paint(io.color, "yellow", "!")} ${notice.text}`);
      return;
    }
    if (e.ev === "session" || e.ev === "loaded") { busy = false; approval = undefined; conversation = e.id; }
    if (e.ev === "viewing") {
      failure = e.error ?? "";
      current = e.model ? { entry: e.model.entry, modelName: e.model.name, where: e.model.where, notes: e.rules, cwd: e.folder } : undefined;
      if (current) modelReady?.();
      dock?.refresh();
      return;
    }
    if (e.ev === "place.asking") { void answerServer(e); return; }
    if (e.ev === "place.asked") return;
    if (e.ev === "place.state") {
      const name = placeNames.get(e.place) ?? "the server";
      if (e.state === "ready") { away = { id: e.place, name }; say(`${paint(io.color, "cyan", "✓")} Working on ${paint(io.color, "bold", name)}. /ssh goes back to this computer.`); }
      else if (e.state === "installing") say(paint(io.color, "dim", "Installing navvied on the server."));
      else if (e.state === "connecting") say(paint(io.color, "dim", `Connecting to ${name}.`));
      else if (e.state === "lost") warn(`The connection to ${name} was lost. Connecting again.`);
      else { away = undefined; warn(e.said ?? `${name} could not be reached.`); }
      dock?.refresh();
      marker();
      return;
    }
    if (e.ev === "places") { for (const p of e.items) placeNames.set(p.id, p.name); return; }
    if (e.ev === "device.asking") { void answerDevice(e); return; }
    if (e.ev === "device.asked") { deviceAsked.get(e.id)?.abort(); return; }
    if (e.ev === "device.added") { warn(`${e.title}. ${e.said}`); return; }
    if (e.ev === "computer.notice") { warn(e.said); return; }
    if (e.ev === "look") { setTheme(resolveTheme({ theme: e.theme, accent: e.accent }, io.env)); dock?.refresh(); return; }
    if (e.ev === "copy") say(paint(io.color, "dim", e.state === "made" ? COPY_WORDS.made : e.state === "merged" ? `Merged into the folder: ${e.files?.join(", ") || "nothing had changed"}.` : e.state === "dropped" ? "The copy was discarded." : `Nothing was merged: ${e.files?.length ? `${e.files.join(", ")} changed in both places` : e.said ?? "the folder has changes that are in the way"}.`));
    if (e.ev === "queued" && e.place !== undefined) say(paint(io.color, "dim", e.place > 1 ? `Waiting for its turn: ${e.place - 1} ahead.` : "Waiting for its turn. It starts when another conversation is done."));
    if (e.ev === "taken") busy = true;
    if (e.ev === "dropped") { const back = e.qids.flatMap((qid) => (takingBack.delete(qid) || e.unread ? shown.get(qid) ?? [] : [])); if (back.length) io.giveBack?.(back.join("\n")); }
    if (menus?.onEvent(e)) return;
    view.handle(e);
    if (e.ev === "tool" && e.name === "Computer") dock?.refresh();
    if (e.ev === "caps") {
      const before = capsNow;
      capsNow = e;
      modes = e.modes;
      if (!before && e.agents && presenter && io.choose) command({ cmd: "agents.list" });
      const was = before?.models?.find((m) => m.current), now = e.models?.find((m) => m.current);
      const sameConversation = capsFor === conversation;
      capsFor = conversation;
      if (current && now && (away || now.id !== was?.id)) current = { ...current, entry: now.id, modelName: now.name };
      if (now && was && now.id !== was.id && (switching || sameConversation)) {
        const asked = switching;
        switching = false;
        if (switchingHandover) switchingHandover = false;
        else sayBetweenReplies(`${paint(io.color, "cyan", "✓")} Now using ${paint(io.color, "bold", now.name)}. Your next message goes to it.`);
        if (asked && summarised) say(paint(io.color, "dim", "The conversation was longer than its memory, so the earliest messages were summarised.\nNothing was deleted: /checkpoints still has every change."));
      }
      if (before && e.effort !== before.effort) say(`${paint(io.color, "cyan", "✓")} Effort is now ${e.effort ? effortLabel(e.effort) : "Auto"}. Your next message uses it.`);
      dock?.refresh();
    }
    if (e.ev === "phase" && e.name === "compacting") summarised = true;
    if (e.ev === "usage") { context = { ctx: e.ctx, win: e.win }; dock?.refresh(); }
    if (e.ev === "approval") { approval = e.id; if (presenter && io.choose) void answerApproval(e); }
    if (e.ev === "question" && presenter && io.choose) void answerQuestion(e);
    if (e.ev === "agent.asks" && presenter && io.choose) for (const ask of newRequests(asksShown, e.items)) void answerAgentAsk(ask);
    if (e.ev === "plan_proposal") proposed = true;
    if (e.ev === "schedule.ran") say(`${e.code === 0 ? paint(io.color, "cyan", "✓") : paint(io.color, "yellow", "!")} ${STATE_WORDS.scheduledEnd(e.id, e.code, e.said)}${e.file ? `\n  ${paint(io.color, "dim", `kept in ${e.file}`)}` : ""}`);
    if (e.ev === "checkpoints") { listed = e.items; if (checkpointsAsked) { checkpointsAsked = false; void chooseCheckpoint(e.items); } }
    if (e.ev === "found" && searchAsked === e.query) { searchAsked = undefined; void chooseHit(e.query, e.items); }
    if (e.ev === "sessions" && listAsked) { listAsked = false; void menus?.conversations(e.items); }
    if (e.ev === "loaded") { const steps = (e.from ?? 0) + (e.items?.filter((i) => i.k !== "summary").length ?? 0), shown = e.items?.filter((i) => i.k !== "summary") ?? []; say(`${paint(io.color, "cyan", "✓")} Opened ${e.items ? `a conversation of ${steps} step${steps === 1 ? "" : "s"}` : "a conversation"}. Your next message continues it.${shown.length && !presenter ? `\n${shown.slice(-4).map((i) => { const turn = i.k === "user" ? agentTurn(i.text, i.from) : { text: i.text }; return paint(io.color, "dim", `  ${i.k === "user" ? turn.name ?? "you" : i.k === "assistant" ? "navvied" : "tool"}: ${turn.text.replace(/\s+/g, " ").slice(0, 100)}`); }).join("\n")}` : ""}`); }
    if (e.ev === "restore" && e.preview && e.changes.length) {
      restoring = e.id;
      if (presenter && io.choose) void confirmRestore(e);
      else say(`restore ${e.changes.length} file${e.changes.length === 1 ? "" : "s"}? [y/n]`);
    }
    if (e.ev === "restore" && !e.preview) {
      say(e.changes.length
        ? `${paint(io.color, "cyan", "✓")} Restored ${e.changes.length} file${e.changes.length === 1 ? "" : "s"}.${e.undoId ? " The checkpoint from just before is kept too, so /checkpoints can get back to this." : ""}`
        : paint(io.color, "dim", "Nothing changed."));
      marker();
    }
    if (e.ev === "done") { busy = false; heldBack.splice(0).forEach(say); atRest(); approval = undefined; switching = false; if (proposed && mode === "plan" && presenter && io.choose) void answerPlan(); else marker(); }
  };

  if (io.interactive) await ensureHostedModels(io, options);
  const warn = (said: string): void => say(`${paint(io.color, "yellow", "!")} ${said}`);
  const stopShowingWarnings = io.interactive ? showWarningsOn(warn) : undefined;
  const deviceAsked = new Map<string, AbortController>();
  const placeNames = new Map<string, string>();
  const answerServer = async (e: Extract<EngineEvent, { ev: "place.asking" }>): Promise<void> => {
    const print = /(SHA256:[A-Za-z0-9+/=]+|MD5(?::[0-9a-f]{2})+)/.exec(e.prompt)?.[1];
    if (e.secret) {
      const typed = await io.secret?.(e.prompt, { heading: [paint(io.color, "cyan", paint(io.color, "bold", placeNames.get(e.place) ?? "The server"))] });
      command({ cmd: "place.answer", id: e.id, ...(typeof typed === "string" ? { text: typed } : { no: true }) });
      return;
    }
    const heading = [paint(io.color, "cyan", paint(io.color, "bold", placeNames.get(e.place) ?? "The server")), print ? "This server is new to this computer. Check its fingerprint before you trust it." : e.prompt];
    const picked = await io.choose?.("Trust this server?", [{ label: "Trust it" }, { label: "No" }], 1, { heading, ...(print ? { body: [print] } : {}) });
    command({ cmd: "place.answer", id: e.id, text: picked === 0 ? "yes" : "no" });
  };
  const chooseServer = async (): Promise<void> => {
    const got = await link.call("places", { cmd: "places" });
    if (typeof got === "string") { warn(got); marker(); return; }
    for (const p of got.items) placeNames.set(p.id, p.name);
    const saved = got.items, picks = got.configured.filter((host) => !saved.some((p) => p.host === host));
    const rows = [{ label: "This computer", ...(away ? {} : { hint: "In use now." }) }, ...saved.map((p) => ({ label: p.name, hint: away?.id === p.id ? "In use now." : p.host })), ...picks.map((host) => ({ label: host, hint: "From your SSH configuration" })), { label: "Add a server" }];
    if (!io.choose) { say(rows.map((r) => r.label).join("\n")); marker(); return; }
    const picked = await io.choose("Where should it run?", rows, 0, { heading: [paint(io.color, "cyan", paint(io.color, "bold", "Where should it run?"))] });
    if (typeof picked !== "number") { marker(); return; }
    if (picked === 0) { if (away) { command({ cmd: "place" }); say(`${paint(io.color, "cyan", "✓")} Back on this computer.`); away = undefined; } marker(); return; }
    const place = saved[picked - 1];
    const host = place ? undefined : picked - 1 - saved.length < picks.length ? picks[picked - 1 - saved.length] : await io.text?.("Server", "", { heading: [paint(io.color, "cyan", paint(io.color, "bold", "Add a server")), "user@hostname, or a name from your SSH configuration"] });
    if (place) { command({ cmd: "place", id: place.id }); return; }
    if (typeof host !== "string" || !host.trim()) { marker(); return; }
    const added = await link.call("places", { cmd: "place.add", host: host.trim() });
    if (typeof added === "string") { warn(added); marker(); return; }
    for (const p of added.items) placeNames.set(p.id, p.name);
    if (added.added) command({ cmd: "place", id: added.added });
  };
  const answerDevice = async (e: Extract<EngineEvent, { ev: "device.asking" }>): Promise<void> => {
    const withdrawn = new AbortController();
    deviceAsked.set(e.id, withdrawn);
    const choice = await askToPair(io, { origin: e.origin, code: e.code }, withdrawn.signal);
    deviceAsked.delete(e.id);
    if (!withdrawn.signal.aborted) command({ cmd: "device.answer", id: e.id, choice });
  };
  const launch = (model?: string): object => ({ ...launchOf({ ...options, session: undefined, cwd }, io), ...(model ? { model } : {}) });
  const engine = new EngineWindow(io, {
    event: (e) => emit(e),
    questions: Boolean(presenter && io.choose),
    conversation: () => conversation,
    launch: (earlier) => { busy = false; return { ...launch(), ...((earlier ?? options.session) ? { session: earlier ?? options.session } : {}) }; },
    lost: (error) => { warn(error.message); requestQuit(); },
  });
  const toHub: ToHub = (cmd, reply) => { engine.send(options.kind && !("kind" in cmd) ? { ...cmd, kind: options.kind } : cmd, reply); };
  const replied = (e: EngineEvent): void => { if (e.ev === "error") view.handle(e); else emit(e); };
  const command = (cmd: object): void => { toHub(cmd, replied); };
  menus = hubMenus({
    io, toHub, replied, say, marker, busy: () => busy, refresh: () => dock?.refresh(), switching: (handover) => { switching = true; switchingHandover = handover; summarised = false; },
    computers: async () => { const account = readAccount(accountPath(io.env, options.config)); return account ? (await listComputers(io.fetch, account)).filter((c) => c.id !== savedComputerId(computerKeyPath(io.env))).map((c) => ({ id: c.id, name: c.name })) : []; },
  });
  const { link } = menus;
  try { await engine.join(); } catch (error) { warn(error instanceof Error ? error.message : String(error)); stopShowingWarnings?.(); return EXIT.failed; }
  if (!current && isConfigured(options, io)) { warn(failure); engine.leave(); stopShowingWarnings?.(); return EXIT.usage; }
  const welcome = (): void => {
    io.stderr.write(`${renderBanner({
      version: VERSION, cwd: current?.cwd ?? cwd, mode, home: io.env.HOME ?? io.env.USERPROFILE, ...(options.kind === "chat" ? { chat: true } : {}),
      ...(current ? { model: { name: current.modelName, where: current.where }, ...(current.notes.length ? { rules: current.notes } : {}) } : { pickerNext: Boolean(io.choose) }),
    }, io.color, process.stderr.columns)}\n`);
  };
  const footer = (): string => {
    const cols = columnsOf(process.stdout);
    const plain = (t: string): number => [...t].length;
    const using = presenter?.usingApp;
    const paused = menus?.screenControl() === "person";
    const left = paused
      ? [`${paint(io.color, "yellow", "●")} ${paint(io.color, "bold", "Paused")}`, paint(io.color, "dim", "You are using the screen. navvied waits until you stop."), paint(io.color, "dim", "/screen gives it back")]
      : using !== undefined
      ? [`${paint(io.color, "cyan", "●")} ${paint(io.color, "bold", using ? `Using ${using}` : "Using the computer")}`, paint(io.color, "dim", "Esc stops it")]
      : current
      ? [`${paint(io.color, "cyan", paint(io.color, "bold", current.modelName))}`, ...(options.kind === "chat" ? [] : [`${paint(io.color, "dim", MODE_LABEL[mode])}`]), ...(capsNow?.effort ? [paint(io.color, "dim", `Effort ${effortLabel(capsNow.effort)}`)] : []), ...(context && context.win > 0 ? [paint(io.color, "dim", `Context ${Math.min(100, Math.round((context.ctx / context.win) * 100))}%`)] : [])]
      : [paint(io.color, "dim", "No model connected")];
    const keys: [string, string][] = updated ? [] : current
      ? [["/", "commands"], ["@", "files"], ...(modes.length > 1 ? [["Shift+Tab", "mode"] as [string, string]] : [])]
      : [["/providers", "add a model"], ["/", "commands"]];
    const right = updated ? paint(io.color, "green", "✓ Update installed") + paint(io.color, "dim", "   restart to apply") : keys.map(([k, l]) => `${paint(io.color, "cyan", paint(io.color, "bold", k))} ${paint(io.color, "dim", l)}`).join("   ");
    const leftText = left.join("   ");
    const room = cols - 2 - plain(leftText.replace(/\u001b\[[0-9;]*m/g, "")) - plain(right.replace(/\u001b\[[0-9;]*m/g, ""));
    return ` ${leftText}${room >= 2 ? `${" ".repeat(room)}${right}` : ""}`;
  };
  if (io.interactive) {
    dock = io.dock?.(footer);
    welcome();
    const file = loadConfig(configPath(io.env, options.config), io.env);
    const check = (): void => {
      void autoUpdate({ env: io.env, fetch: io.fetch, exe: process.execPath, stamp: updateStampPath(io.env), enabled: file.ok ? file.value?.autoUpdate : undefined }).then((r) => {
        if (r !== "updated") return;
        updated = true;
        clearInterval(timer);
        dock?.refresh();
        if (!dock) say("navvied was updated. Restart to apply.");
      });
    };
    const timer = setInterval(check, 10 * 60 * 1000);
    timer.unref?.();
    stopChecking = () => clearInterval(timer);
    check();
  }

  const answerApproval = async (e: Extract<EngineEvent, { ev: "approval" }>): Promise<void> => {
    const answer = await askApproval(io, e, presenter?.pendingTool, current?.cwd ?? cwd, columnsOf(process.stdout));
    approval = undefined;
    if (answer.pattern) say(`${paint(io.color, "cyan", "✓")} Will always allow "${answer.pattern}" from now on.`);
    command({ cmd: "approve", id: e.id, optionId: answer.optionId, ...(answer.pattern ? { pattern: answer.pattern } : {}), ...(answer.input !== undefined ? { input: answer.input } : {}) });
  };

  const answerAgentAsk = async (ask: AgentAskInfo): Promise<void> => {
    const accept = await askAgentRequest(io, ask);
    if (accept !== undefined) command({ cmd: "agent.answer", id: ask.id, accept });
  };

  const answerQuestion = async (e: Extract<EngineEvent, { ev: "question" }>): Promise<void> => {
    const answers = await askQuestions(io, e);
    for (const line of answeredLines(io.color, e, answers)) say(line);
    command({ cmd: "answer", id: e.id, answers });
  };

  const answerPlan = async (): Promise<void> => {
    const choice = await askPlan(io);
    if (choice === "build") { setMode(before); send("The plan is approved. Implement it now."); return; }
    if (choice === "change") say("Tell it what to change, then press Enter.");
    marker();
  };

  const attach = (text: string, cwd: string): { text: string; images?: { mime: string; data: string }[]; files?: { name: string; mime: string; data: string }[] } => {
    const a = extractAttachments(text, cwd);
    for (const n of a.notes) say(n);
    return { text: expandMentions(a.text, cwd), ...(a.images.length ? { images: a.images } : {}), ...(a.files.length ? { files: a.files } : {}) };
  };

  const send = (text: string): void => {
    if (!current) return;
    busy = true;
    working();
    proposed = false;
    const qid = crypto.randomUUID();
    shown.set(qid, text);
    command({ cmd: "prompt", ...attach(text, current.cwd), qid, mode, ...(effortFlag ? { effort: effortFlag } : {}) });
  };

  let trustAsked: string | undefined;
  const trustFirst = async (): Promise<void> => { if (io.choose && options.kind !== "chat") trustAsked = await menus!.trustProject(trustAsked); };
  const setMode = (m: PermMode): void => { mode = m; if (m !== "plan") before = m; };
  let quit = false;
  const QUIT = Symbol("quit");
  let wake!: (v: typeof QUIT) => void;
  const quitSignal = new Promise<typeof QUIT>((resolve) => { wake = resolve; });
  const requestQuit = (): void => { quit = true; wake(QUIT); };
  const slash = async (line: string): Promise<void> => {
    const target = slashTarget(line, () => customCommands(new PluginState(pluginStatePath(io.env)), projectTrustFor(io.env), personalFolder(io.env, options.config), current?.cwd ?? cwd));
    if (target.to === "engine") { command(target.command); busy = true; working(); return; }
    if (target.to === "prompt" && current) { send(target.text); return; }
    if (target.to !== "screen") { say(target.to === "prompt" ? "add a model first: /providers" : `unknown command /${target.name} — try /help`); if (!busy) marker(); return; }
    const { name, arg } = target;
    switch (name) {
      case "help": say(CHAT_HELP); break;
      case "exit": case "quit": requestQuit(); break;
      case "mode":
        if (PERM_MODES.includes(arg as PermMode)) { setMode(arg as PermMode); say(`Mode: ${MODE_LABEL[mode]}`); }
        else say(`Mode now: ${MODE_LABEL[mode]}. Press Shift+Tab to switch, or type one of: ${PERM_MODES.join(", ")}.`);
        break;
      case "go":
        if (!proposed) { say("there is no plan to approve"); break; }
        setMode(before); send("The plan is approved. Implement it now."); return;
      case "checkpoints":
        if (io.choose) checkpointsAsked = true;
        command({ cmd: "checkpoints" });
        break;
      case "restore": {
        const target = listed[Number(arg) - 1];
        if (!listed.length) say("Run /checkpoints first to see the list, then /restore <number>.");
        else if (!target) say(`There is no checkpoint ${arg || "(none given)"}. Pick a number from /checkpoints.`);
        else { const shown = await link.call("restore", { cmd: "restore", id: target.id, preview: true }); if (typeof shown === "string") warn(shown); }
        break;
      }
      case "clear": if (!current) say("nothing to clear yet"); else { say(busy ? "new conversation (the one being answered goes on in the background)" : "new conversation"); command({ cmd: "new" }); } break;
      case "session": say(conversation ?? ""); break;
      case "steps": {
        const log = presenter?.steps ?? [];
        if (!log.length) { say("No steps yet in this turn."); break; }
        say(stepsText(log, io.color, 40));
        break;
      }
      case "output": {
        const last = presenter?.lastOutput;
        if (!last) say("No step has printed anything yet.");
        else say(`${paint(io.color, "bold", last.title)}\n${last.text.trimEnd()}`);
        break;
      }
      case "ssh": void chooseServer().catch(sayNotSaved); return;
      case "merge": command({ cmd: "copy.merge" }); return;
      case "discard": command({ cmd: "copy.drop" }); return;
      case "schedule": menus?.schedule(); return;
      case "folder": void menus?.folder(); return;
      case "plugins": menus?.plugins(); return;
      case "providers": void connect().catch(sayNotSaved); return;
      case "tools": menus?.tools(); return;
      case "screen": menus?.screen(() => command({ cmd: "cancel" })); return;
      case "open": void openScreen(io, presenter?.files.list() ?? [], say).then(marker); return;
      case "artifacts": menus?.artifacts(); return;
      case "import": void menus?.import(); return;
      case "export": void menus?.export(conversation ?? null, arg, current?.cwd ?? cwd); return;
      case "move": case "copy": menus?.transfer(name as "move" | "copy", arg, conversation ?? null); return;
      case "search":
        if (!arg.trim()) say("usage: /search <words>   finds earlier conversations by what was said in them");
        else if (!current) say("add a model first: /providers");
        else { searchAsked = arg.trim(); command({ cmd: "search", query: arg.trim() }); return; }
        break;
      case "resume": if (!current) say("add a model first: /providers"); else { listAsked = true; command({ cmd: "sessions" }); } return;
      case "theme": case "accent": look(name, arg); break;
      case "web": void openPage(); return;
      case "effort": void chooseEffort(); return;
      case "remote": void pairDevice().catch(sayNotSaved); return;
      case "memory":
        if (arg.trim() === UNDO_REMEMBERED) { void undoRemembered(link, renderer.remembered).then((said) => { if (said) say(said); marker(); }); return; }
        void manageMemory().catch(sayNotSaved); return;
      case "agents": void manageAgents().catch(sayNotSaved); return;
      case "devices": void manageDevices().catch(sayNotSaved); return;
      case "login": case "logout": void accountScreen(name === "logout").catch(sayNotSaved); return;
    }
    if (!busy && !quit) marker();
  };

  const sayNotSaved = (error: unknown): void => {
    if (!(error instanceof NotSaved)) throw error;
    say(`${paint(io.color, "yellow", "!")} ${error.message} (${error.path})`);
    marker();
  };

  const chooseHit = async (query: string, hits: readonly { id: string; title: string; snippet: string; updated: number }[]): Promise<void> => {
    if (!hits.length) { say(`Nothing found for "${query}".`); marker(); return; }
    if (!io.choose) { say(hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.snippet}`).join("\n")); marker(); return; }
    const head = [paint(io.color, "cyan", paint(io.color, "bold", `Found for "${query}"`)), paint(io.color, "dim", "Pick with ↑ ↓ and Enter. The words are in [brackets].")];
    const answer = await io.choose("Which conversation?", hits.map((h) => ({ label: h.title, hint: h.snippet })), 0, { heading: head });
    const picked = typeof answer === "number" ? hits[answer] : undefined;
    if (!picked || !current) { marker(); return; }
    command({ cmd: "load", id: picked.id });
  };

  const chooseCheckpoint = async (items: readonly CheckpointInfo[]): Promise<void> => {
    if (!io.choose) { marker(); return; }
    if (!items.length) { say("No checkpoints yet. One is made automatically before each of your messages."); marker(); return; }
    const rows = items.map((cp) => ({ label: cp.label || cp.id, hint: `${ago(cp.at)}, ${cp.repos.join(", ")}` }));
    const head = [paint(io.color, "cyan", paint(io.color, "bold", "Checkpoints")), paint(io.color, "dim", "Pick one to see what restoring it would change.")];
    const answer = await io.choose("Which checkpoint?", rows, 0, { heading: head });
    const picked = typeof answer === "number" ? items[answer] : undefined;
    if (!picked) { marker(); return; }
    command({ cmd: "restore", id: picked.id, preview: true });
  };

  const confirmRestore = async (e: Extract<EngineEvent, { ev: "restore" }>): Promise<void> => {
    const verb = { revert: "Revert", recreate: "Bring back", remove: "Delete" } as const;
    const body = e.changes.slice(0, 12).map((c) => `${verb[c.change]}  ${c.path}`);
    if (e.changes.length > 12) body.push(`… and ${e.changes.length - 12} more`);
    const head = [paint(io.color, "cyan", paint(io.color, "bold", "Restore this checkpoint?")), paint(io.color, "dim", "This changes files in your project; it never touches the conversation.")];
    const answer = await io.choose?.(`Restore ${e.changes.length} file${e.changes.length === 1 ? "" : "s"}?`, [{ label: "Yes, restore" }, { label: "No, keep it as it is" }], 1, { heading: head, body });
    restoring = undefined;
    if (answer === 0) command({ cmd: "restore", id: e.id });
    else marker();
  };

  const chooseModel = async (): Promise<void> => {
    if (!current || !io.choose) return connect();
    const file = loadConfig(configPath(io.env, options.config), io.env);
    const rows = modelRows(capsNow, current.entry, file.ok ? file.value : null);
    const answer = await io.choose("Which model do you want to use?", rows, Math.max(0, rows.findIndex((r) => r.action.kind === "current")), { numbered: false, ...(busy ? { notice: ["A task is running. A reply that is being written finishes first."] } : {}) });
    const action = typeof answer === "number" ? rows[answer]?.action : undefined;
    if (!action || action.kind === "current" || action.kind === "unavailable") { marker(); return; }
    if (action.kind === "connect") return connect();
    if (action.kind === "switch") {
      switching = true;
      switchingHandover = action.handover;
      summarised = false;
      command({ cmd: "model", id: action.id });
      return;
    }
    if (busy) command({ cmd: "cancel" });
    options.model = action.name;
    effortFlag = undefined;
    await engine.look(launch());
    if (!current) warn(failure);
    else {
      dock?.clear();
      welcome();
      say(`${paint(io.color, "cyan", "✓")} Now using ${paint(io.color, "bold", current.modelName)}. This is a new conversation, because it runs in a different program.`);
    }
    marker();
  };

  const chooseEffort = async (): Promise<void> => {
    if (!capsNow?.efforts?.length) { say("This model has no effort setting. Effort is offered only for models that support it."); marker(); return; }
    const rows = effortRows(capsNow.efforts);
    if (!io.choose) { say(`Levels: ${rows.map((r) => r.level).join(", ")}. Type /effort <level> to choose one.`); marker(); return; }
    const head = [paint(io.color, "cyan", paint(io.color, "bold", "Effort")), paint(io.color, "dim", "Pick with ↑ ↓ and Enter. Applies from your next message.")];
    const answer = await io.choose("How hard should it think?", rows, Math.max(0, rows.findIndex((r) => r.level === (capsNow?.effort ?? "auto"))), { heading: head });
    const row = typeof answer === "number" ? rows[answer] : undefined;
    if (row) { effortFlag = undefined; command({ cmd: "effort", level: row.level }); }
    marker();
  };

  const accountScreen = async (logout: boolean): Promise<void> => {
    if (!io.choose || !io.text || !io.secret || !io.work) { say("Signing in needs a terminal. Run navvied in a terminal and type /login."); marker(); return; }
    const paths = {
      account: accountPath(io.env, options.config), models: hostedModelsPath(io.env),
      log: (line: string) => { io.stderr.write(`${line}\n`); },
    };
    const account = readAccount(paths.account);
    if (logout && !account) { say("You are not signed in."); marker(); return; }
    const c = io.color;
    const outcome = logout && account ? await signOutScreen(io, account, paths) : await login(io, paths, account, io.env.NAVVIED_SERVER ?? DEFAULT_SERVER);
    command({ cmd: "account.refresh" });
    if (outcome.kind === "choose-model") return chooseModel();
    if (outcome.kind === "signed-in") {
      const names = outcome.models;
      say(`${paint(c, "cyan", "✓")} Signed in as ${paint(c, "bold", outcome.email)}.${names.length ? ` ${names.join(", ")} ${names.length === 1 ? "is" : "are"} ready.` : ""} Type /model to choose one.`);
    } else if (outcome.kind === "signed-out") say(`${paint(c, "cyan", "✓")} Signed out. Your files and conversations on this computer are untouched.`);
    marker();
  };

  const qrUnder = (link: string): string => {
    try { return `\n\n${qrText(encodeQr(link, "L")).split("\n").map((l) => `  ${l}`).join("\n")}`; } catch { return ""; }
  };
  const pairDevice = async (): Promise<void> => {
    const made = await link.call("remote.link", { cmd: "remote.link" });
    if (typeof made === "string") warn(made);
    else {
      const c = io.color;
      say(`${paint(c, "cyan", "✓")} Open this address on the other device. It carries the key, so keep it private:\n\n  ${paint(c, "bold", made.link)}${qrUnder(made.link)}\n\n  ${paint(c, "dim", `It works for ${Math.round(made.expiresInSeconds / 60)} minutes. You will be asked here before it connects.`)}`);
    }
    marker();
  };

  const exportMemory = async (dir: string): Promise<void> => {
    const got = await link.call("memory.export", { cmd: "memory.export" });
    if (typeof got === "string") { warn(got); return; }
    if (!got.files.length) { say("Nothing is remembered yet."); return; }
    const folder = await io.text?.("Which folder?", "");
    if (typeof folder === "string" && folder.trim()) say(`Saved in ${paint(io.color, "dim", writeExport(folder, got.files, { home: homeFrom(io.env), cwd: dir }))}`);
  };

  const everyNote = async (): Promise<MemoryHeld | string> => {
    let held = await memoryListed(link, {}, undefined, MEMORY_PAGE_MOST);
    while (typeof held !== "string" && held.more) held = await memoryListed(link, {}, held, MEMORY_PAGE_MOST);
    return held;
  };

  const manageMemory = async (): Promise<void> => {
    const dir = current?.cwd ?? cwd;
    if (!io.choose) { const got = await everyNote(); if (typeof got === "string") warn(got); else say(rememberedText(got.items) || "Nothing is remembered yet."); marker(); return; }
    for (let at = 0; ; ) {
      const mine = await menus?.memoryRows() ?? [];
      const first = await memoryListed(link, {});
      const exportable = typeof first !== "string" && first.exportable;
      const shared = await link.call("memory.account", { cmd: "memory.account" });
      const sharing = typeof shared === "string" ? [] : accountMemoryRows(shared);
      const found = await link.call("memory.importable", { cmd: "memory.importable" });
      const others = typeof found === "string" ? [] : found.items.map((o) => ({ label: `Bring in from ${o.name}`, hint: `${o.count} ${o.count === 1 ? "thing" : "things"} it remembers`, id: o.id }));
      const exporting = exportable ? [EXPORT_ROW] : [];
      const picked = await io.choose("Memory", [...mine, ...exporting, ...sharing, ...others].map(({ label, hint }) => ({ label, ...(hint ? { hint } : {}) })), at);
      if (typeof picked !== "number") break;
      at = picked;
      if (picked < mine.length) { await mine[picked]!.run(); continue; }
      if (picked < mine.length + exporting.length) { await exportMemory(dir); break; }
      const share = sharing[picked - mine.length - exporting.length];
      if (share) { if (share.cmd) command(share.cmd); break; }
      const other = others[picked - mine.length - exporting.length - sharing.length];
      if (other) command({ cmd: "memory.import", from: other.id });
      break;
    }
    marker();
  };

  const thisComputer = (): string | undefined => savedComputerId(computerKeyPath(io.env));
  const localPort = (): CrewPort => ({
    ...(thisComputer() ? { id: thisComputer()! } : {}),
    ask: (ev, ...cmds) => { for (const cmd of cmds.slice(0, -1)) command(cmd); return link.call(ev, cmds.at(-1)!); },
    follow: (ev, cmd, on) => { const stop = link.watch((e) => { if (e.ev === ev) on(e as never); }); command(cmd); return stop; },
  });
  const crewPorts = async (): Promise<CrewPort[]> => {
    const account = readAccount(accountPath(io.env, options.config));
    if (!account) return [localPort()];
    const here = thisComputer();
    return [localPort(), ...await awayPorts({
      computers: async () => (await listComputers(io.fetch, account)).filter((c) => c.id !== here),
      talk: (computer, send, until, timeoutMs, signal) => talkToComputer({ url: io.env.NAVVIED_RELAY_URL ?? relayUrlFor(account.server), computer, identity: () => computerIdentity(computerKeyPath(io.env)), send, until, timeoutMs, ...(signal ? { signal } : {}) }),
      pause: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
    })];
  };

  const manageAgents = async (): Promise<void> => {
    if (!io.choose) { const got = await localPort().ask("agents", { cmd: "agents.list" }); if (typeof got === "string") warn(got); else say(agentLines(got.items)); marker(); return; }
    await crewScreen(new Kit(io, link, say, () => undefined), { ports: crewPorts, ...(menus ? { others: () => { menus!.agents(); } } : {}) });
    marker();
  };

  const manageDevices = async (): Promise<void> => {
    const listed = async (cmd: object): Promise<Extract<EngineEvent, { ev: "devices" }> | string> => link.call("devices", cmd);
    await showDevices(io, {
      list: async () => { const got = await listed({ cmd: "devices" }); return typeof got === "string" ? [] : got.items; },
      remove: async (id) => { const got = await listed({ cmd: "devices.remove", id }); return typeof got !== "string" && got.failed === undefined; },
    }, say);
    marker();
  };

  const openPage = async (): Promise<void> => {
    const made = await link.call("web.link", { cmd: "web.link", ...(options.site ? { site: options.site } : {}) });
    if (typeof made === "string") warn(made);
    else {
      io.system.open(made.link);
      say(`Opening ${paint(io.color, "bold", made.site)} in your browser.\nIt shows this same conversation, so you can keep going there.`);
    }
    marker();
  };

  const look = (name: string, arg: string): void => {
    const change = name === "theme" ? { theme: arg } : { accent: arg };
    const refusal = lookRefusal(change, currentTheme());
    if (refusal) { say(refusal); return; }
    void link.call("look", { cmd: "look.set", ...change }).then((now) => { say(typeof now === "string" ? `${paint(io.color, "yellow", "!")} ${now}` : `${paint(io.color, "cyan", "●")} ${name} is now ${arg}`); });
  };

  let interrupts = 0;
  const off = io.onInterrupt(() => {
    if (busy && interrupts === 0) { interrupts = 1; command({ cmd: "cancel" }); say("cancelling…"); setTimeout(() => { interrupts = 0; }, 2000).unref?.(); }
    else requestQuit();
  });

  const connect = async (pending?: string): Promise<void> => {
    if (pending !== undefined) say(`${paint(io.color, "yellow", "No model is connected yet.")} Add one first, then I'll send your message.\n`);
    const had = Boolean(current);
    const result = await menus!.providers();
    if (result === "switched" && !current) await new Promise<void>((done) => { modelReady = done; });
    if (!had && current && dock) { dock.clear(); welcome(); }
    if (current && pending !== undefined) { if (dock) io.stderr.write(`${promptMark}${pending}\n`); await trustFirst(); send(pending); return; }
    marker();
  };

  const offKeys = io.keys?.((key) => {
    if (key === "ctrl-o") {
      if (!io.view) { say("Ctrl+O needs the whole-screen view; /steps lists the steps."); return; }
      if (!presenter?.steps.length) { say("No steps yet in this turn."); return; }
      void io.view("Steps of this turn  (Ctrl+O or Esc closes)", () => stepsText(presenter?.steps ?? [], io.color, Infinity).split("\n"));
      return;
    }
    if (key === "up") {
      const qid = capsNow?.unsend ? presenter?.lastQueued : undefined;
      if (!qid) return false;
      takingBack.add(qid);
      command({ cmd: "unsend", qid });
      return true;
    }
    if (key === "tab") {
      const waiting = capsNow?.queueOrder ? presenter?.waiting ?? [] : [];
      if (waiting.length < 2) return false;
      command({ cmd: "queue.order", qids: [waiting.at(-1)!, ...waiting.slice(0, -1)] });
      return true;
    }
    if (key === "escape") {
      if (busy && interrupts === 0) { command({ cmd: "cancel" }); say("cancelling…"); }
      return;
    }
    const next = modes[(modes.indexOf(mode) + 1) % modes.length];
    if (!next || next === mode) return;
    setMode(next);
    if (dock) dock.refresh(); else say(`Mode: ${MODE_LABEL[next]}`);
    if (!busy) marker();
  });

  const answerOrSend = (line: string): void | Promise<void> => {
    if (!line.trim()) { if (!current && !busy) return connect(); marker(); return; }
    if (restoring && /^(y|yes|n|no)$/i.test(line)) {
      if (/^y/i.test(line)) command({ cmd: "restore", id: restoring }); else say("not restored");
      restoring = undefined;
      marker();
    } else if (approval && /^(y|yes|n|no)$/i.test(line)) {
      command({ cmd: "approve", id: approval, optionId: /^y/i.test(line) ? "allow" : "deny" });
      approval = undefined;
    } else if (/^\/model\s*$/.test(line)) return chooseModel();
    else if (/^\/(connect|setup)\s*$/.test(line)) return busy ? say("wait for the current turn to finish") : connect();
    else if (line.startsWith("/")) return slash(line);
    else if (!current) return connect(line);
    else if (busy) {
      const qid = crypto.randomUUID();
      shown.set(qid, line);
      presenter?.queue(qid, line);
      command({ cmd: "prompt", ...(current ? attach(line, current.cwd) : { text: line }), qid, mode });
    }
    else return trustFirst().then(() => send(line));
  };

  const echo = (line: string): string | undefined => (line.startsWith("/") || !current ? `${promptMark}${paint(io.color, "dim", line)}\n` : undefined);
  const input = io.lines({ suggest: makeSuggest(SLASH_COMMANDS, current?.cwd ?? cwd), chips: (text) => previewChips(text, current?.cwd ?? cwd), ...(presenter ? { echo } : {}) })[Symbol.asyncIterator]();
  if (initial) { if (current) { await trustFirst(); send(initial); } else await connect(initial); }
  else if ((!current || options.providers) && io.choose) await connect();
  else marker();
  while (!quit) {
    const next = await Promise.race([input.next(), quitSignal]);
    if (next === QUIT || next.done) break;
    await answerOrSend(next.value);
  }

  if (!quit && busy) await Promise.race([new Promise<void>((done) => { atRest = done; }), quitSignal]);
  off();
  offKeys?.();
  presenter?.stop();
  engine.leave();
  stopChecking();
  dock?.release();
  stopShowingWarnings?.();
  return EXIT.ok;
}
