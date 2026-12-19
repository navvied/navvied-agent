import { STATE_WORDS, bunSpawn, removeState } from "@navvied/engine";
import { ACCOUNT_UNREACHED_SAID, EventEncoder, KEPT_HERE_SAID, NEW_DEVICE_TITLE, SHOWN_ONLY_HERE, createsLastingAccess, newDeviceSaid, parseCommand, requestIdOf, withRequestId, type Command, type ComputerNoticeKind, type EngineEvent, type HistoryItem, type PermMode, type ComputerPermissionId, type ComputerState, type ScheduleInfo, type SearchHit, type SessionInfo, type SessionKind, type DeviceChoice } from "@navvied/protocol";
import { hideInItems, hideSecrets, historyOf, MediaShelf, secretsIn, type ComputerHelper } from "@navvied/engine";
import { pageCommand } from "../page-commands.ts";
import type { Options } from "../args.ts";
import { FileSessionStore, OAuthStore, findChrome, SkillBook, forgetCheckpoints, loadSkills } from "@navvied/engine";
import { ToolDesk } from "@navvied/stream-engine";
import { createEngine, modelInfoOf, resolved, visionFor, type Created } from "../create.ts";
import { mediaFor, ROW_NEED } from "../media-setup.ts";
import { mediaSetups } from "../media-hub.ts";
import { ModelServers } from "../model-servers.ts";
import { checkTarget, handedOver, otherKind, transcriptOf } from "../handover.ts";
import { FolderBook, folderId } from "../folders.ts";
import { ScheduleStore, fieldsOf, nextDue, runInfos, timingText, whenOf, type Job } from "../schedules.ts";
import { JobRunner, type Finished, type RunTask } from "../schedule-run.ts";
import { runTask } from "../task-run.ts";
import { PluginState, SkillTrust, listPlugins, pluginPlaces, projectSkillDirs, readPacks } from "../plugins.ts";
import { answerMemory, answerSkill, memoryPending, rollbackSkill, skillReview, type Review } from "../review.ts";
import { memoryPathsFor } from "../memory-ui.ts";
import { ArtifactBook, scanFolder } from "../artifacts.ts";
import { ToolUsage, type Availability, listEntries, listSets, listTools, resolveRow, switchRow } from "../tools-info.ts";
import { CATEGORIES, rowOf } from "../tool-table.ts";
import { TerminalState, listBackends } from "../terminal.ts";
import { SandboxState, sandboxInfo, sandboxSetting } from "../sandbox.ts";
import { DraftStore } from "../drafts.ts";
import { checkCredentialFile, findCredentialFile } from "../adc.ts";
import { accounts } from "../accounts.ts";
import { mcpSignin } from "../mcp-signin.ts";
import { localModels } from "../local-models.ts";
import { readMachine, realProbe, type Probe } from "../machine.ts";
import { askModels, detectApi, newEndpointId, reportEndpoints, type EndpointRecord } from "../endpoints.ts";
import { API_STYLES, MODEL_HUB, PROVIDERS, authHeaders } from "../presets.ts";
import { ONLY_ON_A_COMPUTER, baseOf, entryName, headersOf, listModels, mergeSaved, modelEntryOf, reportOf, type ListedRoute } from "../providers.ts";
import { refreshHosted } from "../hosted-refresh.ts";
import { accountPath, devicesPath, mcpAuthPath, hostedModelsPath, chatFilesDir, chatSessionsDir, configPath, computerKeyPath, foldersPath, localDir, loadConfig, runsInCloud, saveEndpoint, removeModel, saveModel, saveProvider, pluginStatePath, skillLedgerPath, skillTrustPath, terminalStatePath, sandboxStatePath, toolUsagePath, draftsPath, checkpointsDir, scheduledDir, schedulesPath, sessionsDir } from "../config.ts";
import { SearchIndex } from "../search-index.ts";
import { DEFAULT_SERVER, readAccount, type Account } from "../account.ts";
import { whyOf } from "../why.ts";
import { deleteConversation, getConversation, listComputers, listConversations, type AccountComputer } from "../account-client.ts";
import { talkToComputer } from "../relay-client.ts";
import { relayUrlFor } from "../computer.ts";
import { computerWire } from "../computer-use/wire.ts";
import { SessionMetaFile } from "../session-meta.ts";
import { computerName, connectThisComputer } from "../computer.ts";
import { computerIdentity, savedComputerId } from "../computer-identity.ts";
import { Conversations } from "../conversations.ts";
import { Journal, messagesOf, titleOf, withQids } from "../journal.ts";
import type { IO } from "../io.ts";
import { VERSION } from "../help.ts";
import { NotSaved, OriginWatch } from "@navvied/engine";
import { reportedFailure } from "../failed-request.ts";
import { DeviceStore, type Grant } from "../devices.ts";
import { leaveOutPlaces } from "../seen-elsewhere.ts";
import { listedFor, mayRemove, type DeviceDirectory } from "../device-list.ts";
import { basename, dirname, join, resolve } from "node:path";
import { statSync } from "node:fs";
import { randomUUID } from "node:crypto";

const HISTORY = 5000;
const ARRIVAL_LASTS_MS = 120_000;
const MOST_TYPED_SECRETS = 200;
const MOST_TURN_EVENTS = 3000;
const MOST_LISTED = 50;
const MOST_HISTORY_ITEMS = 400;
const WATCH_MS = 1000;
const NAMES_PLACES = /"path":/;

export interface LinkPort { pair(label?: string): Promise<{ id: string; link: string; expiresInSeconds: number }> }

export interface Client { send(text: string): unknown; questions?: true; leaves?: true; grant?: Grant; owner?: true }

export interface Attached { command(text: string): void; detach(): void }

export interface ComputerPort { state(): Promise<ComputerState>; request(id: ComputerPermissionId): Promise<void>; turn(on: boolean): Promise<void>; helper?(owner?: object): ComputerHelper | undefined; control?(who: "person" | "agent"): Promise<void> }

export interface HubOptions {
  devices?: DeviceStore;
  computer?: (changed: () => void) => ComputerPort;
  computerPlatform?: string;
  engine?: boolean;
  runner?: RunTask;
  stop?: () => void;
  computers?: () => Promise<AccountComputer[]>;
  relayUrl?: string;
  transferMs?: number;
  import?: boolean;
  onSignedIn?: (account: Account) => Promise<void>;
  onSignOut?: (account: Account) => Promise<void>;
  probe?: () => Probe;
  watch?: boolean;
  linkPort?: LinkPort;
}

export interface Hub {
  readonly programTools: ToolDesk;
  attach(client: Client, since: number, knownInstance?: string): Attached;
  serveDevices(directory: DeviceDirectory): void;
  notify(kind: ComputerNoticeKind, said: string): void;
  askAboutDevice(question: { origin: string; code: string }, over: AbortSignal): Promise<DeviceChoice>;
  serveLink(port: LinkPort): void;
  noticeOver(kind: ComputerNoticeKind): void;
  command(text: string, reply: (text: string) => void): void;
  connected(): boolean;
  info(): { model: string | null; cwd: string; session: string | null };
  created(): Created | undefined;
  error(): string;
  refreshModels(): Promise<void>;
  cancel(): void;
  restart(): { ok: true } | { ok: false; error: string };
  stop(): Promise<void>;
}

interface Slot {
  lane: Lane;
  bg: boolean;
  id: string | undefined;
  created: Created | undefined;
  journal: Journal;
  running: boolean;
  asking: boolean;
  turn: EngineEvent[];
  writing: Map<string, string>;
}
const MOST_BACKGROUND = 4;

interface Lane {
  kind: SessionKind;
  slot?: Slot;
  turn: EngineEvent[];
  options: Options;
  journal: Journal;
  storeDir: string;
  meta: SessionMetaFile;
  artifacts: ArtifactBook;
  writing: Map<string, string>;
  folderBefore?: Map<string, string>;
  conversations: Conversations;
  created?: Created;
  error: string;
  running: boolean;
  engineModels?: Set<string>;
  engineCaps?: Extract<EngineEvent, { ev: "caps" }>;
  switchTo?: string;
  carry?: HistoryItem[];
}

const versionOf = (path: string): string => {
  try {
    const found = statSync(path, { throwIfNoEntry: false });
    return found ? `${found.mtimeMs}:${found.size}` : "absent";
  } catch (error) { return `unseen ${(error as NodeJS.ErrnoException).code}`; }
};
const MOST_SAID_CHARS = 120;
const STANDING_NOTICES: ReadonlySet<ComputerNoticeKind> = new Set<ComputerNoticeKind>(["join-failed"]);
const SCHEDULE_COMMANDS = ["schedules", "schedule.add", "schedule.update", "schedule.remove", "schedule.run", "schedule.runs", "schedule.cancel", "schedule.due"] as const;
type ScheduleCommand = Extract<Command, { cmd: (typeof SCHEDULE_COMMANDS)[number] }>;
const isScheduleCommand = (cmd: Command): cmd is ScheduleCommand => (SCHEDULE_COMMANDS as readonly string[]).includes(cmd.cmd);
interface RunAsker { answer(refused?: string, started?: string[]): void; ended(run: Finished): void }

export function createHub(options: Options, io: IO, hubOptions: HubOptions = {}): Hub {
  const encoder = new EventEncoder();
  const instance = randomUUID();
  const shelf = new MediaShelf();
  interface Said { line: string; hereOnly: boolean }
  const history: (Said & { seq: number; kind: SessionKind; starts: boolean; caps: boolean })[] = [];
  const clients = new Set<Client>();
  const answering = new Set<Client>();
  const typed = new Set<string>();
  const noteTyped = (e: EngineEvent): void => {
    const texts = e.ev === "user" ? [e.text] : e.ev === "loaded" ? (e.items ?? []).filter((i) => i.k === "user").map((i) => i.text) : [];
    for (const t of texts) for (const v of secretsIn(t)) { typed.add(v); if (typed.size > MOST_TYPED_SECRETS) typed.delete(typed.values().next().value!); }
  };
  const isAtThisComputer = (c: Client): boolean => c.owner === true && !c.leaves;
  const tell = (c: Client, said: Said): void => { if (!said.hereOnly || isAtThisComputer(c)) c.send(lineFor(c, said.line)); };
  const broadcast = (said: Said): void => { for (const c of clients) tell(c, said); };
  const noted = (what: string, error: unknown): void => { io.stderr.write(`navvied: ${what}: ${whyOf(error)}\n`); };
  const attempt = (what: string, work: () => void): void => { try { work(); } catch (error) { noted(what, error); } };
  const lineFor = (c: Client, line: string): string => {
    if (isAtThisComputer(c) || (!c.leaves && !NAMES_PLACES.test(line))) return line;
    try {
      const e = JSON.parse(line) as { ev?: string; text?: unknown; items?: { text?: unknown }[] };
      const placed = leaveOutPlaces(e);
      if (!c.leaves) return placed ? JSON.stringify(e) : line;
      const known = [...typed];
      if ((e.ev === "user" || e.ev === "text" || e.ev === "thought") && typeof e.text === "string") e.text = hideSecrets(e.text, known);
      else if (e.ev === "loaded" && Array.isArray(e.items)) e.items = e.items.map((i) => (typeof i.text === "string" ? { ...i, text: hideSecrets(i.text, known) } : i));
      else if (!placed) return line;
      return JSON.stringify(e);
    } catch { return line; }
  };
  const primary: SessionKind = options.kind ?? "agent";
  let devices: DeviceDirectory | undefined;
  let forgetDevices: (() => void) | undefined;
  const signedIn = (): Account | undefined => readAccount(accountPath(io.env, options.config));
  let remote: SessionInfo[] = [];
  const loadRemote = async (account: Account): Promise<boolean> => {
    const me = computerName();
    const next = (await listConversations(io.fetch, account)).map((c): SessionInfo => ({ id: c.id, title: c.title, updated: c.updated, messages: c.messages, ...(c.kind === "chat" ? { kind: "chat" as const } : {}), ...(c.source && c.source !== me ? { source: c.source } : {}), ...(c.project ? { project: c.project } : {}) }));
    const changed = JSON.stringify(next) !== JSON.stringify(remote);
    remote = next;
    return changed;
  };
  const refreshRemote = async (): Promise<boolean> => {
    const account = signedIn();
    if (!account) { const had = remote.length > 0; remote = []; return had; }
    try { return await loadRemote(account); } catch (error) { noted("the account's conversations could not be listed", error); return false; }
  };

  const folderBook = new FolderBook(foldersPath(io.env));
  const namedFolders = (): string[] => { const f = loadConfig(configPath(io.env, options.config), io.env); return f.ok ? (f.value?.folders ?? []) : []; };

  const servers = hubOptions.engine ? new ModelServers(localDir(io.env), (argv) => io.system.run(argv, { timeoutMs: 5000 })) : undefined;
  const localVision = servers ? (config: Parameters<ModelServers["vision"]>[0]) => servers.vision(config) : undefined;

  let runningLocal = (): string | undefined => undefined;
  const lanes = new Map<SessionKind, Lane>();
  const projectName = (): string | undefined => { try { return basename(lanes.get("agent")?.created?.cwd ?? resolve(options.cwd ?? process.cwd())) || undefined; } catch { return undefined; } };
  const laneFor = (kind: SessionKind): Lane => {
    const had = lanes.get(kind);
    if (had) return had;
    const own: Options = kind === primary ? options : (() => { const { session: _session, cwd: _cwd, ...rest } = options; return { ...rest, kind, ...(kind === "agent" && options.cwd ? { cwd: options.cwd } : {}) }; })();
    const lane: Lane = {
      kind, options: own, error: "", running: false, turn: [],
      storeDir: kind === "chat" ? chatSessionsDir(io.env) : sessionsDir(io.env),
      conversations: new Conversations(kind, io.env, projectName, options.config),
      artifacts: new ArtifactBook(join(dirname(kind === "chat" ? chatSessionsDir(io.env) : sessionsDir(io.env)), "artifacts.json")),
      writing: new Map(),
      meta: new SessionMetaFile(join(dirname(kind === "chat" ? chatSessionsDir(io.env) : sessionsDir(io.env)), "sessions-meta.json")),
      journal: undefined as never,
    };
    lane.journal = lane.conversations.journal();
    lanes.set(kind, lane);
    return lane;
  };
  const searchIndexOf = (lane: Lane): SearchIndex | undefined => lane.conversations.index;
  const meaningOf = (lane: Lane) => lane.conversations.meaning;

  const noteFiles = (lane: Lane, e: EngineEvent): void => {
    try {
      const where = lane.created?.cwd ?? resolve(lane.options.cwd ?? (lane.kind === "chat" ? chatFilesDir(io.env) : process.cwd()));
      const conversation = lane.created?.engine.sessionId;
      if (e.ev === "tool" && (e.name === "Write" || e.name === "Edit")) {
        const file = (e.input as { file_path?: unknown } | undefined)?.file_path;
        if (e.status === "running" && typeof file === "string") lane.writing.set(e.id, resolve(where, file));
        else if (e.status === "done" && conversation && lane.writing.has(e.id)) { lane.artifacts.add(conversation, lane.writing.get(e.id)!); lane.writing.delete(e.id); }
        else if (e.status === "error") lane.writing.delete(e.id);
      }
      if (lane.kind === "chat") {
        if (e.ev === "taken") lane.folderBefore = scanFolder(where);
        if (e.ev === "done" && lane.folderBefore && conversation) {
          const after = scanFolder(where);
          for (const [path, stamp] of after) if (lane.folderBefore.get(path) !== stamp) lane.artifacts.add(conversation, path);
          lane.folderBefore = undefined;
        }
      }
    } catch (error) { noted("the files a turn wrote could not be listed", error); }
  };

  const otherKinds = (lane: Lane): ReturnType<typeof otherKind> => {
    const path = configPath(io.env, lane.options.config);
    const file = loadConfig(path, io.env);
    if (!file.ok) return [];
    const now = resolved(lane.options.model, file.value, io.env, path);
    const programNow = now.ok && !!now.value.cli;
    const added = programNow ? [] : Object.entries(file.value?.models ?? {}).filter(([id, e]) => !e.command && !lane.engineModels?.has(id) && (!e.local || id === runningLocal())).map(([id, e]) => ({ ...modelInfoOf(id, e), handover: true as const }));
    return [...added, ...otherKind(file.value, programNow, lane.kind === "chat")];
  };
  const removedModels = (lane: Lane): Set<string> => {
    const file = loadConfig(configPath(io.env, lane.options.config), io.env);
    if (!file.ok || !file.value) return new Set();
    const have = file.value.models;
    return new Set([...(lane.engineModels ?? [])].filter((id) => !(id in have) || (have[id]!.local !== undefined && id !== runningLocal())));
  };
  const pushModels = (): void => { for (const lane of lanes.values()) if (lane.engineCaps) say(lane, lane.engineCaps); };
  const say = (lane: Lane, event: EngineEvent): void => {
    const e: EngineEvent = event.ev === "loaded" && event.items ? { ...event, items: withQids(event.items, lane.journal.items(event.id)) } : event;
    if (e.ev === "session" && lane.carry) { lane.journal.write(e.id, lane.carry); lane.carry = undefined; }
    lane.journal.record(e);
    if (e.ev === "taken") { lane.running = true; lane.turn = []; } else if (e.ev === "done") { lane.running = false; void lane.created?.engine.idle().then(stopOnceIdle); }
    if (lane.running) { lane.turn.push(e); if (lane.turn.length > 3000) lane.turn.splice(0, lane.turn.length - 3000); }
    if (lane.slot) { if (e.ev === "approval" || e.ev === "question") lane.slot.asking = true; else if (e.ev === "tool" || e.ev === "done") lane.slot.asking = false; }
    if (e.ev === "tool" && e.status === "running") toolUsage.add(e.name);
    const folders = e.ev === "caps" && lane.kind === "agent" ? foldersOffered(lane) : undefined;
    if (e.ev === "caps") { lane.engineModels = new Set((e.models ?? []).map((m) => m.id)); lane.engineCaps = e; }
    const more = e.ev === "caps" ? otherKinds(lane) : [];
    const gone = e.ev === "caps" ? removedModels(lane) : new Set<string>();
    const said: EngineEvent = e.ev === "caps" ? { ...e, ...(more.length || gone.size ? { models: [...(e.models ?? []).filter((m) => m.current || !gone.has(m.id)), ...more] } : {}), manage: true, rowActions: true, schedule: true, plugins: true, memory: true, memoryNotes: true, media: true, a2a: true, mcpBrowse: true, pluginInstall: true, skillReview: true, toolList: true, ...(devices ? { devices: true as const } : {}), drafts: true, artifacts: true, scheduleNote: "Tasks run only while navvied is running.", ...(folders ? { folders } : {}) } : e;
    noteFiles(lane, e);
    if (e.ev === "done" && lane.created) tellSessions(lane);
    if (e.ev === "done" && lane.switchTo) { const id = lane.switchTo; lane.switchTo = undefined; queueMicrotask(() => { if (lane.running) lane.switchTo = id; else switchModel(lane, id)?.catch(logFailure); }); }
    if (e.ev === "done" && clients.size === 0) { const id = lane.created?.engine.sessionId; if (id) lane.meta.mark((m) => { if (!m.unread.includes(id)) m.unread.push(id); }); }
    noteTyped(said);
    const stamped = encoder.stamp(lane.kind === "agent" ? said : { ...said, kind: lane.kind });
    const line = JSON.stringify(stamped);
    const entry = { seq: stamped.seq, line, hereOnly: SHOWN_ONLY_HERE.has(e.ev), kind: lane.kind, starts: e.ev === "session" || e.ev === "loaded", caps: e.ev === "caps" };
    history.push(entry);
    if (history.length > HISTORY) history.splice(0, history.length - HISTORY);
    broadcast(entry);
    if (e.ev === "taken" && lane.created) tellSessions(lane);
  };

  const sayAside = (slot: Slot, e: EngineEvent): void => {
    const lane = slot.lane;
    slot.journal.record(e);
    noteTyped(e);
    if (e.ev === "session" || e.ev === "loaded") slot.id = e.id;
    if (e.ev === "taken") { slot.running = true; slot.turn = []; }
    if (slot.running) { slot.turn.push(e); if (slot.turn.length > MOST_TURN_EVENTS) slot.turn.splice(0, slot.turn.length - MOST_TURN_EVENTS); }
    if (e.ev === "approval" || e.ev === "question") slot.asking = true; else if (e.ev === "tool" || e.ev === "done") slot.asking = false;
    if (e.ev === "tool" && e.status === "running") toolUsage.add(e.name);
    noteFiles({ ...lane, created: slot.created, writing: slot.writing } as Lane, e);
    broadcast({ line: JSON.stringify({ ...encoder.stamp(lane.kind === "agent" ? e : { ...e, kind: lane.kind }), bg: slot.id ?? "" }), hereOnly: SHOWN_ONLY_HERE.has(e.ev) });
    if (e.ev === "done") finishAside(slot); else if (e.ev === "approval" || e.ev === "question") tellBackground();
  };
  const asideSlots = new Set<Slot>();
  const backgroundLine = (): string => JSON.stringify(encoder.stamp({ ev: "background", items: [...asideSlots].filter((s) => s.id).map((s) => ({ id: s.id!, ...(s.lane.kind === "chat" ? { kind: "chat" as const } : {}), state: s.asking ? "approval" as const : "working" as const })) }));
  const tellBackground = (): void => broadcast({ line: backgroundLine(), hereOnly: false });
  const finishAside = (slot: Slot): void => {
    slot.running = false;
    const lane = slot.lane;
    if (slot.id) { const id = slot.id; lane.meta.mark((m) => { if (!m.unread.includes(id)) m.unread.push(id); }); }
    asideSlots.delete(slot);
    const engine = slot.created?.engine;
    slot.created = undefined;
    stopOnceIdle();
    if (engine) setTimeout(() => { void engine.idle().then(() => engine.close()); }, 0);
    tellBackground();
    tellSessions(lane);
  };
  const putAside = (lane: Lane): boolean => {
    if (!lane.running || !lane.created || !lane.slot) return true;
    if (asideSlots.size >= MOST_BACKGROUND) { say(lane, { ev: "error", msg: "Too many conversations are running. Wait for one to finish." }); return false; }
    const slot = lane.slot;
    slot.bg = true;
    slot.id = lane.created.engine.sessionId ?? slot.id;
    slot.created = lane.created;
    slot.journal = lane.journal;
    slot.running = true;
    slot.turn = lane.turn;
    slot.writing = lane.writing;
    asideSlots.add(slot);
    lane.created = undefined; lane.slot = undefined; lane.running = false; lane.turn = []; lane.writing = new Map(); lane.folderBefore = undefined;
    lane.journal = lane.conversations.journal();
    tellBackground();
    tellSessions(lane);
    return true;
  };
  const bringBack = (lane: Lane, slot: Slot): boolean => {
    if (lane.running && !putAside(lane)) return false;
    lane.created?.engine.close();
    asideSlots.delete(slot);
    slot.bg = false;
    lane.created = slot.created; lane.slot = slot; lane.journal = slot.journal; lane.running = slot.running; lane.turn = slot.turn; lane.writing = slot.writing;
    const show = (e: EngineEvent, starts: boolean): void => {
      noteTyped(e);
      const stamped = encoder.stamp(lane.kind === "agent" ? e : { ...e, kind: lane.kind });
      const line = JSON.stringify(stamped);
      const entry = { seq: stamped.seq, line, hereOnly: SHOWN_ONLY_HERE.has(e.ev), kind: lane.kind, starts, caps: false };
      history.push(entry);
      if (history.length > HISTORY) history.splice(0, history.length - HISTORY);
      broadcast(entry);
    };
    show({ ev: "loaded", id: slot.id!, items: lane.journal.items(slot.id!) ?? [] }, true);
    for (const e of lane.turn) show(e, false);
    tellBackground();
    tellSessions(lane);
    return true;
  };
  const wired = hubOptions.computer ? undefined : computerWire({
    io, changed: () => { void tellComputer(); for (const l of lanes.values()) tellTools(l); },
    unavailable: () => (runsInCloud(main.options, io.env) ? "Computer use is not available in a cloud session." : undefined),
    open: (url) => { try { bunSpawn(["/usr/bin/open", url]); } catch (error) { process.emitWarning(STATE_WORDS.browserNotOpened(error instanceof Error ? error.message : String(error))); } },
    ...(hubOptions.computerPlatform ? { platform: hubOptions.computerPlatform } : {}),
  });
  const { originBook } = hubOptions.devices ?? new DeviceStore(devicesPath(io.env));
  const schedules = new ScheduleStore(schedulesPath(io.env), originBook);
  const inThisEngine: RunTask = (job, signal) => runTask(job, signal, {
    io, where: scheduledDir(io.env),
    launch: { ...(options.config ? { config: options.config } : {}), ...(options.sandboxed ? { sandboxed: true } : {}) },
    extras: { shelf, originBook, tasks: runner, ...(localVision ? { localVision } : {}) },
  });
  const runner: JobRunner = new JobRunner(schedules, { run: hubOptions.runner ?? inThisEngine, changed: () => { tellSchedules(); stopOnceIdle(); }, refused: (error) => { sayRefused(main, error); }, ranDue: (run) => { tellRan(run); } });
  const tellRan = (run: Finished): void => {
    const line = JSON.stringify({ ev: "schedule.ran", id: run.job.id, code: run.code, said: run.text.split("\n").find(Boolean)?.slice(0, MOST_SAID_CHARS) ?? "", ...(run.file ? { file: run.file } : {}) });
    tellOwners(line);
  };
  const refusalsSaid = new Map<string, string>();
  const sayRefused = (lane: Lane, error: NotSaved, msg: string = error.message): void => {
    const change = `${versionOf(error.path)} ${msg}`;
    if (refusalsSaid.get(error.path) === change) return;
    refusalsSaid.set(error.path, change);
    say(lane, { ev: "state.refused", file: basename(error.path), msg });
  };
  const orSaid = (lane: Lane, tell: () => void): void => {
    try { tell(); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      sayRefused(lane, error);
    }
  };
  const indexed = (change: () => void): void => {
    try { change(); } catch (error) { process.emitWarning(STATE_WORDS.searchNotUpdated(error instanceof Error ? error.message : String(error))); }
  };
  const foldersOffered = (lane: Lane): { id: string; name: string; path?: string; last?: number; current?: true }[] | undefined => {
    try { return folderBook.offered(resolve(lane.options.cwd ?? process.cwd()), namedFolders()).map((f) => ({ id: f.id, name: f.name, path: f.path, ...(f.last ? { last: f.last } : {}), ...(f.current ? { current: true as const } : {}) })); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      sayRefused(lane, error);
      return undefined;
    }
  };
  const tellSessions = (lane: Lane, archived = false): void => { orSaid(lane, () => { say(lane, { ev: "sessions", items: listSessions(lane, archived) }); }); };
  const programTools = new ToolDesk();
  const engineFor = (lane: Lane, earlier?: string): ReturnType<typeof createEngine> => {
    const slot: Slot = { lane, bg: false, id: undefined, created: undefined, journal: lane.journal, running: false, asking: false, turn: [], writing: lane.writing };
    lane.slot = slot;
    return createEngine(lane.options, io, (e) => { if (slot.bg) sayAside(slot, e); else say(lane, e); }, { wake: true, shelf, originBook, programTools, computer: () => computerPort?.helper?.(slot), conversations: lane.conversations, tasks: runner, ...(localVision ? { localVision } : {}), schedulesChanged: () => { tellSchedules(); }, attended: () => answering.size > 0, ...(earlier ? { earlier } : {}) });
  };

  const connect = (lane: Lane): Created | undefined => {
    if (lane.created) return lane.created;
    const made = engineFor(lane);
    if (made.ok) { lane.created = made.value; if (lane.kind === "agent") folderBook.used(made.value.cwd); } else lane.error = made.error;
    return lane.created;
  };
  const main = laneFor(primary);
  connect(main);
  queueMicrotask(() => { void refreshRemote().then((changed) => { if (changed) relistAll(); announceImportable(); }); });
  const watching = main.created || hubOptions.watch === false ? undefined : setInterval(() => { if (connect(main)) clearInterval(watching); }, WATCH_MS);
  watching?.unref?.();

  const listSessions = (lane: Lane, archived = false): SessionInfo[] => {
    const all = new Map<string, SessionInfo>();
    const mine = remote.filter((s) => (s.kind ?? "agent") === lane.kind);
    const tag = (s: SessionInfo): SessionInfo => (lane.kind === "chat" ? { ...s, kind: "chat" } : s);
    const here = [...new FileSessionStore(lane.storeDir).list().map(tag), ...lane.journal.list().map(tag)];
    const local = new Set(here.map((s) => s.id));
    for (const s of [...mine.map((s): SessionInfo => (local.has(s.id) ? s : { ...s, where: "cloud" })), ...here]) { const had = all.get(s.id); const winner = !had || s.updated > had.updated ? s : had; const project = winner.project ?? (had === winner ? s.project : had?.project); all.set(s.id, { ...winner, ...(project ? { project } : {}) }); }
    const meta = lane.meta.read();
    const gone = new Set(meta.removed), pinned = new Set(meta.pinned), hidden = new Set(meta.archived), unread = new Set(meta.unread), finished = new Set(meta.done);
    const shown = [...all.values()].filter((s) => !gone.has(s.id) && hidden.has(s.id) === archived).map((s): SessionInfo => ({ ...s, ...(meta.titles[s.id] ? { title: meta.titles[s.id]! } : {}), ...(pinned.has(s.id) ? { pinned: true as const } : {}), ...(unread.has(s.id) ? { unread: true as const } : {}), ...(finished.has(s.id) ? { done: true as const } : {}), ...(archived ? { archived: true as const } : {}) }));
    const working = new Set<string>([...asideSlots].filter((x) => x.lane === lane && x.id).map((x) => x.id!));
    if (lane.running && lane.created?.engine.sessionId) working.add(lane.created.engine.sessionId);
    return shown.map((s) => (working.has(s.id) ? { ...s, running: true as const } : s)).sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updated - a.updated).slice(0, MOST_LISTED);
  };
  const adoptWatched = async (lane: Lane, id: string): Promise<void> => {
    const store = new FileSessionStore(lane.storeDir);
    if (store.load(id)) return;
    let items = lane.journal.items(id);
    if (!items?.length) { const account = signedIn(); if (account) items = (await getConversation(io.fetch, account, id).catch((error: unknown) => { noted("a conversation could not be fetched from the account", error); return undefined; }))?.items; }
    if (items?.length) { const kept = items; attempt("a watched conversation could not be saved", () => store.save(id, messagesOf(kept))); }
  };
  /**
   * A model that the engine of this conversation cannot run itself (a program, from an engine of navvied's; or navvied's own, from a
   * program): the conversation goes on with it, with what was said so far. It is asked of the configuration and refused before anything
   * is closed; a reply being written finishes first.
   */
  const switchModel = (lane: Lane, id: string): Promise<void> | undefined => {
    const path = configPath(io.env, lane.options.config);
    const file = loadConfig(path, io.env);
    const target = checkTarget(file.ok ? file.value : null, io.env, path, id, lane.kind === "chat");
    if (!target.ok) { say(lane, { ev: "error", msg: target.error }); return; }
    if (lane.running) { lane.switchTo = id; return; }
    return handOver(lane, id, target.program, file.ok ? file.value?.models[id]?.display?.name ?? id : id);
  };
  const handOver = async (lane: Lane, id: string, toProgram: boolean, name: string): Promise<void> => {
    const before = { model: lane.options.model, session: lane.options.session };
    const named = lane.created?.engine.sessionId;
    const kept = named && (lane.created?.program ? lane.journal.items(named)?.length : new FileSessionStore(lane.storeDir).load(named));
    const conversation = kept ? named : undefined;
    const items = conversation ? lane.journal.items(conversation) ?? [] : [];
    lane.options.model = id;
    if (toProgram) {
      delete (lane.options as { session?: string }).session;
      lane.carry = items.length ? items : undefined;
      const again = restartLane(lane, items.length ? transcriptOf(items) : undefined);
      if (!again.ok) { lane.options.model = before.model; if (before.session !== undefined) lane.options.session = before.session; lane.carry = undefined; say(lane, { ev: "error", msg: again.error }); return; }
    } else {
      if (conversation) { await adoptWatched(lane, conversation); lane.options.session = conversation; }
      const again = restartLane(lane);
      if (!again.ok) { lane.options.model = before.model; if (before.session !== undefined) lane.options.session = before.session; say(lane, { ev: "error", msg: again.error }); return; }
      if (conversation) lane.created?.engine.handle({ cmd: "load", id: conversation });
    }
    say(lane, { ev: "notice", msg: handedOver(name) });
  };
  const openProgramSession = (lane: Lane, id: string): void => {
    if (lane.running) { say(lane, { ev: "error", msg: "Wait for the current reply to finish before opening another conversation." }); return; }
    const items = lane.journal.items(id);
    if (!items) { say(lane, { ev: "error", msg: remote.some((s) => s.id === id) ? "That conversation is in the cloud, not on this computer. Open it from the Cloud group, or bring it to this computer first." : "That conversation was not found." }); return; }
    lane.options.session = id;
    const again = restartLane(lane);
    if (!again.ok) { say(lane, { ev: "error", msg: again.error }); return; }
    say(lane, { ev: "loaded", id, items });
  };
  const search = (lane: Lane, query: string, limit: number, includeArchived = false): void => {
    const db = searchIndexOf(lane);
    if (!db) { say(lane, { ev: "found", query, items: [] }); return; }
    lane.conversations.fill(db);
    const meta = lane.meta.read();
    const hidden = new Set(includeArchived ? [] : meta.archived);
    const mine = new Map(listSessions(lane, false).concat(includeArchived ? listSessions(lane, true) : []).map((s) => [s.id, s]));
    const hits: SearchHit[] = db.search(query, limit + hidden.size).filter((h) => !hidden.has(h.id)).map((h) => { const row = mine.get(h.id); return { ...h, ...(meta.titles[h.id] ? { title: meta.titles[h.id]! } : {}), ...(row?.project ? { project: row.project } : {}) }; });
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const seen = new Set(hits.map((h) => h.id));
    for (const s of mine.values()) {
      if (s.where !== "cloud" || seen.has(s.id) || !words.every((w) => s.title.toLowerCase().includes(w))) continue;
      hits.push({ id: s.id, title: s.title, snippet: "", updated: s.updated, where: "cloud", ...(s.project ? { project: s.project } : {}) });
    }
    say(lane, { ev: "found", query, items: hits.slice(0, limit) });
  };
  const noModel = (lane: Lane): string => (/no model is configured|no model is connected yet|several models/.test(lane.error) ? "No model is connected. Run `navvied init`." : `No model is connected: ${lane.error}`);
  const restartLane = (lane: Lane, earlier?: string): { ok: true } | { ok: false; error: string } => {
    lane.created?.engine.close();
    lane.created = undefined;
    const made = engineFor(lane, earlier);
    if (!made.ok) { lane.error = made.error; return { ok: false, error: made.error }; }
    lane.created = made.value;
    if (lane.kind === "agent") folderBook.used(made.value.cwd);
    return { ok: true };
  };

  const fork = async (lane: Lane, id: string): Promise<void> => {
    const told = (ok: boolean, newId?: string, msg?: string): void => { say(lane, { ev: "forked", id, ...(newId ? { newId } : {}), ok, ...(msg ? { msg } : {}) }); };
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) { told(false, undefined, "That conversation was not found."); return; }
    const newId = randomUUID();
    const all = [...listSessions(lane), ...listSessions(lane, true)];
    const from = all.find((s) => s.id === id);
    const title = `${from?.title ?? "Conversation"} (fork)`.slice(0, 80);
    if (from?.where === "cloud") {
      told(false, undefined, "Bring it to this computer first, then fork it here.");
      return;
    } else {
      const store = new FileSessionStore(lane.storeDir);
      const items = lane.journal.items(id);
      const messages = store.load(id) ?? (items ? messagesOf(hideInItems(items)) : null);
      if (!messages?.length) { told(false, undefined, "That conversation was not found on this computer."); return; }
      try { store.save(newId, messages); } catch { told(false, undefined, "The copy could not be saved."); return; }
      if (!lane.journal.copy(id, newId)) lane.journal.write(newId, hideInItems(items ?? historyOf(messages, 400)));
      keepTitle(lane, newId, title);
      indexed(() => { searchIndexOf(lane)?.put(newId, title, Date.now(), lane.journal.items(newId) ?? historyOf(messages, 400)); });
    }
    relistAll();
    told(true, newId);
  };

  const keepTitle = (lane: Lane, id: string, title: string): void => {
    try { lane.meta.update((m) => { m.titles[id] = title; }); } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      sayRefused(lane, error, STATE_WORDS.titleNotSaved(basename(error.path)));
    }
  };

  const manage = (lane: Lane, cmd: Extract<Command, { cmd: "new" | "rename" | "remove" | "pin" | "archive" | "mark" }>): void => {
    const relist = (): void => { say(lane, { ev: "sessions", items: listSessions(lane) }); };
    const fresh = (): boolean => {
      if (lane.running) { say(lane, { ev: "error", msg: "Wait for the current reply to finish first." }); return false; }
      delete (lane.options as { session?: string }).session;
      const again = restartLane(lane);
      if (!again.ok) { say(lane, { ev: "error", msg: again.error }); return false; }
      return true;
    };
    if (cmd.cmd === "new") {
      if (cmd.folder !== undefined) {
        if (lane.kind === "chat") { say(lane, { ev: "error", msg: "A chat has no folder." }); return; }
        const path = folderBook.resolve(cmd.folder, resolve(lane.options.cwd ?? process.cwd()), namedFolders());
        if (!path) { say(lane, { ev: "error", msg: "That folder is not offered by this computer." }); return; }
        if (lane.running) { say(lane, { ev: "error", msg: "Wait for the current reply to finish first." }); return; }
        lane.options.cwd = path;
      }
      if (fresh()) relist();
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(cmd.id)) { say(lane, { ev: "error", msg: "That conversation was not found." }); return; }
    if (cmd.cmd === "rename") { lane.meta.update((m) => { m.titles[cmd.id] = cmd.title.slice(0, 80); }); relist(); return; }
    if (cmd.cmd === "archive") { lane.meta.update((m) => { m.archived = m.archived.filter((x) => x !== cmd.id); if (cmd.archived) m.archived.push(cmd.id); }); relist(); return; }
    if (cmd.cmd === "mark") {
      lane.meta.update((m) => {
        if (cmd.read === true) m.unread = m.unread.filter((x) => x !== cmd.id);
        if (cmd.read === false && !m.unread.includes(cmd.id)) m.unread.push(cmd.id);
        if (cmd.done !== undefined) { m.done = m.done.filter((x) => x !== cmd.id); if (cmd.done) m.done.push(cmd.id); }
      });
      relist();
      return;
    }
    if (cmd.cmd === "pin") { lane.meta.update((m) => { m.pinned = m.pinned.filter((x) => x !== cmd.id); if (cmd.pinned) m.pinned.push(cmd.id); }); relist(); return; }
    if ([...asideSlots].some((s) => s.lane === lane && s.id === cmd.id)) { say(lane, { ev: "error", msg: "Wait for the current reply to finish before deleting this conversation." }); return; }
    const current = lane.created?.engine.sessionId === cmd.id;
    if (current && lane.running) { say(lane, { ev: "error", msg: "Wait for the current reply to finish before deleting this conversation." }); return; }
    removeState(join(lane.storeDir, `${cmd.id}.json`));
    lane.journal.remove(cmd.id);
    indexed(() => { searchIndexOf(lane)?.remove(cmd.id); meaningOf(lane)?.remove(cmd.id); });
    forgetCheckpoints(checkpointsDir(io.env), cmd.id);
    lane.artifacts.forget(cmd.id);
    drafts.set(cmd.id, "");
    lane.meta.update((m) => { delete m.titles[cmd.id]; m.pinned = m.pinned.filter((x) => x !== cmd.id); if (!m.removed.includes(cmd.id)) m.removed.push(cmd.id); });
    const account = signedIn();
    if (account) void deleteConversation(io.fetch, account, cmd.id).catch((error: unknown) => noted("the conversation could not be deleted from the account", error));
    remote = remote.filter((s) => s.id !== cmd.id);
    if (current && !fresh()) return;
    relist();
  };

  const cloudOnly = (): SessionInfo[] => remote.filter((s) => (s.source === "hosted" || s.source === "cloud") && !new FileSessionStore(laneFor(s.kind === "chat" ? "chat" : "agent").storeDir).load(s.id));
  let importableTold = -1;
  const announceImportable = (): void => {
    if (!signedIn()) return;
    const count = cloudOnly().length;
    if (count === importableTold) return;
    importableTold = count;
    say(main, { ev: "importable", count });
  };

  const bringHome = async (account: Account, entry: SessionInfo, remove: boolean): Promise<boolean> => {
    const lane = laneFor(entry.kind === "chat" ? "chat" : "agent");
    const store = new FileSessionStore(lane.storeDir);
    if (!store.load(entry.id)) {
      const full = await getConversation(io.fetch, account, entry.id);
      if (!full?.items.length) return false;
      try { store.save(entry.id, messagesOf(full.items)); } catch (error) { noted("a conversation from the cloud could not be saved", error); return false; }
      indexed(() => { searchIndexOf(lane)?.put(entry.id, entry.title, entry.updated, full.items); });
    }
    if (remove) {
      try {
        await deleteConversation(io.fetch, account, entry.id);
        remote = remote.filter((s) => s.id !== entry.id);
      } catch (error) { noted("a conversation brought here could not be deleted from the cloud", error); }
    }
    return true;
  };
  const relistAll = (): void => { for (const lane of lanes.values()) tellSessions(lane); };

  const importHosted = async (ids?: readonly string[]): Promise<number> => {
    const account = signedIn();
    if (!account) return 0;
    let count = 0, unreached = false;
    try {
      await loadRemote(account);
      for (const c of cloudOnly()) { if (ids && !ids.includes(c.id)) continue; if (await bringHome(account, c, true)) count++; }
    } catch (error) {
      unreached = true;
      noted("conversations could not be brought from the cloud", error);
      say(main, { ev: "error", msg: ACCOUNT_UNREACHED_SAID });
    }
    importableTold = -1;
    if (count) relistAll();
    announceImportable();
    if (count || !unreached) say(main, { ev: "imported", count });
    return count;
  };

  const itemsOf = (lane: Lane, id: string): { items: readonly { k: "user" | "assistant" | "tool"; text: string }[]; project?: string } | undefined => {
    const store = new FileSessionStore(lane.storeDir);
    const messages = store.load(id);
    const items = lane.journal.items(id) ?? (messages ? historyOf(messages, MOST_HISTORY_ITEMS) : undefined);
    if (!items?.length) return undefined;
    const project = lane.journal.list(500).find((s) => s.id === id)?.project;
    return { items: hideInItems(items), ...(project ? { project } : {}) };
  };
  const dropLocal = (lane: Lane, id: string): void => {
    const current = lane.created?.engine.sessionId === id;
    removeState(join(lane.storeDir, `${id}.json`));
    lane.journal.remove(id);
    indexed(() => { searchIndexOf(lane)?.remove(id); meaningOf(lane)?.remove(id); });
    lane.meta.update((m) => { delete m.titles[id]; m.pinned = m.pinned.filter((x) => x !== id); });
    if (current) { delete (lane.options as { session?: string }).session; restartLane(lane); }
  };

  const computers = async (): Promise<AccountComputer[]> => {
    if (hubOptions.computers) return hubOptions.computers();
    const account = signedIn();
    return account ? listComputers(io.fetch, account) : [];
  };
  const relayAddress = (): string => hubOptions.relayUrl ?? io.env.NAVVIED_RELAY_URL ?? relayUrlFor(signedIn()?.server ?? "https://navvied.com");

  const transfer = async (lane: Lane, cmd: Extract<Command, { cmd: "move" | "copy" }>): Promise<void> => {
    const copy = cmd.cmd === "copy";
    const told = (ok: boolean, msg?: string): void => { say(lane, { ev: "moved", id: cmd.id, to: cmd.to, ok, ...(copy ? { copy: true } : {}), ...(msg ? { msg } : {}) }); };
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(cmd.id)) { told(false, "That conversation was not found."); return; }
    if (cmd.to === "cloud") { told(false, "Conversations are never sent to the cloud from a computer."); return; }
    const account = signedIn();
    if (!account) { told(false, "Sign in to move conversations between your computers."); return; }
    if (cmd.to === "this") {
      await refreshRemote();
      const entry = cloudOnly().find((s) => s.id === cmd.id);
      if (!entry) { told(false, "That conversation is not in the cloud, or is already on this computer."); return; }
      const ok = await bringHome(account, entry, !copy).catch((error: unknown) => { noted("a conversation could not be brought from the cloud", error); return false; });
      importableTold = -1;
      relistAll(); announceImportable();
      told(ok, ok ? undefined : "The conversation could not be brought here. It is still in the cloud.");
      return;
    }
    const found = (await computers().catch(() => [])).find((c) => c.id === cmd.to);
    if (!found) { told(false, "That computer is not on your account."); return; }
    const keyFile = computerKeyPath(io.env);
    if (found.id === savedComputerId(keyFile)) { told(false, "That is this computer."); return; }
    const got = itemsOf(lane, cmd.id);
    if (!got) { told(false, "That conversation was not found on this computer."); return; }
    if (!copy && lane.created?.engine.sessionId === cmd.id && lane.running) { told(false, "Wait for the current reply to finish before moving this conversation."); return; }
    const title = lane.meta.read().titles[cmd.id] ?? titleOf(got.items);
    const parts: { k: "user" | "assistant" | "tool"; text: string }[][] = [[]];
    let size = 0;
    for (const item of got.items) {
      if (parts.at(-1)!.length >= 100 || (size > 200_000 && parts.at(-1)!.length)) { parts.push([]); size = 0; }
      parts.at(-1)!.push({ k: item.k, text: item.text.slice(0, 4000) });
      size += item.text.length;
    }
    await connectThisComputer(io.fetch, account, keyFile).catch((error: unknown) => noted("this computer could not be connected to the account before sending", error));
    const sent = await talkToComputer({
      url: relayAddress(), computer: found.id, identity: () => computerIdentity(keyFile), timeoutMs: hubOptions.transferMs ?? 30_000,
      send: parts.map((items, part) => ({ cmd: "receive", id: cmd.id, title, ...(got.project ? { project: got.project } : {}), updated: Date.now(), part, parts: parts.length, items, ...(lane.kind === "chat" ? { kind: "chat" } : {}) })),
      until: (e) => (e.ev === "received" && e.id === cmd.id ? { ok: e.ok === true, ...(typeof e.msg === "string" ? { msg: e.msg } : {}) } : undefined),
    });
    if (!sent.ok) {
      told(false, sent.msg === "not-allowed" ? `${found.name} did not allow it.` : sent.msg === "no-answer" ? `${found.name} did not answer in time.` : sent.msg === "unreachable" ? `${found.name} is not reachable.` : `${found.name} could not save it: ${sent.msg ?? "unknown"}.`);
      return;
    }
    if (!copy) { dropLocal(lane, cmd.id); relistAll(); }
    told(true);
  };

  const arriving = new Map<string, { parts: ({ k: "user" | "assistant" | "tool"; text: string }[] | undefined)[]; at: number; title: string; project?: string; updated: number }>();
  const receive = (lane: Lane, cmd: Extract<Command, { cmd: "receive" }>): void => {
    const said = (ok: boolean, msg?: string): void => { say(lane, { ev: "received", id: cmd.id, ok, ...(msg ? { msg } : {}) }); };
    const now = Date.now();
    for (const [k, v] of arriving) if (now - v.at > ARRIVAL_LASTS_MS) arriving.delete(k);
    const key = `${lane.kind}:${cmd.id}`;
    if (!arriving.has(key) && arriving.size >= 4) { said(false, "busy with other conversations"); return; }
    const entry = arriving.get(key) ?? { parts: Array.from({ length: cmd.parts }, () => undefined), at: now, title: cmd.title, ...(cmd.project ? { project: cmd.project } : {}), updated: cmd.updated };
    if (entry.parts.length !== cmd.parts) { arriving.delete(key); said(false, "the parts do not fit together"); return; }
    entry.parts[cmd.part] = cmd.items;
    entry.at = now;
    arriving.set(key, entry);
    if (entry.parts.some((p) => !p)) return;
    arriving.delete(key);
    const items = entry.parts.flat() as { k: "user" | "assistant" | "tool"; text: string }[];
    if (items.length > MOST_HISTORY_ITEMS || !items.length) { said(false, "that conversation is empty or too long"); return; }
    const store = new FileSessionStore(lane.storeDir);
    if (!store.load(cmd.id) && !lane.journal.items(cmd.id)) {
      try { store.save(cmd.id, messagesOf(items)); } catch { said(false, "it could not be saved"); return; }
      lane.journal.write(cmd.id, items, entry.project);
      if (entry.title !== titleOf(items)) keepTitle(lane, cmd.id, entry.title.slice(0, 80));
      indexed(() => { searchIndexOf(lane)?.put(cmd.id, entry.title, entry.updated, items); });
    }
    relistAll();
    said(true);
  };

  const scheduleItems = (): ScheduleInfo[] => schedules.list().map((j): ScheduleInfo => {
    const next = nextDue(j, Date.now());
    const kind: SessionKind = j.kind === "chat" ? "chat" : "agent";
    return { id: j.id, title: j.title ?? (j.prompt.length > 60 ? `${j.prompt.slice(0, 59)}…` : j.prompt), prompt: j.prompt, cron: timingText(j), when: whenOf(j), ...(j.tz ? { tz: j.tz } : {}), ...(next ? { next } : {}), ...(j.lastRun ? { last: j.lastRun } : {}), ...(j.lastCode !== undefined ? { lastCode: j.lastCode } : {}), enabled: !j.disabled, ...(kind === "agent" ? { folder: { id: folderId(j.cwd), name: basename(j.cwd) || j.cwd } } : {}), kind, mode: j.mode, ...(runner.running(j.id) ? { running: true as const } : {}), ...(j.runs?.[0]?.unknown ? { lastUnknown: true as const } : {}), ...(j.missed ? { missed: j.missed } : {}), ...(j.off ? { off: j.off } : {}) };
  });
  const NO_COMPUTER: ComputerState = { on: false, step: "unavailable", permissions: [], reason: "Computer use needs the desktop app." };
  const computerPort = hubOptions.computer?.(() => { void tellComputer(); }) ?? wired?.port;
  const tellComputer = async (lane: Lane = main): Promise<void> => {
    const state = await (computerPort?.state() ?? Promise.resolve(NO_COMPUTER)).catch((): ComputerState => ({ ...NO_COMPUTER, reason: "The screen helper did not answer." }));
    say(lane, { ev: "computer.state", ...state, ...(state.on && !state.control ? { control: "agent" as const } : {}) });
  };
  const listSchedules = (): void => {
    scheduleWatch.hold(schedules.list().flatMap((job) => (job.off ? [] : job.origins ?? [])));
    say(main, { ev: "schedules", items: scheduleItems() });
  };
  const tellSchedules = (): void => { orSaid(main, listSchedules); };
  const scheduleWatch = new OriginWatch(originBook, () => tellSchedules());
  const refreshModels = async (): Promise<void> => {
    const account = options.sandboxed ? undefined : signedIn();
    if (!account) return;
    const file = hostedModelsPath(io.env);
    const got = await refreshHosted(io.fetch, account, file);
    if (got.signedOut) say(main, { ev: "notice", msg: got.signedOut });
    if (got.changed && signedIn()?.token === account.token) pushModels();
  };
  void refreshModels();

  const jobFolder = (id: string | undefined): string | undefined => (id === undefined ? resolve(main.options.cwd ?? process.cwd()) : folderBook.resolve(id, resolve(main.options.cwd ?? process.cwd()), namedFolders()));
  const runAskerOf = (reply: (text: string) => void, atThisComputer: boolean): RunAsker => {
    const told = (event: EngineEvent): void => { reply(JSON.stringify(encoder.stamp(event))); };
    return {
      answer: (refused, started) => { told({ ev: "schedule.answer", ok: refused === undefined, running: runner.runningNow(), ...(started ? { started } : {}), ...(refused === undefined ? {} : { msg: refused }) }); },
      ended: (run) => { if (atThisComputer) told({ ev: "schedule.ended", id: run.job.id, code: run.code, text: run.text, ...(run.file ? { file: run.file } : {}), ...(run.notKept ? { notKept: { path: run.notKept.path, reason: run.notKept.message } } : {}) }); },
    };
  };
  const schedule = (lane: Lane, cmd: ScheduleCommand, startedFor: readonly string[], asker: RunAsker): Promise<unknown> | undefined => {
    const fail = (msg: string): void => { say(lane, { ev: "error", msg }); };
    if (cmd.cmd === "schedules") { listSchedules(); return; }
    if (cmd.cmd === "schedule.add") {
      const chat = cmd.kind === "chat";
      const cwd = chat ? resolve(chatFilesDir(io.env)) : jobFolder(cmd.folder);
      if (!cwd) { fail("That folder is not offered by this computer."); return; }
      const made = schedules.add({ ...(cmd.when ? fieldsOf(cmd.when) : { cron: cmd.cron }), ...(cmd.tz ? { tz: cmd.tz } : {}), prompt: cmd.prompt, cwd, ...(cmd.mode ? { mode: cmd.mode } : {}), ...(cmd.title ? { title: cmd.title } : {}), ...(chat ? { kind: "chat" as const } : {}) }, Date.now(), startedFor);
      if (typeof made === "string") { fail(`The task was not saved: ${made}.`); return; }
      listSchedules();
      return;
    }
    if (cmd.cmd === "schedule.remove") { if (!schedules.remove(cmd.id)) { fail("That task was not found."); return; } listSchedules(); return; }
    if (cmd.cmd === "schedule.runs") {
      const job = schedules.list().find((j) => j.id === cmd.id);
      if (!job) { fail("That task was not found."); return; }
      say(lane, { ev: "schedule.runs", id: job.id, runs: runInfos(job, cmd.limit ?? 10) });
      return;
    }
    if (cmd.cmd === "schedule.due") {
      const before = new Set(runner.runningNow());
      const { refused, runs } = runner.startDue();
      asker.answer(refused.length ? refused.map((e) => e.message).join(" ") : undefined, runner.runningNow().filter((id) => !before.has(id)));
      return Promise.all(runs.map((run) => run.then((ended) => { asker.ended(ended); })));
    }
    if (cmd.cmd === "schedule.cancel") {
      const refused = runner.cancel(cmd.id) ? undefined : "That job is not running here.";
      if (refused) fail(refused);
      asker.answer(refused);
      return;
    }
    if (cmd.cmd === "schedule.run") {
      const job = schedules.list().find((j) => j.id === cmd.id);
      const started = job && runner.start(job, undefined, startedFor);
      if (!started) {
        const why = job ? "That task is already running." : "That task was not found.";
        fail(why);
        asker.answer(why);
        return;
      }
      asker.answer(undefined, [cmd.id]);
      return started.then((run) => { asker.ended(run); });
    }
    let cwd: string | undefined;
    if (cmd.folder !== undefined) { cwd = jobFolder(cmd.folder); if (!cwd) { fail("That folder is not offered by this computer."); return; } }
    const changed = schedules.update(cmd.id, { ...(cmd.title !== undefined ? { title: cmd.title } : {}), ...(cmd.when ? fieldsOf(cmd.when) : cmd.cron !== undefined ? { cron: cmd.cron } : {}), ...(cmd.tz ? { tz: cmd.tz } : {}), ...(cmd.prompt !== undefined ? { prompt: cmd.prompt } : {}), ...(cmd.mode ? { mode: cmd.mode } : {}), ...(cwd ? { cwd } : {}), ...(cmd.enabled !== undefined ? { enabled: cmd.enabled } : {}) }, Date.now(), startedFor);
    if (typeof changed === "string") { fail(`The task was not changed: ${changed}.`); return; }
    listSchedules();
  };

  const pluginState = new PluginState(pluginStatePath(io.env));
  const toolUsage = new ToolUsage(toolUsagePath(io.env));
  const drafts = new DraftStore(draftsPath(io.env));
  const terminalState = new TerminalState(terminalStatePath(io.env));
  const sandboxState = new SandboxState(sandboxStatePath(io.env));
  const sandboxConfig = () => { const f = loadConfig(configPath(io.env, options.config), io.env); return f.ok ? f.value?.sandbox : undefined; };
  const terminalConfig = () => { const f = loadConfig(configPath(io.env, options.config), io.env); return f.ok ? f.value?.terminal : undefined; };
  const toolSetups = new Map<string, (lane: Lane, mode?: PermMode) => void>();
  const mediaHere = (): ReturnType<typeof mediaFor> => {
    const path = configPath(io.env, options.config), file = loadConfig(path, io.env);
    const value = file.ok ? file.value : null, model = resolved(undefined, value, io.env, path);
    return mediaFor(io.env, value?.media, { ...(options.config ? { config: options.config } : {}), ...(options.sandboxed ? { sandboxed: true } : {}), ...(value?.webProxy ? { webProxy: value.webProxy } : {}) }, model.ok ? visionFor(value, model.value, io.env, path, localVision) : undefined);
  };
  let mediaSeen: { media: ReturnType<typeof mediaFor>; at: number } | undefined;
  const media = (): ReturnType<typeof mediaFor> => {
    const stale = !mediaSeen || Date.now() - mediaSeen.at > 60_000;
    if (stale) { mediaSeen = { media: mediaHere(), at: Date.now() }; void mediaSeen.media.refresh().then(() => { for (const l of lanes.values()) tellTools(l); }); }
    return mediaSeen!.media;
  };
  const mediaSetup = mediaSetups({
    io, inCloud: () => runsInCloud(main.options, io.env), configFile: () => configPath(io.env, options.config),
    ...(hubOptions.probe ? { probe: hubOptions.probe } : {}),
    tell: (e) => { say(main, e); },
    changed: () => { mediaSeen = undefined; for (const l of lanes.values()) tellTools(l); },
  });
  for (const id of mediaSetup.ids) toolSetups.set(id, (_lane, mode) => { mediaSetup.start(id, mode); });
  if (wired) toolSetups.set("computer", (lane) => { void wired.setup((e) => { say(lane, e); });});
  toolSetups.set("browser", (lane) => { say(lane, findChrome(io.env) ? { ev: "tool.setup", id: "browser", state: "done" } : { ev: "tool.setup", id: "browser", state: "unavailable", error: "No browser was found on this computer." }); });
  const toolAvailability: Availability = (row) => (row.id === "browser" && !findChrome(io.env) ? "needs-setup" : row.id === "computer-use" && wired && (wired.port.step === "install" || wired.port.step === "permissions") ? "needs-setup" : ROW_NEED[row.id] && !media().has(ROW_NEED[row.id]!) ? "needs-setup" : undefined);
  const listAllTools = (lane: Lane): void => { const items = listTools(pluginState, toolUsage); say(lane, { ev: "tools", items, sets: listSets(items), entries: listEntries(pluginState, toolUsage, undefined, toolAvailability, new Set(toolSetups.keys())), categories: CATEGORIES.map((c) => ({ ...c })), backends: listBackends(terminalState, terminalConfig()), sandbox: sandboxInfo(sandboxSetting(sandboxState, sandboxConfig())) }); };
  const tellTools = (lane: Lane): void => { orSaid(lane, () => { listAllTools(lane); }); };
  const pluginItems = () => {
    const file = configPath(io.env, options.config), cwd = resolve(main.options.cwd ?? process.cwd()), f = loadConfig(file, io.env);
    const places = pluginPlaces(file);
    const trust = new SkillTrust(skillTrustPath(io.env));
    return listPlugins(pluginState, f.ok ? f.value : null, join(dirname(file), "skills"), cwd, { packs: readPacks(dirname(file), places.lock, cwd), trust, lock: places.lock });
  };
  const tellProviders = (): void => {
    const file = loadConfig(configPath(io.env, main.options.config));
    const items = reportOf(PROVIDERS, file.ok ? (file.value?.providers ?? {}) : {});
    for (const e of PROVIDERS) {
      if (!e.adc) continue;
      const credential = "file" in findCredentialFile(e.adc, io.env);
      const at = items.findIndex((i) => i.id === e.id);
      if (at >= 0) items[at] = { ...items[at]!, credential }; else items.push({ id: e.id, key: false, credential });
    }
    say(main, { ev: "providers", items });
  };
  const accountsPage = accounts({
    io,
    inCloud: () => runsInCloud(main.options, io.env),
    account: signedIn,
    tell: (e) => say(main, e),
    models: { save: (name, entry) => { saveModel(configPath(io.env, main.options.config), name, entry); }, remove: (name) => { removeModel(configPath(io.env, main.options.config), name); }, entries: () => { const path = configPath(io.env, main.options.config), file = loadConfig(path, io.env); const value = file.ok ? file.value : null; return { models: value?.models ?? {}, inUse: main.options.model ?? value?.default }; } },
    session: {
      paths: () => ({ account: accountPath(io.env, options.config), models: hostedModelsPath(io.env), log: (line: string) => { io.stderr.write(`${line}\n`); }, ...(hubOptions.onSignedIn ? { onSignedIn: hubOptions.onSignedIn } : {}), ...(hubOptions.onSignOut ? { onSignOut: hubOptions.onSignOut } : {}) }),
      server: () => io.env.NAVVIED_SERVER ?? DEFAULT_SERVER,
      label: () => computerName(),
      changed: () => { pushModels(); },
    },
  });
  const mcpSignins = mcpSignin({
    inCloud: () => runsInCloud(main.options, io.env),
    tell: (e) => say(main, e),
    servers: () => { const f = loadConfig(configPath(io.env, main.options.config), io.env); return f.ok ? (f.value?.mcp ?? {}) : {}; },
    store: new OAuthStore(mcpAuthPath(io.env, main.options.config)),
  });
  const local = localModels({
    io,
    startServer: servers?.start,
    ...(hubOptions.probe ? { probe: hubOptions.probe } : {}),
    inCloud: () => runsInCloud(main.options, io.env),
    hubToken: () => { const f = loadConfig(configPath(io.env, main.options.config)); return f.ok ? f.value?.providers?.[MODEL_HUB.tokenProvider]?.key : undefined; },
    tell: (e) => say(main, e),
    refused: (error) => { sayRefused(main, error); },
    models: {
      add: (name, entry) => { saveModel(configPath(io.env, main.options.config), name, entry); pushModels(); },
      refresh: () => { pushModels(); },
    },
  });
  runningLocal = local.running;
  if (hubOptions.engine) queueMicrotask(() => { runner.keepTime(); });
  const tellEndpoints = (): void => {
    const file = loadConfig(configPath(io.env, main.options.config));
    say(main, { ev: "endpoints", items: reportEndpoints(file.ok ? file.value?.endpoints : undefined) });
  };
  const tellPlugins = (): void => { say(main, { ev: "plugins", items: pluginItems() }); };
  const review = (): Review => {
    const file = configPath(io.env, options.config), cwd = resolve(main.options.cwd ?? process.cwd()), trust = new SkillTrust(skillTrustPath(io.env));
    return {
      memory: memoryPathsFor(cwd, file),
      book: new SkillBook({ user: join(dirname(file), "skills"), project: join(cwd, ".navvied", "skills"), ledger: skillLedgerPath(io.env) }, Date.now, (s) => trust.answer(s, true)),
      trust,
      skills: () => loadSkills({ user: join(dirname(file), "skills"), project: projectSkillDirs(cwd) }),
      packs: () => readPacks(dirname(file), pluginPlaces(file).lock, cwd),
    };
  };

  const logFailure = (error: unknown): string => reportedFailure(error, "a command could not be carried out", (line) => { io.stderr.write(line); });
  const devicesEvent = (from: Client | undefined, extra: { without?: string; failed?: string } = {}): string =>
    JSON.stringify({ ev: "devices", items: listedFor((devices?.list() ?? []).filter((d) => d.id !== extra.without), from?.grant?.id), ...(extra.failed ? { failed: extra.failed } : {}) });
  const answerDevices = async (cmd: Extract<Command, { cmd: "devices" | "devices.remove" }>, reply: (text: string) => void, from?: Client): Promise<void> => {
    const answer = (extra?: { without?: string; failed?: string }): unknown => (from ? from.send(devicesEvent(from, extra)) : reply(devicesEvent(from, extra)));
    if (cmd.cmd === "devices") { answer(); return; }
    if (!devices || !mayRemove(cmd.id) || !devices.list().some((d) => d.id === cmd.id)) { answer({ failed: cmd.id }); return; }
    const itself = from?.grant?.id === cmd.id;
    if (itself) await answer({ without: cmd.id });
    try { devices.remove(cmd.id); } catch (error) { answer({ failed: cmd.id }); throw error; }
    if (!itself) answer();
  };
  const atWork = (): boolean => runner.busy || asideSlots.size > 0 || [...lanes.values()].some((lane) => lane.created?.engine.busy);
  const stopWaits = new Set<{ stop(): void; timer: ReturnType<typeof setTimeout> }>();
  const stopOnceIdle = (): void => {
    if (!stopWaits.size || atWork()) return;
    for (const wait of stopWaits) { clearTimeout(wait.timer); wait.stop(); }
    stopWaits.clear();
  };
  const answerStop = (cmd: Extract<Command, { cmd: "engine.stop" }>, reply: (text: string) => void, from?: Client): void => {
    const end = hubOptions.stop;
    if (!end || (from && !isAtThisComputer(from))) { reply(JSON.stringify({ ev: "error", msg: "The engine can be stopped only on its own computer." })); return; }
    const stop = (): void => { reply(JSON.stringify({ ev: "engine.stopping" })); queueMicrotask(end); };
    if (!cmd.whenIdle || !atWork()) { stop(); return; }
    const busy = (): void => reply(JSON.stringify({ ev: "engine.busy" }));
    if (!cmd.waitSeconds) { busy(); return; }
    const wait = { stop, timer: setTimeout(() => { stopWaits.delete(wait); busy(); }, cmd.waitSeconds * 1000) };
    stopWaits.add(wait);
  };
  const standing = new Map<ComputerNoticeKind, string>();
  const deviceQuestions = new Map<string, { line: string; settle(choice: DeviceChoice): void }>();
  const tellOwners = (line: string): void => { for (const c of clients) if (isAtThisComputer(c)) c.send(line); };
  const askAboutDevice = (question: { origin: string; code: string }, over: AbortSignal): Promise<DeviceChoice> => new Promise((resolve) => {
    const id = randomUUID();
    const settle = (choice: DeviceChoice): void => {
      if (!deviceQuestions.delete(id)) return;
      over.removeEventListener("abort", refuse);
      tellOwners(JSON.stringify({ ev: "device.asked", id }));
      resolve(choice);
    };
    const refuse = (): void => settle("no");
    if (over.aborted) { resolve("no"); return; }
    const line = JSON.stringify({ ev: "device.asking", id, origin: question.origin, code: question.code });
    deviceQuestions.set(id, { line, settle });
    over.addEventListener("abort", refuse, { once: true });
    tellOwners(line);
  });
  const noticeLine = (kind: ComputerNoticeKind, said: string): string => JSON.stringify({ ev: "computer.notice", kind, said });
  const notify = (kind: ComputerNoticeKind, said: string): void => {
    if (STANDING_NOTICES.has(kind)) standing.set(kind, said);
    tellOwners(noticeLine(kind, said));
  };

  const serveDevices = (directory: DeviceDirectory): void => {
    forgetDevices?.();
    devices = directory;
    forgetDevices = directory.subscribe({
      changed: () => { for (const c of clients) tell(c, { line: devicesEvent(c), hereOnly: false }); },
      added: ({ id, name, via }) => { for (const c of clients) if (c.grant?.id !== id) tell(c, { line: JSON.stringify({ ev: "device.added", name, via, title: NEW_DEVICE_TITLE, said: newDeviceSaid({ name, via }) }), hereOnly: false }); },
    });
    pushModels();
  };

  const run = (text: string, send: (text: string) => void, from?: Client): void => {
    const req = requestIdOf(text);
    const reply = req === undefined ? send : (line: string): void => send(withRequestId(line, req));
    const told = (error: unknown): void => {
      if (!(error instanceof NotSaved)) {
        reply(JSON.stringify({ ev: "error", msg: `Something went wrong (reference ${logFailure(error)}).` }));
        return;
      }
      reply(JSON.stringify({ ev: "error", msg: !from || isAtThisComputer(from) ? `${error.message} (${error.path})` : error.message }));
    };
    try { carryOut(text, reply, from, told)?.catch(told); } catch (error) { told(error); }
  };

  const carryOut = (text: string, reply: (text: string) => void, from: Client | undefined, told: (error: unknown) => void): Promise<unknown> | undefined => {
    const parsed = parseCommand(text);
    if (!parsed.ok) { reply(JSON.stringify({ ev: "error", msg: `bad command: ${parsed.error}` })); return; }
    const word = parsed.value.cmd === "window" ? parsed.value.questions : parsed.value.cmd === "prompt" ? parsed.value.questions : undefined;
    if (from && word !== undefined && clients.has(from)) { if (word) answering.add(from); else answering.delete(from); }
    if (parsed.value.cmd === "window") return;
    if (from?.grant && !originBook.allows([from.grant.id])) return;
    if (from && !isAtThisComputer(from) && createsLastingAccess(parsed.value)) { reply(JSON.stringify({ ev: "error", msg: KEPT_HERE_SAID })); return; }
    if (parsed.value.cmd === "devices" || parsed.value.cmd === "devices.remove") { void answerDevices(parsed.value, reply, from).catch(told); return; }
    if (parsed.value.cmd === "engine.stop") { answerStop(parsed.value, reply, from); return; }
    if (parsed.value.cmd === "device.answer") {
      const waiting = deviceQuestions.get(parsed.value.id);
      if (!waiting) { reply(JSON.stringify({ ev: "error", msg: "This question is no longer open." })); return; }
      waiting.settle(parsed.value.choice);
      return;
    }
    if (parsed.value.cmd === "remote.link") {
      const port = hubOptions.linkPort;
      if (!port) { reply(JSON.stringify({ ev: "error", msg: "This engine makes no links." })); return; }
      void port.pair(parsed.value.label).then((made) => reply(JSON.stringify({ ev: "remote.link", ...made }))).catch(told);
      return;
    }
    const lane = laneFor(parsed.value.kind ?? primary);
    if (parsed.value.cmd === "load") {
      const id = parsed.value.id;
      const there = [...asideSlots].find((s) => s.lane === lane && s.id === id);
      if (there) { bringBack(lane, there); return; }
      if (lane.running && !putAside(lane)) return;
    }
    if (parsed.value.cmd === "new" && lane.running && !putAside(lane)) return;
    const now = parsed.value.cmd === "new" && !lane.created ? undefined : connect(lane);
    if (parsed.value.cmd === "sessions") {
      const archived = parsed.value.archived === true;
      say(lane, { ev: "sessions", items: listSessions(lane, archived) });
      return refreshRemote().then((changed) => { if (changed) tellSessions(lane, archived); announceImportable(); });
    }
    if (parsed.value.cmd === "import") { if (!signedIn()) { say(lane, { ev: "error", msg: "Sign in to bring conversations from the cloud." }); return; } return importHosted(parsed.value.ids); }
    if (parsed.value.cmd === "move" || parsed.value.cmd === "copy") return transfer(lane, parsed.value);
    if (isScheduleCommand(parsed.value)) return schedule(lane, parsed.value, from?.grant ? [from.grant.id] : [], runAskerOf(reply, !from || isAtThisComputer(from)));
    const page = pageCommand(parsed.value, { env: io.env, config: configPath(io.env, options.config), memory: () => memoryPathsFor(resolve(main.options.cwd ?? process.cwd()), configPath(io.env, options.config)), shelf, inCloud: () => runsInCloud(main.options, io.env), plugins: () => ({ ev: "plugins", items: pluginItems() }), today: () => new Date().toISOString().slice(0, 10), fetch: io.fetch });
    if (page) {
      const answer = (a: { say: EngineEvent[]; reply: EngineEvent[] }): void => { for (const e of a.say) say(lane, e); for (const e of a.reply) reply(JSON.stringify(encoder.stamp(e))); };
      if ("then" in page) return page.then(answer);
      answer(page);
      return;
    }
    if (parsed.value.cmd === "artifacts") { say(lane, { ev: "artifacts", items: lane.artifacts.list(parsed.value.id) }); return; }
    if (parsed.value.cmd === "artifact.read") {
      const got = lane.artifacts.read(parsed.value.id);
      if ("error" in got) { say(lane, { ev: "error", msg: got.error }); return; }
      say(lane, { ev: "artifact", id: got.info.id, name: got.info.name, mime: got.info.mime, bytes: got.info.bytes, ...(got.text !== undefined ? { text: got.text } : {}), ...(got.data !== undefined ? { data: got.data } : {}), ...(got.truncated ? { truncated: true as const } : {}) });
      return;
    }
    if (parsed.value.cmd === "plugins") { tellPlugins(); return; }
    if (parsed.value.cmd === "memory.pending") { const r = review(), c = parsed.value; for (const e of c.action && c.id ? answerMemory(r, c.action, c.id, new Date().toISOString().slice(0, 10)) : [memoryPending(r)]) say(lane, e); return; }
    if (parsed.value.cmd === "skill.review") { const r = review(), c = parsed.value; for (const e of c.id && c.accept !== undefined ? answerSkill(r, c.id, c.accept) : [skillReview(r)]) say(lane, e); return; }
    if (parsed.value.cmd === "skill.rollback") { for (const e of rollbackSkill(review(), parsed.value.id)) say(lane, e); return; }
    if (parsed.value.cmd === "providers") { tellProviders(); return; }
    if (local.command(parsed.value)) return;
    if (accountsPage.command(parsed.value)) return;
    if (mcpSignins.command(parsed.value)) return;
    if (parsed.value.cmd === "endpoints" || parsed.value.cmd === "endpoint.save" || parsed.value.cmd === "endpoint.remove" || parsed.value.cmd === "endpoint.models") {
      const cmd = parsed.value;
      const path = configPath(io.env, main.options.config);
      const file = loadConfig(path);
      const fail = (msg: string): void => { say(lane, { ev: "error", msg }); };
      if (!file.ok) { fail(file.error); return; }
      if (cmd.cmd === "endpoints") { tellEndpoints(); return; }
      if (main.options.sandboxed || file.value?.webProxy) { fail(ONLY_ON_A_COMPUTER); return; }
      const known = file.value?.endpoints ?? {};
      const headersFor = (key: string | undefined) => (api: EndpointRecord["api"]): Record<string, string> => authHeaders(api, key);
      const lookup = async (baseUrl: string, api: "auto" | EndpointRecord["api"], key: string | undefined): Promise<{ api: EndpointRecord["api"]; items: { id: string; window?: number }[] } | { error: string }> => {
        if (api === "auto") {
          const found = await detectApi(io.fetch, baseUrl, headersFor(key), API_STYLES);
          return "error" in found ? found : lookup(baseUrl, found.api, key);
        }
        const got = await askModels(io.fetch, { baseUrl, api, headers: authHeaders(api, key), machine: () => readMachine(realProbe(io.system), localDir(io.env)) });
        return "error" in got ? got : { api, items: got.items };
      };
      if (cmd.cmd === "endpoint.models") {
        const saved = "id" in cmd ? known[cmd.id] : undefined;
        if ("id" in cmd && !saved) { fail("That endpoint is not there."); return; }
        const asked = saved ? { baseUrl: saved.baseUrl, api: saved.api, key: saved.key } : { baseUrl: (cmd as { baseUrl: string }).baseUrl, api: (cmd as { api: "auto" | EndpointRecord["api"] }).api, key: (cmd as { key?: string }).key };
        return lookup(asked.baseUrl, asked.api, asked.key).then((got) => say(lane, "error" in got ? { ev: "error", msg: got.error } : { ev: "endpoint.models", api: got.api, items: got.items }));
      }
      if (cmd.cmd === "endpoint.remove") {
        if (!known[cmd.id]) { fail("That endpoint is not there."); return; }
        const written = saveEndpoint(path, cmd.id, undefined);
        if (!written.ok) { fail(written.error); return; }
        tellEndpoints();
        pushModels();
        return;
      }
      const id = cmd.id ?? newEndpointId(cmd.name, Object.keys(known));
      const key = cmd.key === undefined ? known[id]?.key : cmd.key === "" ? undefined : cmd.key;
      const keep = (api: EndpointRecord["api"]): void => {
        const written = saveEndpoint(path, id, { name: cmd.name, baseUrl: cmd.baseUrl, api, ...(key ? { key } : {}), models: cmd.models });
        if (!written.ok) { fail(written.error); return; }
        tellEndpoints();
        pushModels();
      };
      if (cmd.api !== "auto") { keep(cmd.api); return; }
      return detectApi(io.fetch, cmd.baseUrl, headersFor(key), API_STYLES).then((got) => { if ("error" in got) fail(got.error); else keep(got.api); });
    }
    if (parsed.value.cmd === "provider.save" || parsed.value.cmd === "provider.remove" || parsed.value.cmd === "provider.models" || parsed.value.cmd === "provider.use") {
      const cmd = parsed.value;
      const path = configPath(io.env, main.options.config);
      const file = loadConfig(path);
      const fail = (msg: string): void => { say(lane, { ev: "error", msg }); };
      const entry = PROVIDERS.find((p) => p.id === cmd.id);
      if (!file.ok) { fail(file.error); return; }
      if (main.options.sandboxed || file.value?.webProxy) { fail(ONLY_ON_A_COMPUTER); return; }
      if (!entry) { fail("That provider is not known."); return; }
      const before = file.value?.providers?.[entry.id];
      if (cmd.cmd === "provider.save" || cmd.cmd === "provider.remove") {
        const next = cmd.cmd === "provider.remove" ? { saved: undefined } : mergeSaved(entry, before, cmd);
        if ("error" in next) { fail(next.error); return; }
        const commit = (): boolean => {
          const written = saveProvider(path, entry.id, next.saved);
          if (!written.ok) { fail(written.error); return false; }
          tellProviders();
          return true;
        };
        const where = next.saved && cmd.cmd === "provider.save" && cmd.key !== undefined && !entry.adc ? baseOf(entry, next.saved) : undefined;
        if (!where || !("base" in where) || !next.saved) { commit(); return; }
        const tried = next.saved;
        const headers = { ...(entry.keyHeader ? {} : authHeaders(entry.api, tried.key)), ...headersOf(entry, tried) };
        return listModels(entry, where.base, headers, io.fetch).then((got) => {
          if ("error" in got && got.kind === "refused") { fail(got.error); return; }
          if (commit() && "error" in got && got.kind === "failed") say(lane, { ev: "notice", msg: `${got.error} The key is saved, but it was not checked.` });
        });
      }
      const saved = before ?? {};
      const where = baseOf(entry, saved);
      if ("missing" in where) { fail(`Add ${where.missing} for ${entry.name} first.`); return; }
      if (!saved.key && !entry.keyOptional && !entry.adc) { fail(`Add a key for ${entry.name} first.`); return; }
      const headers = { ...(entry.keyHeader ? {} : authHeaders(entry.api, saved.key)), ...headersOf(entry, saved) };
      if (cmd.cmd === "provider.models") {
        if (entry.adc) { fail(`${entry.name} has no list of models here: give the name of the model.`); return; }
        return listModels(entry, where.base, headers, io.fetch).then((got) => say(lane, "error" in got ? { ev: "error", msg: got.error } : { ev: "provider.models", id: entry.id, models: got.models.map((m) => m.id), ...(got.skipped.length ? { skipped: got.skipped } : {}) }));
      }
      const use = (route?: ListedRoute): Promise<void> | undefined => {
        let credential: string | undefined;
        if (entry.adc) {
          const found = findCredentialFile(entry.adc, io.env);
          if ("error" in found) { fail(found.error); return; }
          const usable = checkCredentialFile(found.file);
          if ("error" in usable) { fail(usable.error); return; }
          credential = found.file;
        }
        const session = entry.sessionHeader ? randomUUID() : undefined;
        const made = modelEntryOf(entry, saved, cmd.model, route, session, credential);
        if ("missing" in made) { fail(`Add ${made.missing} for ${entry.name} first.`); return; }
        const name = entryName(entry, cmd.model);
        const written = saveModel(path, name, { provider: entry.id, model: cmd.model, ...(route ? { route } : {}), ...(session ? { session } : {}), ...(credential ? { credential } : {}), window: 128_000, display: { name: cmd.model, brand: entry.name } });
        if (!written.ok) { fail(written.error); return; }
        pushModels();
        return switchModel(lane, name);
      };
      if (!entry.routes) return use();
      return listModels(entry, where.base, headers, io.fetch).then((got) => {
        if ("error" in got) { fail(got.error); return; }
        const listed = got.models.find((m) => m.id === cmd.model);
        if (listed) return use(listed.route);
        const left = got.skipped.find((m) => m.id === cmd.model);
        fail(left ? `${cmd.model}: ${left.reason}.` : `${entry.name} does not list ${cmd.model}.`);
        return;
      });
    }
    if (parsed.value.cmd === "drafts") { reply(JSON.stringify(encoder.stamp({ ev: "drafts", items: drafts.list() }))); return; }
    if (parsed.value.cmd === "draft") {
      drafts.set(parsed.value.key, parsed.value.text);
      orSaid(lane, () => broadcast({ line: JSON.stringify(encoder.stamp({ ev: "drafts", items: drafts.list() })), hereOnly: false }));
      return;
    }
    if (parsed.value.cmd === "tools") { listAllTools(lane); return; }
    if (parsed.value.cmd === "computer.state") return tellComputer(lane);
    if (parsed.value.cmd === "computer.permission" || parsed.value.cmd === "computer.on") {
      const cmd = parsed.value;
      if (!computerPort) return tellComputer(lane);
      return (cmd.cmd === "computer.on" ? computerPort.turn(cmd.on) : computerPort.request(cmd.id)).catch((error: unknown) => { logFailure(error); say(lane, { ev: "error", msg: "The screen helper did not answer." }); }).finally(() => tellComputer());
    }
    if (parsed.value.cmd === "computer.takeover" || parsed.value.cmd === "computer.giveback") {
      const who = parsed.value.cmd === "computer.takeover" ? "person" : "agent";
      const port = computerPort;
      if (!port?.control) { say(lane, { ev: "error", msg: "Computer use cannot be taken over from here." }); return tellComputer(lane); }
      return port.state().then(async (state) => { if (!state.on) say(lane, { ev: "error", msg: "Computer use is off." }); else await port.control!(who); }).catch((error: unknown) => { logFailure(error); say(lane, { ev: "error", msg: "The screen helper did not answer." }); }).finally(() => tellComputer());
    }
    if (parsed.value.cmd === "tool.setup") {
      const start = toolSetups.get(parsed.value.id);
      if (!start) { say(lane, { ev: "error", msg: "That tool has nothing to set up." }); return; }
      start(lane, parsed.value.mode);
      return;
    }
    if (parsed.value.cmd === "tool.setup.approve") { mediaSetup.approve(parsed.value.id); return; }
    if (parsed.value.cmd === "tool.setup.cancel") { mediaSetup.cancel(parsed.value.id); return; }
    if (parsed.value.cmd === "tool.toggle") {
      const { name, enabled } = parsed.value;
      const items = listTools(pluginState, toolUsage);
      const row = resolveRow(name);
      const rows = row ? [row] : (listSets(items).find((x) => x.id === name)?.tools ?? []).flatMap((n) => rowOf(n) ?? []).filter((r, i, all) => all.indexOf(r) === i);
      if (!rows.length) { say(lane, { ev: "error", msg: "That tool is not one of the agent's." }); return; }
      for (const r of rows) switchRow(pluginState, r, enabled);
      listAllTools(lane);
      return;
    }
    if (parsed.value.cmd === "terminal.use") {
      const id = parsed.value.backend;
      const wanted = listBackends(terminalState, terminalConfig()).find((b) => b.id === id);
      if (!wanted?.ready) { say(lane, { ev: "error", msg: wanted?.hint ?? "That place is not available." }); return; }
      terminalState.set(wanted.id);
      listAllTools(lane);
      return;
    }
    if (parsed.value.cmd === "sandbox.use") {
      sandboxState.set({ ...(parsed.value.on !== undefined ? { on: parsed.value.on } : {}), ...(parsed.value.network !== undefined ? { network: parsed.value.network } : {}) });
      listAllTools(lane);
      return;
    }
    if (parsed.value.cmd === "plugin.toggle") {
      const id = parsed.value.id;
      if (!pluginItems().some((p) => p.id === id)) { say(lane, { ev: "error", msg: "That is not installed on this computer." }); return; }
      pluginState.set(id, parsed.value.enabled);
      tellPlugins();
      return;
    }
    if (parsed.value.cmd === "receive") { receive(lane, parsed.value); return; }
    if (parsed.value.cmd === "new" || parsed.value.cmd === "rename" || parsed.value.cmd === "remove" || parsed.value.cmd === "pin" || parsed.value.cmd === "archive" || parsed.value.cmd === "mark") { manage(lane, parsed.value); return; }
    if (parsed.value.cmd === "fork") return fork(lane, parsed.value.id);
    if (parsed.value.cmd === "search") { search(lane, parsed.value.query, parsed.value.limit ?? 10, parsed.value.includeArchived === true); return; }
    if (parsed.value.cmd === "load") { const id = parsed.value.id; orSaid(lane, () => { if (lane.meta.read().unread.includes(id)) lane.meta.mark((m) => { m.unread = m.unread.filter((x) => x !== id); }); }); }
    if (parsed.value.cmd === "load" && now?.program) { openProgramSession(lane, parsed.value.id); return; }
    if (parsed.value.cmd === "load" && now) { const id = parsed.value.id; return adoptWatched(lane, id).then(() => { lane.created?.engine.handle({ cmd: "load", id }); }); }
    if (parsed.value.cmd === "model" && now && lane.engineModels && !lane.engineModels.has(parsed.value.id)) return switchModel(lane, parsed.value.id);
    if (now) now.engine.handle(parsed.value, from?.grant?.id);
    else if (parsed.value.cmd === "prompt") { say(lane, { ev: "error", msg: noModel(lane) }); say(lane, { ev: "done", stop: "error" }); }
  };

  const hub: Hub = {
    serveDevices,
    notify,
    noticeOver(kind) { standing.delete(kind); },
    askAboutDevice,
    serveLink(port) { hubOptions.linkPort = port; },
    programTools,
    attach(client, since, knownInstance) {
      client.send(JSON.stringify({ ev: "engine", instance }));
      const missedFrom = knownInstance === undefined || knownInstance === instance ? since : 0;
      if (missedFrom > 0) {
        for (const h of history) if (h.seq > missedFrom) tell(client, h);
      } else {
        const from = new Map<SessionKind, number>();
        history.forEach((h, i) => { if (h.starts) from.set(h.kind, i); });
        const abilities = new Map<SessionKind, number>();
        history.forEach((h, i) => { if (h.caps) abilities.set(h.kind, i); });
        for (const [kind, i] of abilities) if (i < (from.get(kind) ?? 0)) tell(client, history[i]!);
        history.forEach((h, i) => { if (i >= (from.get(h.kind) ?? 0)) tell(client, h); });
      }
      if (asideSlots.size) client.send(backgroundLine());
      client.send(JSON.stringify({ ev: "synced", windows: true, version: VERSION, running: [...lanes].filter(([, l]) => l.running).map(([k]) => k) }));
      clients.add(client);
      if (isAtThisComputer(client)) { for (const [kind, said] of standing) client.send(noticeLine(kind, said)); for (const { line } of deviceQuestions.values()) client.send(line); }
      if (client.questions) answering.add(client);
      return {
        command: (text) => run(text, (line) => { client.send(lineFor(client, line)); }, client),
        detach: () => { clients.delete(client); answering.delete(client); },
      };
    },
    command(text, reply) { run(text, reply); },
    connected: () => connect(main) !== undefined,
    created: () => main.created,
    error: () => main.error,
    refreshModels,
    cancel() { for (const lane of lanes.values()) lane.created?.engine.handle({ cmd: "cancel" }); for (const slot of asideSlots) slot.created?.engine.handle({ cmd: "cancel" }); },
    restart() {
      let result: { ok: true } | { ok: false; error: string } = { ok: true };
      for (const lane of lanes.values()) { if (lane !== main && !lane.created) continue; const again = restartLane(lane); if (lane === main) result = again; }
      return result;
    },
    info() {
      const now = connect(main);
      return { model: now?.modelName ?? null, cwd: now?.cwd ?? resolve(options.cwd ?? process.cwd()), session: now?.engine.sessionId ?? null };
    },
    async stop() {
      clearInterval(watching);
      await runner.close();
      await local.stop();
      await servers?.stop();
      for (const slot of asideSlots) { await slot.created?.engine.idle(); slot.created?.engine.close(); }
      asideSlots.clear();
      for (const lane of lanes.values()) { await lane.created?.engine.idle(); lane.created?.engine.close(); lane.conversations.close(); }
      scheduleWatch.release();
      forgetDevices?.();
    },
  };
  return hub;
}
