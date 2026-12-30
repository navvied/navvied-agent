import { AsyncLocalStorage } from "node:async_hooks";
import { FileWriters, flushed, STATE_WORDS, bunSpawn, homeFrom, projectRootOf } from "@navvied/engine";
import { A_DEVICE_MAY_KEEP, ACCOUNT_UNREACHED_SAID, EventEncoder, FROM_NOW, KEPT_HERE_SAID, NEW_DEVICE_TITLE, reordered, SHOWN_ONLY_HERE, createsLastingAccess, isModelStep, newDeviceSaid, parseCommand, partsToSend, requestIdOf, withRequestId, type AgentModelInfo, type Command, type ComputerNoticeKind, type EngineEvent, type HistoryItem, type PermMode, type PromptCommand, type ComputerPermissionId, type ComputerState, type ScheduleInfo, type SearchHit, type SessionInfo, type SessionKind, type DeviceChoice, type ExportFormat, type StoppedBy } from "@navvied/protocol";
import { historyOf, MediaShelf, type ComputerHelper } from "@navvied/engine";
import { memoryAt, pageCommand } from "../page-commands.ts";
import { laneChange, type MemoryAt } from "../page-memory.ts";
import { AGENTS_FOLDER, AgentDesk, PERSON_CALLER, TEAMS_FOLDER, carryOldAgents, offlineDesk, type Conversation, type RunningAgent } from "../agent-desk.ts";
import { AgentProfiles, TeamBook, type AgentControl, type AgentProfile } from "@navvied/engine";
import type { Options } from "../args.ts";
import { FileSessionStore, GO_ON, stateToCopy, OAuthStore, findChrome, SkillBook, forgetCheckpoints, loadSkills, type SessionState } from "@navvied/engine";
import { DEFAULT_MODEL, ToolDesk } from "@navvied/stream-engine";
import { createEngine, modelInfoOf, resolved, visionFor, type Colleague, type Created } from "../create.ts";
import { mediaFor, ROW_NEED } from "../media-setup.ts";
import { mediaSetups } from "../media-hub.ts";
import { ModelServers } from "../model-servers.ts";
import { checkTarget, handedOver, otherKind, transcriptOf } from "../handover.ts";
import { FolderBook, folderId } from "../folders.ts";
import { ScheduleStore, fieldsOf, nextDue, runInfos, timingText, whenOf, type Job } from "../schedules.ts";
import { JobRunner, type Finished, type RunTask } from "../schedule-run.ts";
import { runTask } from "../task-run.ts";
import { PluginState, listPlugins, pluginPlaces, readPacks, trustedSkillDirs } from "../plugins.ts";
import { TOOL_SHELL, TRUSTED_BY_YOU_ONLY, projectTrustFor } from "../project-trust.ts";
import { Comparisons, answerMemory, answerSkill, compareMemory, compareSkillChange, memoryPending, rollbackSkill, skillReview, stopMemoryComparing, stopSkillComparing, type Review } from "../review.ts";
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
import { API_STYLES, MODEL_HUB, PROVIDERS, authHeaders, type ImportPlace } from "../presets.ts";
import { exportConversation } from "../conversation-export.ts";
import { importSessions, importableSessions, type Keeper } from "../conversation-import.ts";
import { ONLY_ON_A_COMPUTER, baseOf, entryName, headersOf, listModels, mergeSaved, modelEntryOf, reportOf, type ListedRoute } from "../providers.ts";
import { refreshHosted } from "../hosted-refresh.ts";
import { keepSentFile } from "../sent-file.ts";
import { attachmentsDir, openTurnsDir, deskNotesPath, placesPath, stateDir, copiesDir, copiesPath, rememberBashPattern, accountPath, devicesPath, mcpAuthPath, hostedModelsPath, chatFilesDir, chatSessionsDir, configPath, computerKeyPath, foldersPath, localDir, loadConfig, runsInCloud, saveEndpoint, removeModel, saveModel, saveProvider, pluginStatePath, skillLedgerPath, userSkillsDir, terminalStatePath, sandboxStatePath, toolUsagePath, draftsPath, checkpointsDir, scheduledDir, schedulesPath, sessionsDir, personalFolder, type ResolvedModel } from "../config.ts";
import { SearchIndex } from "../search-index.ts";
import { DEFAULT_SERVER, readAccount, type Account } from "../account.ts";
import { DEFAULT_SITE } from "./web.ts";
import { whyOf } from "../why.ts";
import { deleteConversation, getConversation, listComputers, listConversations, type AccountComputer } from "../account-client.ts";
import { talkToComputer } from "../relay-client.ts";
import { AGENTS_ASK_MS, awayAgents } from "../away-agents.ts";
import { DeskBook } from "../desk-book.ts";
import { RelayWatch } from "../relay-watch.ts";
import { relayUrlFor } from "../computer.ts";
import { computerWire } from "../computer-use/wire.ts";
import { OpenTurns, type OpenTurn, type WaitingMessage, type WaitingMessages } from "../open-turns.ts";
import { SESSIONS_META_FILE, SessionMetaFile, removedAmong, type ChosenModel } from "../session-meta.ts";
import { CopyBook, projectOf as gitProjectOf, type Copy } from "../copies.ts";
import { AwayWindows, type ForwardModel, type Gate } from "../away.ts";
import { PlaceBook, configuredHosts } from "../places.ts";
import { askpassFile } from "../ssh-link.ts";
import { selfArgv } from "../create.ts";
import { computerName, connectThisComputer } from "../computer.ts";
import { computerIdentity, savedComputerId } from "../computer-identity.ts";
import { Conversations } from "../conversations.ts";
import { Journal, messagesOf, titleOf, withQids } from "../journal.ts";
import type { IO } from "../io.ts";
import { VERSION } from "../help.ts";
import { NotSaved, OriginWatch, holdNotes, onNotesChanged, onNotesTouched, touches, type NotesChange } from "@navvied/engine";
import { reportedFailure } from "../failed-request.ts";
import { DeviceStore, type Grant } from "../devices.ts";
import { leaveOutPlaces } from "../seen-elsewhere.ts";
import { listedFor, mayRemove, type DeviceDirectory } from "../device-list.ts";
import { basename, dirname, join, resolve } from "node:path";
import { statSync } from "node:fs";
import { AccountMemory } from "../account-memory.ts";
import { CloudMemory } from "../cloud-memory.ts";
import { randomUUID } from "node:crypto";
import { lastAnswer, turnFailure } from "../unattended.ts";

const CAME_FROM_ELSEWHERE: SessionState = { outsideSeen: true };

const HISTORY = 5000;
const ARRIVAL_LASTS_MS = 120_000;
const MOST_TURN_EVENTS = 3000;
const SESSIONS_PAGE = 50;
const EVERY_SESSION = { limit: Number.POSITIVE_INFINITY };
const MOST_HISTORY_ITEMS = 400;
const WATCH_MS = 1000;
const NAMES_PLACES = /"path":/;

export interface LinkPort { pair(label?: string): Promise<{ id: string; link: string; expiresInSeconds: number }> }

export type WebPort = (site: string | undefined) => { link: string; site: string } | { error: string };

export interface Client { send(text: string): unknown; questions?: true; leaves?: true; grant?: Grant; owner?: true; computer?: string; toolShell?: true }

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
  watchBackoffMs?: readonly number[];
  import?: boolean;
  onSignedIn?: (account: Account) => Promise<void>;
  onSignOut?: (account: Account) => Promise<void>;
  probe?: () => Probe;
  watch?: boolean;
  linkPort?: LinkPort;
  kept?: number;
}

export interface Hub {
  readonly programTools: ToolDesk;
  accountMemoryChanged(): void;
  attach(client: Client, since: number | typeof FROM_NOW, knownInstance?: string, open?: string): Attached;
  serveDevices(directory: DeviceDirectory): void;
  notify(kind: ComputerNoticeKind, said: string): void;
  askAboutDevice(question: { origin: string; code: string }, over: AbortSignal): Promise<DeviceChoice>;
  serveLink(port: LinkPort): void;
  serveWeb(port: WebPort): void;
  listening(address: string): void;
  askpass(token: string, prompt: string): Promise<string | undefined>;
  modelGate(token: string): Gate | undefined;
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

interface Kept {
  kind: SessionKind;
  storeDir: string;
  meta: SessionMetaFile;
  artifacts: ArtifactBook;
  conversations: Conversations;
}

interface Launch { by: Client; env: Record<string, string> }

interface Lane extends Kept {
  options: Options;
  notesShown?: true;
  launch?: Launch;
  endsWith?: Client;
  origins?: Set<string>;
  crashes?: number;
  fromPerson?: true;
  begun?: Promise<void>;
  findingItsFolder?: true;
  handed: Map<string, WaitingMessage & { waits?: true }>;
  id?: string;
  said: Entry[];
  turn: EngineEvent[];
  journal: Journal;
  writing: Map<string, string>;
  folderBefore?: Map<string, string>;
  created?: Created;
  error: string;
  running: boolean;
  starting: boolean;
  cancelOnTake?: StoppedBy | undefined;
  turnedOff?: true;
  asks: Map<string, { what: "approval" | "question"; title: string }>;
  limitUntil?: number;
  goesOn?: string;
  woken?: true;
  engineModels?: Set<string>;
  engineCaps?: Extract<EngineEvent, { ev: "caps" }>;
  switchTo?: string;
  carry?: HistoryItem[];
  lost: number;
  trustAsked?: string;
}

interface Said { line: string; hereOnly: boolean }
interface Entry extends Said { seq: number; kind: SessionKind; starts: boolean; caps: boolean; key: string; stream: boolean; ev: EngineEvent["ev"] }

const NO_SERVERS_IN_THE_CLOUD = "A server is reached from your own computer, not from Navvied Cloud.";
const ENGINE_DID_NOT_START = "the engine did not start.";
const STARTS_WORK: ReadonlySet<Command["cmd"]> = new Set<Command["cmd"]>(["prompt", "approve", "answer", "compact", "init"]);
const OF_ONE_CONVERSATION: ReadonlySet<EngineEvent["ev"]> = new Set<EngineEvent["ev"]>(["error", "notice", "done", "loaded", "forked", "caps"]);
const keep = <T>(list: T[], item: T, most: number): T | undefined => { list.push(item); return list.length > most ? list.splice(0, list.length - most).at(-1) : undefined; };
const SNAPSHOT_COVERS: ReadonlySet<EngineEvent["ev"]> = new Set<EngineEvent["ev"]>(["user", "settled", "text", "thought", "tool", "taken", "done", "approval", "question", "queued", "dropped", "queue.order", "retry", "hook", "phase", "error", "notice", "loaded", "session", "summarized", "history", "copy", "found", "forked", "moved", "received", "imported"]);
const bySeq = (a: { seq: number }, b: { seq: number }): number => a.seq - b.seq;
const latestOf = (entries: Iterable<Entry>): Entry[] => { const latest = new Map<string, Entry>(); for (const e of entries) if (!e.stream) latest.set(e.key, e); return [...latest.values()].sort(bySeq); };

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
  const shared: Entry[] = [];
  const kept = hubOptions.kept ?? HISTORY;
  let sharedLost = 0;
  const clients = new Set<Client>();
  const answering = new Set<Client>();
  const isAtThisComputer = (c: Client): boolean => c.owner === true && !c.leaves;
  const views = new Set<Client>();
  const asked = new AsyncLocalStorage<{ by: Client; req: string }>();
  const sendTo = (c: Client, line: string): unknown => {
    const request = asked.getStore();
    return c.send(request?.by === c ? withRequestId(line, request.req) : line);
  };
  const tell = (c: Client, said: Said): void => {
    if (said.hereOnly && !isAtThisComputer(c)) return;
    sendTo(c, lineFor(c, said.line));
  };
  const broadcast = (said: Said): void => { for (const c of clients) tell(c, said); };
  const noted = (what: string, error: unknown): void => { io.stderr.write(`navvied: ${what}: ${whyOf(error)}\n`); };
  const attempt = (what: string, work: () => void): void => { try { work(); } catch (error) { noted(what, error); } };
  const lineFor = (c: Client, line: string): string => {
    if (isAtThisComputer(c) || !NAMES_PLACES.test(line)) return line;
    try {
      const e = JSON.parse(line) as Record<string, unknown>;
      return leaveOutPlaces(e) ? JSON.stringify(e) : line;
    } catch { return line; }
  };
  const primary: SessionKind = options.kind ?? "agent";
  let devices: DeviceDirectory | undefined;
  let forgetDevices: (() => void) | undefined;
  let webPort: WebPort | undefined;
  let ownAddress = "";
  const placeBook = new PlaceBook(placesPath(io.env));
  const away = new AwayWindows({
    places: placeBook, env: io.env, version: VERSION, self: selfArgv(), site: options.site ?? io.env.NAVVIED_WEB_URL ?? DEFAULT_SITE,
    askpass: () => ({ file: askpassFile(stateDir(io.env), selfArgv()), url: (token) => `${ownAddress}/api/askpass/${token}` }),
    stamp: (event) => JSON.stringify(encoder.stamp(event as EngineEvent)),
    model: (window) => forwardable(laneOf(window as Client, primary)),
    gate: (token, gate) => { if (gate) gates.set(token, gate); else gates.delete(token); },
    localPort: () => Number(new URL(ownAddress).port),
  });
  const gates = new Map<string, Gate>();
  const forwardable = (lane: Lane): ForwardModel | "program" | undefined => {
    const path = configPath(io.env, lane.options.config), file = loadConfig(path, io.env);
    const made = file.ok ? resolved(lane.options.model, file.value, envOf(lane), path) : undefined;
    if (!made?.ok) return undefined;
    const { provider, api, window, cli, signIn, adc } = made.value;
    if (cli || signIn || adc || !provider) return "program";
    return { base: provider.baseUrl.replace(/\/+$/, ""), headers: { ...authHeaders(api, provider.apiKey), ...(provider.headers ?? {}) }, model: provider.model, api: api ?? "chat", window };
  };
  const placesOf = (added?: string): EngineEvent => ({ ev: "places", items: [...placeBook.list()], configured: configuredHosts(io.env.HOME ?? io.env.USERPROFILE), ...(added ? { added } : {}) });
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
  const lanes = new Set<Lane>();
  const front = new Map<SessionKind, Lane>();
  const looking = new Map<Client, Map<SessionKind, Lane>>();
  const keptByKind = new Map<SessionKind, Kept>();
  const keptOf = (kind: SessionKind): Kept => {
    const had = keptByKind.get(kind);
    if (had) return had;
    const made = newKept(kind);
    keptByKind.set(kind, made);
    return made;
  };
  const newKept = (kind: SessionKind): Kept => {
    const storeDir = kind === "chat" ? chatSessionsDir(io.env) : sessionsDir(io.env);
    return { kind, storeDir, conversations: new Conversations(kind, io.env, undefined, options.config), artifacts: new ArtifactBook(join(dirname(storeDir), "artifacts.json")), meta: new SessionMetaFile(join(dirname(storeDir), SESSIONS_META_FILE)) };
  };
  const projectOf = (lane: Lane): string | undefined => {
    const id = idOf(lane), copy = id === undefined ? undefined : copies.of(id);
    try { return basename(copy?.folder ?? lane.created?.cwd ?? resolve(lane.options.cwd ?? process.cwd())) || undefined; } catch { return undefined; }
  };
  const startLane = (kind: SessionKind, own: Options): Lane => {
    const lane: Lane = { ...keptOf(kind), options: own, error: "", running: false, starting: false, asks: new Map(), turn: [], said: [], writing: new Map(), journal: undefined as never, lost: 0, handed: new Map() };
    lane.journal = lane.conversations.journal(() => projectOf(lane));
    lanes.add(lane);
    return lane;
  };
  const envOf = (lane: Lane): IO["env"] => (lane.launch ? { ...io.env, ...lane.launch.env } : io.env);
  const optionsFor = (kind: SessionKind): Options => {
    const { trust: _trust, ...lasting } = options;
    if (kind === primary) return lasting.session === undefined || lasting.model !== undefined ? lasting : withItsModel(kind, lasting.session, lasting);
    const { session: _session, cwd: _cwd, ...rest } = lasting;
    return { ...rest, kind, ...(kind === "agent" && options.cwd ? { cwd: options.cwd } : {}) };
  };
  const keptModel = (kept: Kept, id: string): ChosenModel | undefined => {
    try { return kept.meta.read().models[id]; } catch (error) {
      if (!(error instanceof NotSaved)) throw error;
      return undefined;
    }
  };
  const chosenModel = (kind: SessionKind, id: string, config = options.config): (ChosenModel & { program: boolean }) | undefined => {
    const path = configPath(io.env, config), loaded = loadConfig(path, io.env), file = loaded.ok ? loaded.value : null;
    const usable = (model: ChosenModel): (ChosenModel & { program: boolean }) | undefined => {
      const target = checkTarget(file, io.env, path, model.entry, kind === "chat");
      return target.ok ? { ...model, program: target.program } : undefined;
    };
    const named = keptModel(keptOf(kind), id) ?? (kind === "agent" ? profileModel(id) : undefined);
    if (named) return usable(named);
    const byDefault = resolved(options.model, file, io.env, path);
    if (!byDefault.ok || !byDefault.value.cli || !new FileSessionStore(keptOf(kind).storeDir).has(id)) return undefined;
    return Object.keys(file?.models ?? {}).map((entry) => usable({ entry })).find((model) => model?.program === false);
  };
  const profileModel = (id: string): ChosenModel | undefined => { const model = agentProfiles.profile(id)?.model; return model ? { entry: model } : undefined; };
  const withItsModel = (kind: SessionKind, session: string, own: Options): Options => {
    const chosen = chosenModel(kind, session, own.config);
    return { ...own, session, ...(chosen ? { model: chosen.entry } : {}) };
  };
  const modelOn = (lane: Lane): ChosenModel | undefined => {
    if (!lane.created) return undefined;
    const current = lane.engineCaps?.models?.find((m) => m.current)?.id;
    if (!lane.created.program) return { entry: current ?? lane.created.entry };
    return { entry: lane.created.entry, ...(current !== undefined && current !== lane.created.entry && current !== DEFAULT_MODEL ? { variant: current } : {}) };
  };
  const keepModel = (lane: Lane, id: string | undefined, model: ChosenModel | undefined): void => {
    if (id === undefined || !model) return;
    const kept = keptModel(lane, id);
    if (kept?.entry !== model.entry || kept.variant !== model.variant) lane.meta.mark((m) => { m.models[id] = model; });
  };
  const laneFor = (kind: SessionKind): Lane => {
    const had = front.get(kind);
    if (had) return had;
    const lane = startLane(kind, optionsFor(kind));
    front.set(kind, lane);
    return lane;
  };
  const laneOf = (c: Client | undefined, kind: SessionKind): Lane => (c && looking.get(c)?.get(kind)) ?? laneFor(kind);
  const windowsOn = (lane: Lane): Client[] => [...clients].filter((c) => laneOf(c, lane.kind) === lane);
  const idOf = (lane: Lane): string | undefined => lane.created?.engine.sessionId ?? lane.id;
  const lanesWith = (kind: SessionKind, id: string): Lane[] => [...lanes].filter((l) => l.kind === kind && idOf(l) === id);
  const following = new Set<string>();
  const followedIn = (lane: Lane): string | undefined => { const id = lane.kind === "agent" ? idOf(lane) : undefined; return id !== undefined && following.has(id) ? id : undefined; };
  const copies = new CopyBook(copiesPath(io.env), copiesDir(io.env));
  const projectPlace = (lane: Lane): string => { const cwd = lane.created?.cwd ?? resolve(lane.options.cwd ?? process.cwd()); return gitProjectOf(cwd) ?? cwd; };
  const sharesItsFolder = (lane: Lane, busy: readonly Lane[]): boolean => lane.kind === "agent" && busy.some((l) => l !== lane && l.kind === "agent" && projectPlace(l) === projectPlace(lane));
  const workIn = (lane: Lane, folder: string): void => {
    lane.options.session = idOf(lane);
    lane.options.cwd = folder;
    restartLane(lane);
  };
  const intoACopy = async (lane: Lane): Promise<boolean> => {
    await copies.renewed(idOf(lane) ?? "");
    const id = idOf(lane)!, busy = [...lanes].filter((l) => isAnsweringNow(l) || helpersOf(l) > 0);
    if (copies.of(id) || !sharesItsFolder(lane, busy)) return true;
    const made = await copies.make(id, lane.created!.cwd);
    if ("error" in made) return false;
    workIn(lane, made.path);
    sayIn(lane, { ev: "copy", state: "made", folder: made.path, branch: made.branch });
    return true;
  };
  const fromTheCopy = async (lane: Lane, cmd: "copy.merge" | "copy.drop"): Promise<void> => {
    await copies.renewed(idOf(lane) ?? "");
    const id = idOf(lane), copy: Copy | undefined = id === undefined ? undefined : copies.of(id);
    if (!copy) { say(lane, { ev: "error", msg: "This conversation does not work in a copy of the project." }); return; }
    if (isAnsweringNow(lane)) { say(lane, { ev: "error", msg: "Wait for the current reply to finish first." }); return; }
    if (cmd === "copy.drop") { await copies.drop(copy); workIn(lane, copy.folder); sayIn(lane, { ev: "copy", state: "dropped", folder: copy.folder, branch: copy.branch }); return; }
    const release = await lane.created?.engine.holdCommands?.();
    const merged = await copies.merge(copy, titleOf(lane.journal.items(copy.conversation) ?? [])).finally(() => release?.());
    if (merged.state === "merged") workIn(lane, copy.folder);
    sayIn(lane, { ev: "copy", ...merged, folder: merged.state === "merged" ? copy.folder : copy.path, branch: copy.branch });
  };
  const start = (lane: Lane, work: { prompt: PromptCommand & { qid: string }; origin?: string }): void => {
    lane.starting = true;
    lane.origins = new Set(work.origin ? [work.origin] : []);
    lane.findingItsFolder = true;
    lane.begun = asked.exit(async () => {
      await intoACopy(lane).catch((error: unknown) => { logFailure(error); return false; });
      delete lane.findingItsFolder;
      lane.created!.engine.handle(work.prompt, work.origin);
    });
  };
  const hand = (lane: Lane, command: Command, grant?: string): void => {
    if (command.cmd === "prompt" && lane.starting && lane.begun) void lane.begun.then(() => { lane.created?.engine.handle(command, grant); });
    else lane.created?.engine.handle(command, grant);
  };
  let closing = false;
  const helpersOf = (lane: Lane): number => lane.created?.engine.background.helpers ?? 0;
  const isAnsweringNow = (lane: Lane): boolean => lane.running || lane.starting;
  const endedWithItsWindow = (lane: Lane): boolean => lane.endsWith !== undefined && !clients.has(lane.endsWith);
  const isOccupied = (lane: Lane): boolean => isAnsweringNow(lane) || (!endedWithItsWindow(lane) && !lane.turnedOff && (helpersOf(lane) > 0 || (lane.created?.engine.background.commands ?? 0) > 0));
  const openTurns = hubOptions.engine ? new OpenTurns(openTurnsDir(io.env)) : undefined;
  const noteOpenTurn = (lane: Lane, closed = false): void => {
    const id = idOf(lane);
    const sentByAnAgent = followedIn(lane) !== undefined && !lane.fromPerson, helpersOnly = helpersOf(lane) > 0 && (!lane.running || sentByAnAgent);
    if (!openTurns || !id || (sentByAnAgent && !helpersOnly) || lane.endsWith || (closing && !closed)) return;
    const { config } = lane.options, mode = lane.engineCaps?.mode, folder = lane.created?.cwd;
    try { openTurns.keep({ id, kind: lane.kind, ...(folder ? { folder } : {}), ...(config ? { config } : {}), ...(mode ? { mode } : {}), origins: [...(lane.origins ?? [])], at: Date.now(), crashes: lane.crashes ?? 0, ...(closed ? { closed: true as const } : {}), ...(helpersOnly ? { helpersOnly: true as const } : {}), ...(sentByAnAgent && lane.running ? { byAnAgent: true as const } : {}) }); } catch (error) { noted("that a turn is under way could not be kept", error); }
  };
  const noteWaiting = (lane: Lane): void => {
    const id = idOf(lane);
    if (!openTurns || !id || closing || lane.endsWith) return;
    const { config } = lane.options, folder = lane.created?.cwd;
    const items = [...lane.handed.values()].flatMap(({ waits, ...message }) => (waits ? [message] : []));
    try { openTurns.keepWaiting({ id, kind: lane.kind, ...(folder ? { folder } : {}), ...(config ? { config } : {}), items }); } catch (error) { noted("a waiting message could not be kept", error); }
  };
  const byThePerson = (lane: Lane, prompt: PromptCommand, grant?: string): PromptCommand & { qid: string } => {
    const command = { ...prompt, qid: prompt.qid ?? randomUUID() };
    if (openTurns) lane.handed.set(command.qid, { command, ...(grant ? { grant } : {}), at: Date.now() });
    return command;
  };
  const followHanded = (lane: Lane, e: EngineEvent): void => {
    if (e.ev === "queued") { const message = lane.handed.get(e.qid); if (message && !message.waits) { message.waits = true; noteWaiting(lane); } return; }
    if (e.ev === "queue.order") {
      lane.handed = new Map(reordered([...lane.handed], e.qids, ([qid]) => qid));
      noteWaiting(lane);
      return;
    }
    if (e.ev === "taken" && lane.handed.has(e.qid)) lane.fromPerson = true;
    const over = e.ev === "taken" ? [e.qid] : e.ev === "dropped" ? e.qids : [], left = over.flatMap((qid) => lane.handed.get(qid) ?? []);
    for (const qid of over) lane.handed.delete(qid);
    if (e.ev === "taken") noteOpenTurn(lane);
    if (left.some((m) => m.waits)) noteWaiting(lane);
    if (e.ev === "done") delete lane.fromPerson;
  };
  const turnOver = (lane: Lane): void => {
    const id = idOf(lane);
    if (closing || !openTurns || !id) return;
    delete lane.crashes;
    try { openTurns.end({ id, kind: lane.kind }); } catch (error) { noted("that a turn is over could not be kept", error); }
  };
  const backgroundChanged = (lane: Lane): void => {
    if (closing || !lane.created) return;
    if (helpersOf(lane)) noteOpenTurn(lane); else if (!isAnsweringNow(lane)) turnOver(lane);
    tellBackground();
    letGo(lane);
    stopOnceIdle();
  };
  const isAnswering = (kind: SessionKind, id: string): boolean => lanesWith(kind, id).some((l) => l.running);
  const isWanted = (lane: Lane): boolean => isOccupied(lane) || followedIn(lane) !== undefined || front.get(lane.kind) === lane || windowsOn(lane).length > 0;
  const letGo = (lane: Lane): void => {
    if (endedWithItsWindow(lane) && front.get(lane.kind) === lane) front.delete(lane.kind);
    if (!isWanted(lane)) setTimeout(() => { endIfUnwanted(lane); }, 0);
  };
  const endIfUnwanted = (lane: Lane): void => {
    const { created } = lane;
    if (isWanted(lane) || created?.engine.busy || !lanes.delete(lane)) return;
    stopOnceIdle();
    if (!created) return;
    created.engine.handle({ cmd: "cancel", by: "closing" });
    void created.engine.idle().then(() => { created.dispose(); });
  };
  const turnTo = (windows: readonly Client[], lane: Lane): void => {
    const before = laneFor(lane.kind);
    for (const c of clients) { const seen = looking.get(c)!; if (!seen.has(lane.kind)) seen.set(lane.kind, before); }
    const left = new Set([before, ...windows.map((c) => laneOf(c, lane.kind))]);
    front.set(lane.kind, lane);
    for (const c of windows) looking.get(c)!.set(lane.kind, lane);
    for (const l of left) letGo(l);
    tellBackground();
    if (lane.created) tellViewing(lane, windows);
  };
  const viewingOf = (lane: Lane): string => {
    const now = lane.created;
    return JSON.stringify({ ev: "viewing", folder: now?.cwd ?? resolve(lane.options.cwd ?? process.cwd()), model: now ? { entry: now.entry, name: now.modelName, where: now.where } : null, rules: now?.notes ?? [], ...(now?.heldSkills?.() ? { held: now.heldSkills() } : {}), ...(now?.heldProject?.() ? { untrusted: true } : {}), ...(now || !lane.error ? {} : { error: lane.error }) });
  };
  const tellViewing = (lane: Lane, windows: readonly Client[] = windowsOn(lane)): void => { for (const c of windows) if (views.has(c)) c.send(viewingOf(lane)); };
  const openView = (cmd: Extract<Command, { cmd: "view" }>, by: Client): Lane => {
    views.add(by);
    const kind = cmd.kind ?? primary;
    const going = cmd.session === undefined ? undefined : lanesWith(kind, cmd.session).find((l) => isOccupied(l) || followedIn(l) !== undefined || windowsOn(l).some((c) => c !== by));
    if (going) { turnTo([by], going); showTo([by], going); return going; }
    const { session: _session, cwd: _cwd, model: _model, ...rest } = optionsFor(kind);
    const asIs = { ...rest, ...(cmd.config ? { config: cmd.config } : {}) };
    const lane = startLane(kind, { ...(cmd.session ? withItsModel(kind, cmd.session, asIs) : asIs), ...(cmd.folder && kind === "agent" ? { cwd: cmd.folder } : {}), ...(cmd.model ? { model: cmd.model } : {}), ...(cmd.trust && cmd.mine && isAtThisComputer(by) ? { trust: true } : {}) });
    if (cmd.env) lane.launch = { by, env: cmd.env };
    if (cmd.mine) lane.endsWith = by;
    turnTo([by], lane);
    connect(lane);
    tellRefusals(by);
    return lane;
  };
  const laneToOpenIn = (lane: Lane, windows: readonly Client[]): Lane => {
    if (!isOccupied(lane) && followedIn(lane) === undefined && windowsOn(lane).every((c) => windows.includes(c))) return lane;
    const { session: _session, trust: _trust, colleague: _colleague, ...own } = lane.options;
    const copy = idOf(lane) === undefined ? undefined : copies.of(idOf(lane)!);
    const opened = startLane(lane.kind, copy ? { ...own, cwd: copy.folder } : own);
    if (lane.launch && windows.includes(lane.launch.by)) opened.launch = lane.launch;
    turnTo(windows, opened);
    return opened;
  };
  const snapshotOf = (lane: Lane): Entry[] => {
    const id = idOf(lane);
    const begun = lane.said.findLast((e) => e.starts);
    const state = latestOf(lane.said.filter((e) => e.seq >= (begun?.seq ?? 0) || e.caps));
    if (id === undefined) return state;
    const page = lane.journal.page(id);
    const copy = copies.of(id);
    const opened = page.items.length ? entryOf(lane, { ev: "loaded", id, ...page }) : begun?.ev === "session" ? begun : entryOf(lane, { ev: "session", id });
    return [opened, ...state, ...[...(copy ? [{ ev: "copy" as const, state: "made" as const, folder: copy.path, branch: copy.branch }] : []), ...(lane.running ? lane.turn : [])].map((e) => entryOf(lane, e))];
  };
  const showTo = (windows: readonly Client[], lane: Lane): void => { const lines = snapshotOf(lane); for (const c of windows) for (const e of lines) tell(c, e); };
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
    const now = resolved(lane.options.model, file.value, envOf(lane), path);
    const programNow = now.ok && !!now.value.cli;
    const added = programNow ? [] : Object.entries(file.value?.models ?? {}).filter(([id, e]) => !e.command && !lane.engineModels?.has(id) && (!e.local || id === runningLocal())).map(([id, e]) => ({ ...modelInfoOf(id, e, file.value), handover: true as const }));
    return [...added, ...otherKind(file.value, programNow, lane.kind === "chat")];
  };
  const removedModels = (lane: Lane): Set<string> => {
    const file = loadConfig(configPath(io.env, lane.options.config), io.env);
    if (!file.ok || !file.value) return new Set();
    const have = file.value.models;
    return new Set([...(lane.engineModels ?? [])].filter((id) => !(id in have) || (have[id]!.local !== undefined && id !== runningLocal())));
  };
  const agentModels = (): AgentModelInfo[] => {
    const path = configPath(io.env, options.config), file = loadConfig(path, io.env);
    if (!file.ok) return [];
    const entries = Object.entries(file.value?.models ?? {}).filter(([id, e]) => !e.display?.locked && (!e.local || id === runningLocal()));
    const of = (id: string | undefined, name: (r: ResolvedModel) => string): AgentModelInfo[] => { const r = resolved(id, file.value, io.env, path); return r.ok ? [{ id: r.value.name, name: name(r.value), ...(r.value.efforts?.length ? { efforts: r.value.efforts } : {}) }] : []; };
    return entries.length ? entries.flatMap(([id, e]) => of(id, () => modelInfoOf(id, e, file.value).name)) : of(undefined, (r) => r.provider?.model || r.name);
  };
  const pushModels = (): void => { for (const lane of lanes) if (lane.engineCaps) say(lane, lane.engineCaps); };
  const entryOf = (lane: Lane, e: EngineEvent): Entry => {
    const stamped = encoder.stamp(lane.kind === "agent" || e.ev === "computer.notice" ? e : { ...e, kind: lane.kind });
    return { seq: stamped.seq, line: JSON.stringify(stamped), hereOnly: SHOWN_ONLY_HERE.has(e.ev), kind: lane.kind, starts: e.ev === "session" || e.ev === "loaded", caps: e.ev === "caps", key: `${lane.kind}:${e.ev}:${String((e as { id?: unknown }).id ?? "")}`, stream: SNAPSHOT_COVERS.has(e.ev), ev: e.ev };
  };
  const say = (lane: Lane, e: EngineEvent): void => {
    if (OF_ONE_CONVERSATION.has(e.ev)) { sayIn(lane, e); return; }
    const entry = entryOf(lane, e);
    const gone = keep(shared, entry, kept);
    if (gone) sharedLost = gone.seq;
    broadcast(entry);
  };
  const withAbilities = (lane: Lane, e: Extract<EngineEvent, { ev: "caps" }>): EngineEvent => {
    lane.engineModels = new Set((e.models ?? []).map((m) => m.id));
    lane.engineCaps = e;
    const folders = lane.kind === "agent" ? foldersOffered(lane) : undefined;
    const more = otherKinds(lane), gone = removedModels(lane);
    return { ...e, ...(more.length || gone.size ? { models: [...(e.models ?? []).filter((m) => m.current || !gone.has(m.id)), ...more] } : {}), manage: true, rowActions: true, exports: true, schedule: true, plugins: true, memory: true, memoryNotes: true, media: true, a2a: true, mcpBrowse: true, pluginInstall: true, skillReview: true, toolList: true, ...(devices ? { devices: true as const } : {}), drafts: true, artifacts: true, ...(runsInCloud(options, io.env) ? {} : { places: true as const, agents: true as const, imports: true as const }), scheduleNote: "Tasks run only while navvied is running.", ...(folders ? { folders } : {}) };
  };
  const follow = (lane: Lane, e: EngineEvent): void => {
    if (e.ev === "session" || e.ev === "loaded") lane.id = e.id;
    if (e.ev === "session" && lane.carry) { lane.journal.write(e.id, lane.carry); lane.carry = undefined; }
    lane.journal.record(e);
    if (e.ev === "taken" && lane.kind === "agent" && lane.created) folderBook.used(lane.created.cwd);
    if (e.ev === "taken") { lane.running = true; lane.starting = false; lane.turn = []; if (lane.cancelOnTake) { lane.created?.engine.handle({ cmd: "cancel", by: lane.cancelOnTake }); lane.cancelOnTake = undefined; } } else if (e.ev === "done") { lane.running = false; lane.starting = false; lane.cancelOnTake = undefined; }
    followHanded(lane, e);
    if (e.ev === "caps" && lane.running) noteOpenTurn(lane); else if (e.ev === "done") { if (helpersOf(lane)) noteOpenTurn(lane); else turnOver(lane); }
    if (lane.running) keep(lane.turn, e, MOST_TURN_EVENTS);
    if (e.ev === "approval") lane.asks.set(e.id, { what: "approval", title: e.title }); else if (e.ev === "question") lane.asks.set(e.id, { what: "question", title: e.questions[0]?.question ?? "" }); else if (e.ev === "settled") lane.asks.delete(e.id); else if (e.ev === "done") lane.asks.clear();
    if (isModelStep(e) && e.ev === "tool" && e.status === "running") toolUsage.add(e.name);
    noteFiles(lane, e);
  };
  const ended = (lane: Lane): void => {
    void lane.created?.engine.idle().then(() => {
      stopOnceIdle();
      if (!lane.running) for (const c of windowsOn(lane)) if (views.has(c)) c.send(JSON.stringify({ ev: "idle" }));
    });
    const id = idOf(lane);
    if (id && !windowsOn(lane).length) lane.meta.mark((m) => { if (!m.unread.includes(id)) m.unread.push(id); });
    if (lane.created) tellSessions(lane);
    if (!lane.switchTo) return;
    const model = lane.switchTo;
    lane.switchTo = undefined;
    queueMicrotask(() => { if (lane.running) lane.switchTo = model; else switchModel(lane, model)?.catch(logFailure); });
  };
  const SPEAKS: ReadonlySet<EngineEvent["ev"]> = new Set(["text", "thought", "tool", "taken", "done"]);
  const tellStanding = (lane: Lane, e: EngineEvent): void => {
    const id = lane.kind === "agent" ? idOf(lane) : undefined;
    if (!id) return;
    if (e.ev === "taken" && e.woke) lane.woken = true;
    if (e.ev === "user" && !e.from) { if (lane.goesOn === e.qid) desk.goesOn(id); else desk.personWrote(id); delete lane.goesOn; }
    if (e.ev === "approval" || e.ev === "question" || e.ev === "settled") { const asks = [...lane.asks.values()][0]; desk.waitsForPerson(id, asks?.what, asks?.title, windowsOn(lane).length > 0); }
    if (e.ev === "retry" && e.of === 1) { lane.limitUntil = Date.now() + e.inSeconds * 1000; desk.limited(id, lane.limitUntil); }
    else if (lane.limitUntil !== undefined && SPEAKS.has(e.ev)) { delete lane.limitUntil; desk.limited(id, undefined); }
  };
  const sayIn = (lane: Lane, event: EngineEvent): void => {
    const followed = followedIn(lane), answered = event.ev === "done" && followed ? lastAnswer(lane.turn) : undefined;
    const e: EngineEvent = event.ev === "loaded" && event.items ? { ...event, items: withQids(event.items, lane.journal.items(event.id)) } : event;
    if (closing && openTurns && e.ev === "dropped" && e.unread) return;
    const wasRunning = lane.running;
    if (followed && e.ev === "taken") desk.turnTook(followed, [e.qid]);
    if (followed && e.ev === "dropped") { if (e.unread) desk.leftUnread(followed, e.qids); else desk.turnTook(followed, e.qids); }
    follow(lane, e);
    tellStanding(lane, e);
    if (lane.running && (e.ev === "taken" || e.ev === "session")) keepModel(lane, lane.created?.engine.sessionId, modelOn(lane));
    if (e.ev === "done") ended(lane);
    const said: EngineEvent = e.ev === "caps" ? withAbilities(lane, e) : e.ev === "loaded" ? { ev: "loaded", id: e.id, ...lane.journal.page(e.id) } : e;
    const entry = entryOf(lane, said);
    const gone = keep(lane.said, entry, kept);
    if (gone) lane.lost = gone.seq;
    const on = new Set(windowsOn(lane));
    const aside: Said | undefined = (wasRunning || lane.running) && on.size < clients.size ? { line: JSON.stringify({ ...JSON.parse(entry.line), bg: idOf(lane) ?? "" }), hereOnly: entry.hereOnly } : undefined;
    for (const c of clients) if (on.has(c)) tell(c, entry); else if (aside) tell(c, aside);
    if (e.ev === "taken" && lane.created) tellSessions(lane);
    tellBackground();
    if (e.ev === "done") letGo(lane);
    if (event.ev === "done" && event.stop === "cancelled" && lane.created && lane.kind === "agent" && idOf(lane)) desk.turnStopped(idOf(lane)!);
    const woken = event.ev === "done" && lane.woken === true ? idOf(lane) : undefined, news = woken ? lastAnswer(lane.turn) : "";
    if (event.ev === "done") delete lane.woken;
    if (answered !== undefined && followed) desk.turnEnded(followed, answered, event.ev === "done" ? turnFailure(lane.turn, event.stop, answered) : undefined, event.ev === "done" && event.stop === "cancelled");
    if (woken && lane.kind === "agent") desk.commandEnded(woken, news);
    if ((e.ev === "taken" || e.ev === "done") && idOf(lane)) desk.turnChanged(idOf(lane)!, e.ev === "done");
  };
  const backgroundFor = (c: Client): { id: string; kind?: "chat"; state: "approval" | "working" }[] => [...lanes].filter((l) => (l.running || helpersOf(l) > 0) && idOf(l) && laneOf(c, l.kind) !== l)
    .map((l) => ({ id: idOf(l)!, ...(l.kind === "chat" ? { kind: "chat" as const } : {}), state: l.asks.size ? "approval" as const : "working" as const }));
  const NOTHING_IN_THE_BACKGROUND = "[]";
  const toldBackground = new Map<Client, string>();
  const tellBackgroundTo = (c: Client): void => {
    const items = backgroundFor(c), now = JSON.stringify(items);
    if (now === (toldBackground.get(c) ?? NOTHING_IN_THE_BACKGROUND)) return;
    toldBackground.set(c, now);
    c.send(JSON.stringify(encoder.stamp({ ev: "background", items })));
  };
  const tellBackground = (): void => { for (const c of clients) tellBackgroundTo(c); };
  const wired = hubOptions.computer ? undefined : computerWire({
    io, changed: () => { void tellComputer(); for (const l of front.values()) tellTools(l); },
    unavailable: () => (runsInCloud(main().options, io.env) ? "Computer use is not available in a cloud session." : undefined),
    open: (url) => { try { bunSpawn(["/usr/bin/open", url]); } catch (error) { process.emitWarning(STATE_WORDS.browserNotOpened(error instanceof Error ? error.message : String(error))); } },
    ...(hubOptions.computerPlatform ? { platform: hubOptions.computerPlatform } : {}),
  });
  const deviceStore = hubOptions.devices ?? new DeviceStore(devicesPath(io.env));
  const { originBook } = deviceStore;
  const schedules = new ScheduleStore(schedulesPath(io.env), originBook);
  const inThisEngine: RunTask = (job, signal) => runTask(job, signal, {
    io, where: scheduledDir(io.env),
    launch: { ...(options.config ? { config: options.config } : {}), ...(options.sandboxed ? { sandboxed: true } : {}) },
    extras: { shelf, originBook, tasks: runner, ...(localVision ? { localVision } : {}) },
  });
  const runner: JobRunner = new JobRunner(schedules, { run: hubOptions.runner ?? inThisEngine, changed: () => { tellSchedules(); stopOnceIdle(); }, refused: (error) => { sayRefused(main(), error); }, ranDue: (run) => { tellRan(run); } });
  const tellRan = (run: Finished): void => {
    const line = JSON.stringify({ ev: "schedule.ran", id: run.job.id, code: run.code, said: run.text.split("\n").find(Boolean)?.slice(0, MOST_SAID_CHARS) ?? "", ...(run.file ? { file: run.file } : {}) });
    tellOwners(line);
  };
  const refusals = new Map<string, { version: string; said: Extract<EngineEvent, { ev: "state.refused" }> }>();
  const sayRefused = (lane: Lane, error: NotSaved, msg: string = error.message): void => {
    const had = refusals.get(error.path), version = versionOf(error.path);
    if (had?.version === version && had.said.msg === msg) return;
    const said = { ev: "state.refused" as const, file: basename(error.path), msg };
    refusals.set(error.path, { version, said });
    say(lane, said);
  };
  const tellRefusals = (c: Client): void => { for (const [path, { version, said }] of refusals) if (versionOf(path) === version) sendTo(c, JSON.stringify(encoder.stamp(said))); };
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
  const sessionsPage = (lane: Lane, archived: boolean, before?: number): EngineEvent => {
    const all = listSessions(lane, archived, { ...(before !== undefined ? { before } : {}), limit: SESSIONS_PAGE + 1 }).filter((s) => before === undefined || (!s.pinned && s.updated < before));
    const items = all.slice(0, SESSIONS_PAGE);
    return { ev: "sessions", items, ...(before !== undefined ? { before } : {}), ...(all.length > items.length ? { more: true as const } : {}) };
  };
  const tellSessions = (lane: Lane, archived = false): void => { desk.conversationsChanged(); orSaid(lane, () => { say(lane, sessionsPage(lane, archived)); }); };
  const programTools = new ToolDesk();
  const writers = new FileWriters((conversation) => desk.find(conversation)?.name);
  const engineFor = (lane: Lane, earlier?: string): ReturnType<typeof createEngine> => {
    const owner = {};
    return asked.exit(() => createEngine(lane.options, { ...io, env: envOf(lane) }, (e) => { sayIn(lane, e); }, { ...(lane.launch ? { launchedFrom: lane.launch.env } : {}), wake: true, backgroundChanged: () => { backgroundChanged(lane); }, shelf, originBook, writers, programTools, computer: () => computerPort?.helper?.(owner), conversations: lane.conversations, tasks: runner, ...(localVision ? { localVision } : {}), schedulesChanged: () => { tellSchedules(); }, attended: () => answering.size > 0, ...(earlier ? { earlier } : {}), colleague: colleagueOf(lane) }));
  };

  const colleagueOf = (lane: Lane): Colleague => {
    const place = personalFolder(envOf(lane), lane.options.config);
    if (join(place, AGENTS_FOLDER) !== agentProfiles.dir) { const profiles = new AgentProfiles(join(place, AGENTS_FOLDER)); return { control: offlineDesk(place, lane.storeDir).controlFor(PERSON_CALLER), profile: (conversation) => withModelOf(lane, profiles.profile(conversation)) }; }
    const colleague = lane.options.colleague;
    const folder = (): string => lane.created?.cwd ?? resolve(lane.options.cwd ?? process.cwd());
    return { control: desk.controlFor(() => { const id = colleague ?? idOf(lane); return id ? { id, person: !colleague, folder: folder() } : { ...PERSON_CALLER, folder: folder() }; }), profile: (conversation) => withModelOf(lane, agentProfiles.profile(conversation)) };
  };
  const withModelOf = (lane: Lane, profile: AgentProfile | undefined): AgentProfile | undefined => {
    const kept = profile && keptModel(lane, profile.id);
    return kept ? { ...profile, model: kept.entry } : profile;
  };
  const useVariant = (lane: Lane): void => {
    const id = lane.options.session, kept = id === undefined ? undefined : keptModel(lane, id);
    if (kept?.variant && lane.created?.program && lane.created.entry === kept.entry) lane.created.engine.handle({ cmd: "model", id: kept.variant });
  };
  const connect = (lane: Lane): Created | undefined => {
    if (lane.created) return lane.created;
    const made = engineFor(lane);
    if (made.ok) { lane.created = made.value; useVariant(lane); tellViewing(lane); } else lane.error = made.error;
    return lane.created;
  };
  const main = (): Lane => laneFor(primary);
  const agentProfiles = new AgentProfiles(join(personalFolder(io.env, options.config), AGENTS_FOLDER));
  const teamBook = new TeamBook(join(personalFolder(io.env, options.config), TEAMS_FOLDER));
  const promptLane = (lane: Lane, text: string, how: Pick<PromptCommand, "mode" | "effort" | "from" | "qid" | "note" | "continues"> = {}): void => {
    const prompt = { cmd: "prompt" as const, text, qid: randomUUID(), ...how };
    if (!connect(lane)) return;
    if (!isAnsweringNow(lane)) start(lane, { prompt }); else hand(lane, prompt);
  };
  const cancelTurnOf = (lane: Lane, by: StoppedBy = "person"): void => { if (lane.running || helpersOf(lane)) lane.created?.engine.handle({ cmd: "cancel", by }); if (lane.starting) lane.cancelOnTake = by; };
  const titleIn = (lane: Kept & { journal?: Journal }, id: string): string | undefined => {
    const named = lane.meta.read().titles[id], kept = lane.journal?.items(id);
    if (named) return named;
    if (kept?.length) return titleOf(kept);
    const stored = new FileSessionStore(lane.storeDir).load(id);
    return stored?.length ? titleOf(historyOf(stored)) : undefined;
  };
  const resumed = (kind: SessionKind, id: string, folder?: string, config?: string, colleague?: string): Lane =>
    startLane(kind, { ...withItsModel(kind, id, { ...optionsFor(kind), ...(config ? { config } : {}) }), ...(folder ? { cwd: folder } : {}), ...(colleague ? { colleague } : {}) });
  const laneOfAgent = (id: string, folder?: string): Lane => lanesWith("agent", id).sort((a, b) => Number(isAnsweringNow(b)) - Number(isAnsweringNow(a)))[0] ?? resumed("agent", id, folder, undefined, id);
  const followConversation = (id: string, folder?: string): RunningAgent => {
    following.add(id);
    const ready = (): Lane | { error: string } => {
      const lane = laneOfAgent(id, folder);
      delete lane.turnedOff;
      if (connect(lane)) return lane;
      if (idOf(lane) === undefined) lanes.delete(lane);
      return { error: lane.error || ENGINE_DID_NOT_START };
    };
    ready();
    return {
      prompt: ({ text, qid, note, continues, from, mode }) => {
        const lane = ready();
        if ("journal" in lane) promptLane(lane, note && lane.created?.program ? `${text}\n\n${note}` : text, { qid, ...(note && !lane.created?.program ? { note } : {}), ...(continues ? { continues } : {}), ...(mode === "plan" ? { mode } : mode && lane.options.colleague === id && !windowsOn(lane).length ? { mode: lane.options.mode ?? "auto" } : {}), from });
        else queueMicrotask(() => { desk.leftUnread(id, [qid]); desk.turnEnded(id, "", lane.error); });
      },
      busy: () => lanesWith("agent", id).some(isAnsweringNow),
      cancel: (by) => { for (const lane of lanesWith("agent", id)) cancelTurnOf(lane, by); },
      unsend: (qid) => { for (const lane of lanesWith("agent", id)) lane.created?.engine.handle({ cmd: "unsend", qid, by: "sender" }); },
      helpers: () => lanesWith("agent", id).flatMap((lane) => lane.created?.engine.apart ?? []),
      commands: () => lanesWith("agent", id).reduce((all, lane) => all + (lane.created?.engine.background.commands ?? 0), 0),
      stop: (cancelTurn, by) => {
        following.delete(id);
        for (const lane of lanesWith("agent", id)) {
          lane.turnedOff = true;
          if (cancelTurn) cancelTurnOf(lane, by);
          letGo(lane);
        }
      },
    };
  };
  const titled = (conversation: string, name: string): void => { main().meta.update((m) => { m.titles[conversation] = name; }); };
  const deskConversations = (named: readonly string[]): Conversation[] => {
    const lane = main(), listed = listSessions(lane), seen = new Set(listed.map((s) => s.id)), gone = new Set(lane.meta.read().removed);
    const more = named.filter((id) => !seen.has(id) && !gone.has(id)).flatMap((id) => { const title = titleIn(lane, id); return title === undefined ? [] : [{ id, title, ...(lanesWith(lane.kind, id).some((l) => l.running) ? { running: true as const } : {}) }]; });
    return [...listed.map((s) => ({ id: s.id, ...(s.title ? { title: s.title } : {}), ...(s.running ? { running: true as const } : {}) })), ...more];
  };
  const desk: AgentDesk = new AgentDesk({
    profiles: agentProfiles,
    teams: teamBook,
    host: {
      start: (agent) => followConversation(agent.id, agent.folder),
      toPerson: (text) => say(main(), { ev: "notice", msg: text }),
      turnOf: (conversation, kind) => {
        const live = lanesWith(kind, conversation), title = titleIn(live[0] ?? keptOf(kind), conversation);
        return title === undefined && !live.length ? undefined : { ...(title ? { title } : {}), running: live.some(isAnsweringNow) };
      },
      cancel: (conversation, kind) => { for (const l of lanesWith(kind, conversation)) cancelTurnOf(l); },
      attached: (conversation) => {
        const lane = lanesWith("agent", conversation).find((l) => followedIn(l) !== undefined || isOccupied(l) || windowsOn(l).length > 0);
        return lane ? followConversation(conversation) : undefined;
      },
    },
    say: (e) => say(main(), e),
    conversations: deskConversations,
    gone: (named) => removedAmong(main().meta.read(), named),
    named: (conversation, name) => { titled(conversation, name); tellSessions(main()); },
    modelChosen: (conversation, model) => { main().meta.update((m) => { m.models[conversation] = { entry: model }; }); },
    watch: (computers) => { relayWatch.watch(computers); },
    noted: (what, error) => noted(what, error),
    ...(hubOptions.engine ? { book: new DeskBook(deskNotesPath(io.env), (what, error) => noted(what, error)) } : {}),
    memory: (conversation) => memoryPathsFor(resolve(main().options.cwd ?? process.cwd()), personalFolder(io.env, options.config), conversation),
    models: () => agentModels(),
    keepFile: (agent, name, data) => keepSentFile(join(attachmentsDir(io.env), agent), name, data),
    away: awayAgents({
      computers: () => computers(),
      here: () => savedComputerId(computerKeyPath(io.env)),
      talk: (computer, send, until, timeoutMs) => talkToComputer({ url: relayAddress(), computer, identity: () => computerIdentity(computerKeyPath(io.env)), timeoutMs: timeoutMs ?? hubOptions.transferMs ?? AGENTS_ASK_MS, send, until }),
    }),
  });
  const relayWatch = new RelayWatch({ url: () => relayAddress(), identity: () => computerIdentity(computerKeyPath(io.env)), changed: (computer, up) => { void desk.presence(computer, up).catch((error: unknown) => noted("the state of team members on another computer could not be read", error)); }, ...(hubOptions.watchBackoffMs ? { backoff: hubOptions.watchBackoffMs } : {}), failed: noted });
  const lastSavedOf = (turn: OpenTurn): number => { try { return statSync(join(keptOf(turn.kind).storeDir, `${turn.id}.jsonl`)).mtimeMs; } catch { return 0; } };
  const takeUp = (turn: OpenTurn): void => {
    const { id, kind, folder, config, mode, origins, crashes } = turn;
    const saved = new FileSessionStore(keptOf(kind).storeDir).state(id), helpers = saved?.apart !== undefined;
    const goesOn = !turn.byAnAgent && ((!turn.helpersOnly && !helpers) || saved?.turnOpen === true) && origins.length < 2 && originBook.allows(origins);
    if ((!goesOn && !helpers) || keptOf(kind).meta.read().removed.includes(id) || lanesWith(kind, id).some(isAnsweringNow)) { openTurns?.end(turn); return; }
    const lane = resumed(kind, id, folder, config);
    lane.crashes = crashes;
    if (!connect(lane)) { lanes.delete(lane); openTurns?.end(turn); return; }
    if (!goesOn) return;
    lane.goesOn = randomUUID();
    start(lane, { prompt: { cmd: "prompt", text: GO_ON, qid: lane.goesOn, writer: "model", ...(mode ? { mode } : {}) }, ...(origins[0] ? { origin: origins[0] } : {}) });
  };
  const takeUpWaiting = ({ id, kind, folder, config, items }: WaitingMessages): void => {
    const allowed = keptOf(kind).meta.read().removed.includes(id) ? [] : items.filter((w) => originBook.allows(w.grant ? [w.grant] : []));
    if (!allowed.length) { openTurns?.keepWaiting({ id, kind, items: [] }); return; }
    const lane = lanesWith(kind, id)[0] ?? resumed(kind, id, folder, config);
    if (!connect(lane)) { if (!isAnsweringNow(lane)) lanes.delete(lane); return; }
    for (const w of allowed) lane.handed.set(w.command.qid, { ...w, waits: true });
    for (const { command, grant } of allowed) {
      if (!isAnsweringNow(lane)) start(lane, { prompt: command, ...(grant ? { origin: grant } : {}) });
      else { if (grant) lane.origins?.add(grant); hand(lane, command, grant); }
    }
  };
  const orNoted = (take: () => void): void => { try { take(); } catch (error) { noted("work left at the last close could not be taken up", error); } };
  const unreadable = (error: unknown): void => { noted("work left at the last close could not be taken up", error); };
  queueMicrotask(() => {
    if (closing) return;
    for (const turn of openTurns?.takeLeft(lastSavedOf, unreadable) ?? []) orNoted(() => { takeUp(turn); });
    orNoted(() => { desk.resume(); });
    for (const waiting of openTurns?.waitingLeft(unreadable) ?? []) orNoted(() => { takeUpWaiting(waiting); });
  });
  queueMicrotask(() => { void desk.seedAway().catch((error: unknown) => noted("the state of team members on other computers could not be read", error)); });
  const memoryFile = memoryPathsFor(resolve(options.cwd ?? process.cwd()), personalFolder(io.env, options.config)).user!;
  const accountMemory = runsInCloud(options, io.env) ? undefined : new AccountMemory({
    send: io.fetch,
    account: () => { const a = signedIn(); return a ? { server: a.server, token: a.token } : undefined; },
    identity: () => computerIdentity(computerKeyPath(io.env)),
    file: memoryFile,
    folder: stateDir(io.env),
    changed: () => { void tellAccountMemory(); },
    noted: (line) => { io.stderr.write(`navvied: ${line}\n`); },
  });
  const cloudMemory = runsInCloud(options, io.env) ? new CloudMemory(memoryFile, { write: (w) => say(main(), { ev: "memory.cloud.write", ...w }), notice: (msg) => say(main(), { ev: "notice", msg }) }) : undefined;
  if (cloudMemory) void cloudMemory.lock().then((key) => say(main(), { ev: "memory.cloud", key }), (error: unknown) => noted("account memory could not be asked for", error));
  const tellAccountMemory = async (): Promise<void> => {
    if (cloudMemory) { say(main(), { ev: "memory.account", ...cloudMemory.status() }); return; }
    if (!accountMemory) return;
    if (!signedIn()) { say(main(), { ev: "memory.account", state: "signed-out" }); return; }
    try { say(main(), { ev: "memory.account", ...await accountMemory.status() }); }
    catch (error) { say(main(), { ev: "memory.account", state: "waiting", error: whyOf(error) }); }
  };
  const syncAccountMemory = (): void => { void (cloudMemory?.changed() ?? accountMemory?.sync())?.catch((error: unknown) => noted("account memory could not be kept in step", error)); };
  let stopSyncingMemory: (() => void) | undefined;
  const watchMemory = (): void => {
    if ((!accountMemory && !cloudMemory) || stopSyncingMemory) return;
    const release = holdNotes([memoryFile]), stopHearing = onNotesTouched((files) => { if (touches(files, memoryFile)) syncAccountMemory(); });
    stopSyncingMemory = () => { stopHearing(); release(); };
  };
  const accountMemoryCommand = async (cmd: Command, reply: (line: string) => void): Promise<void> => {
    try {
      if (cmd.cmd === "memory.account.unlock") await accountMemory!.unlockCloud(cmd.id, cmd.code);
      else if (cmd.cmd === "memory.account.restart") await accountMemory!.restart();
    } catch (error) { reply(JSON.stringify(encoder.stamp({ ev: "error", msg: whyOf(error) }))); }
    await tellAccountMemory();
  };
  if (accountMemory || cloudMemory) watchMemory();
  if (accountMemory && signedIn()) syncAccountMemory();
  connect(main());
  queueMicrotask(() => { void refreshRemote().then((changed) => { if (changed) relistAll(); announceImportable(); }); });
  const watching = main().created || hubOptions.watch === false ? undefined : setInterval(() => { if (connect(main())) clearInterval(watching); }, WATCH_MS);
  watching?.unref?.();

  const listSessions = (lane: Lane, archived = false, page: { before?: number; limit?: number } = {}): SessionInfo[] => {
    const all = new Map<string, SessionInfo>();
    const mine = remote.filter((s) => (s.kind ?? "agent") === lane.kind);
    const tag = (s: SessionInfo): SessionInfo => (lane.kind === "chat" ? { ...s, kind: "chat" } : s);
    const here = [...new FileSessionStore(lane.storeDir).list(page.limit, page.before).map(tag), ...lane.journal.list(page.limit, page.before).map(tag)];
    const local = new Set(here.map((s) => s.id));
    for (const s of [...mine.map((s): SessionInfo => (local.has(s.id) ? s : { ...s, where: "cloud" })), ...here]) { const had = all.get(s.id); const winner = !had || s.updated > had.updated ? s : had; const other = had === winner ? s : had, project = winner.project ?? other?.project, imported = winner.imported ?? other?.imported; all.set(s.id, { ...winner, ...(project ? { project } : {}), ...(imported ? { imported } : {}) }); }
    const meta = lane.meta.read();
    const gone = new Set(meta.removed), pinned = new Set(meta.pinned), hidden = new Set(meta.archived), unread = new Set(meta.unread), finished = new Set(meta.done);
    const shown = [...all.values()].filter((s) => !gone.has(s.id) && hidden.has(s.id) === archived).map((s): SessionInfo => ({ ...s, ...(meta.titles[s.id] ? { title: meta.titles[s.id]! } : {}), ...(pinned.has(s.id) ? { pinned: true as const } : {}), ...(unread.has(s.id) ? { unread: true as const } : {}), ...(finished.has(s.id) ? { done: true as const } : {}), ...(archived ? { archived: true as const } : {}) }));
    const working = new Set([...lanes].filter((l) => l.kind === lane.kind && l.running).map(idOf));
    return shown.map((s) => (working.has(s.id) ? { ...s, running: true as const } : s)).sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || b.updated - a.updated);
  };
  const notCarried: string[] = [];
  carryOldAgents({ profiles: agentProfiles, teams: teamBook, conversations: deskConversations, named: titled, failed: (line, error) => { noted(line, error ?? new Error(line)); notCarried.push(line); }, logged: (line, error) => { noted(line, error ?? new Error(line)); } });
  desk.conversationsChanged();
  const adoptWatched = async (lane: Lane, id: string): Promise<void> => {
    const store = new FileSessionStore(lane.storeDir);
    if (store.load(id)) return;
    let items = lane.journal.items(id);
    if (!items?.length) { const account = signedIn(); if (account) items = (await getConversation(io.fetch, account, id).catch((error: unknown) => { noted("a conversation could not be fetched from the account", error); return undefined; }))?.items; }
    if (items?.length) { const kept = items; attempt("a watched conversation could not be saved", () => store.save(id, messagesOf(kept), CAME_FROM_ELSEWHERE)); }
  };
  const switchModel = (lane: Lane, id: string): Promise<void> | undefined => {
    const path = configPath(io.env, lane.options.config);
    const file = loadConfig(path, io.env);
    const target = checkTarget(file.ok ? file.value : null, envOf(lane), path, id, lane.kind === "chat");
    if (!target.ok) { say(lane, { ev: "error", msg: target.error }); return; }
    if (lane.running) { lane.switchTo = id; return; }
    return handOver(lane, id, target.program, file.ok ? file.value?.models[id]?.display?.name ?? id : id);
  };
  const handOver = async (lane: Lane, id: string, toProgram: boolean, name: string): Promise<void> => {
    await copies.renewed(idOf(lane) ?? "");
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
    if (!toProgram) keepModel(lane, conversation, { entry: id });
    say(lane, { ev: "notice", msg: handedOver(name) });
  };
  const openProgramSession = (lane: Lane, id: string): void => {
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
    const mine = new Map(listSessions(lane, false, EVERY_SESSION).concat(includeArchived ? listSessions(lane, true, EVERY_SESSION) : []).map((s) => [s.id, s]));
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
  const putAway = (lane: Lane): void => {
    const { created } = lane;
    lane.created = undefined;
    created?.dispose();
  };
  const handAgain = (lane: Lane, followed: string | undefined): void => {
    lane.running = false;
    lane.starting = false;
    const unread = [...lane.handed.values()];
    queueMicrotask(() => {
      for (const { command, grant } of unread) {
        if (!lane.handed.has(command.qid)) continue;
        if (isAnsweringNow(lane)) hand(lane, command, grant); else start(lane, { prompt: command, ...(grant ? { origin: grant } : {}) });
      }
      if (followed) desk.engineReplaced(followed);
    });
  };
  const restartLane = (lane: Lane, earlier?: string): { ok: true } | { ok: false; error: string } => {
    const followed = followedIn(lane);
    putAway(lane);
    const made = engineFor(lane, earlier);
    if (!made.ok) { lane.error = made.error; return { ok: false, error: made.error }; }
    lane.created = made.value;
    useVariant(lane);
    tellViewing(lane);
    if (!lane.findingItsFolder) handAgain(lane, followed);
    return { ok: true };
  };

  const fork = async (lane: Lane, id: string): Promise<void> => {
    const told = (ok: boolean, newId?: string, msg?: string): void => { say(lane, { ev: "forked", id, ...(newId ? { newId } : {}), ok, ...(msg ? { msg } : {}) }); };
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) { told(false, undefined, "That conversation was not found."); return; }
    const newId = randomUUID();
    const all = [...listSessions(lane, false, EVERY_SESSION), ...listSessions(lane, true, EVERY_SESSION)];
    const from = all.find((s) => s.id === id);
    const title = `${from?.title ?? "Conversation"} (fork)`.slice(0, 80);
    if (from?.where === "cloud") {
      told(false, undefined, "Bring it to this computer first, then fork it here.");
      return;
    } else {
      const store = new FileSessionStore(lane.storeDir);
      const items = lane.journal.items(id);
      const messages = store.load(id) ?? (items ? messagesOf(items) : null);
      if (!messages?.length) { told(false, undefined, "That conversation was not found on this computer."); return; }
      try { store.save(newId, messages, stateToCopy(store.state(id)) ?? CAME_FROM_ELSEWHERE); } catch { told(false, undefined, "The copy could not be saved."); return; }
      if (!lane.journal.copy(id, newId)) lane.journal.write(newId, items ?? historyOf(messages, 400));
      const model = keptModel(lane, id);
      if (model) lane.meta.mark((m) => { m.models[newId] = model; });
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
    const relist = (): void => { desk.conversationsChanged(); say(lane, sessionsPage(lane, false)); };
    const fresh = (over: Lane): boolean => {
      delete (over.options as { session?: string }).session;
      delete (over.options as { colleague?: string }).colleague;
      const again = restartLane(over);
      if (!again.ok) say(over, { ev: "error", msg: again.error });
      return again.ok;
    };
    if (cmd.cmd === "new") {
      if (cmd.folder !== undefined) {
        if (lane.kind === "chat") { say(lane, { ev: "error", msg: "A chat has no folder." }); return; }
        const path = folderBook.resolve(cmd.folder, resolve(lane.options.cwd ?? process.cwd()), namedFolders());
        if (!path) { say(lane, { ev: "error", msg: "That folder is not offered by this computer." }); return; }
        lane.options.cwd = path;
      }
      if (fresh(lane)) relist();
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
    if (isAnswering(lane.kind, cmd.id)) { say(lane, { ev: "error", msg: "Wait for the current reply to finish before deleting this conversation." }); return; }
    const open = lanesWith(lane.kind, cmd.id);
    const copy = copies.of(cmd.id);
    if (copy) void copies.drop(copy).catch(logFailure);
    for (const l of open) { turnOver(l); putAway(l); }
    new FileSessionStore(lane.storeDir).remove(cmd.id);
    lane.journal.remove(cmd.id);
    indexed(() => { searchIndexOf(lane)?.remove(cmd.id); meaningOf(lane)?.remove(cmd.id); });
    forgetCheckpoints(checkpointsDir(io.env), cmd.id);
    lane.artifacts.forget(cmd.id);
    drafts.set(cmd.id, "");
    lane.meta.update((m) => { delete m.titles[cmd.id]; delete m.models[cmd.id]; m.pinned = m.pinned.filter((x) => x !== cmd.id); if (!m.removed.includes(cmd.id)) m.removed.push(cmd.id); });
    const account = signedIn();
    if (account) void deleteConversation(io.fetch, account, cmd.id).catch((error: unknown) => noted("the conversation could not be deleted from the account", error));
    remote = remote.filter((s) => s.id !== cmd.id);
    if (lane.kind === primary) desk.conversationRemoved(cmd.id);
    if (open.some((l) => !fresh(l))) return;
    relist();
  };

  const cloudOnly = (): SessionInfo[] => remote.filter((s) => (s.source === "hosted" || s.source === "cloud") && !new FileSessionStore(laneFor(s.kind === "chat" ? "chat" : "agent").storeDir).load(s.id));
  let importableTold = -1;
  const announceImportable = (): void => {
    if (!signedIn()) return;
    const count = cloudOnly().length;
    if (count === importableTold) return;
    importableTold = count;
    say(main(), { ev: "importable", count });
  };

  const bringHome = async (account: Account, entry: SessionInfo, remove: boolean): Promise<boolean> => {
    const lane = laneFor(entry.kind === "chat" ? "chat" : "agent");
    const store = new FileSessionStore(lane.storeDir);
    if (!store.load(entry.id)) {
      const full = await getConversation(io.fetch, account, entry.id);
      if (!full?.items.length) return false;
      try { store.save(entry.id, messagesOf(full.items), CAME_FROM_ELSEWHERE); } catch (error) { noted("a conversation from the cloud could not be saved", error); return false; }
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
  const relistAll = (): void => { desk.conversationsChanged(); for (const lane of front.values()) tellSessions(lane); };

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
      say(main(), { ev: "error", msg: ACCOUNT_UNREACHED_SAID });
    }
    importableTold = -1;
    if (count) relistAll();
    announceImportable();
    if (count || !unreached) say(main(), { ev: "imported", count });
    return count;
  };

  const itemsOf = (lane: Lane, id: string): { items: readonly HistoryItem[]; project?: string } | undefined => {
    const store = new FileSessionStore(lane.storeDir);
    const messages = store.load(id);
    const items = lane.journal.items(id) ?? (messages ? historyOf(messages, MOST_HISTORY_ITEMS) : undefined);
    if (!items?.length) return undefined;
    const project = lane.journal.list(500).find((s) => s.id === id)?.project;
    return { items: items, ...(project ? { project } : {}) };
  };
  const dropLocal = (lane: Lane, id: string): void => {
    const open = lanesWith(lane.kind, id);
    for (const l of open) { turnOver(l); putAway(l); }
    new FileSessionStore(lane.storeDir).remove(id);
    lane.journal.remove(id);
    indexed(() => { searchIndexOf(lane)?.remove(id); meaningOf(lane)?.remove(id); });
    lane.meta.update((m) => { delete m.titles[id]; delete m.models[id]; m.pinned = m.pinned.filter((x) => x !== id); });
    for (const l of open) { delete (l.options as { session?: string }).session; restartLane(l); }
  };

  const computers = async (): Promise<AccountComputer[]> => {
    if (hubOptions.computers) return hubOptions.computers();
    const account = signedIn();
    return account ? listComputers(io.fetch, account) : [];
  };
  const relayAddress = (): string => hubOptions.relayUrl ?? io.env.NAVVIED_RELAY_URL ?? relayUrlFor(signedIn()?.server ?? "https://navvied.com");

  const transfer = async (lane: Lane, cmd: Extract<Command, { cmd: "move" | "copy" }>): Promise<void> => {
    const copy = cmd.cmd === "copy";
    const arrivesAs = copy && cmd.to !== "this" ? randomUUID() : cmd.id;
    const told = (ok: boolean, msg?: string): void => { say(lane, { ev: "moved", id: cmd.id, to: cmd.to, ok, ...(copy ? { copy: true } : {}), ...(ok && arrivesAs !== cmd.id ? { newId: arrivesAs } : {}), ...(msg ? { msg } : {}) }); };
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
    if (!copy && isAnswering(lane.kind, cmd.id)) { told(false, "Wait for the current reply to finish before moving this conversation."); return; }
    const title = lane.meta.read().titles[cmd.id] ?? titleOf(got.items);
    const parts = partsToSend(got.items);
    if (!parts.length) { told(false, `This conversation is too long to send to ${found.name}.`); return; }
    await connectThisComputer(io.fetch, account, keyFile).catch((error: unknown) => noted("this computer could not be connected to the account before sending", error));
    const sent = await talkToComputer({
      url: relayAddress(), computer: found.id, identity: () => computerIdentity(keyFile), timeoutMs: hubOptions.transferMs ?? 30_000,
      send: parts.map((items, part) => ({ cmd: "receive", id: arrivesAs, title, ...(got.project ? { project: got.project } : {}), updated: Date.now(), part, parts: parts.length, items, ...(lane.kind === "chat" ? { kind: "chat" } : {}) })),
      until: (e) => (e.ev === "received" && e.id === arrivesAs ? { ok: e.ok === true, ...(typeof e.msg === "string" ? { msg: e.msg } : {}) } : undefined),
    });
    if (!sent.ok) {
      told(false, sent.msg === "not-allowed" ? `${found.name} did not allow it.` : sent.msg === "no-answer" ? `${found.name} did not answer in time.` : sent.msg === "unreachable" ? `${found.name} is not reachable.` : `${found.name} could not save it: ${sent.msg ?? "unknown"}.`);
      return;
    }
    if (!copy) { dropLocal(lane, cmd.id); relistAll(); }
    told(true);
  };

  const arriving = new Map<string, { parts: (HistoryItem[] | undefined)[]; at: number; title: string; project?: string; updated: number }>();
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
    const items = entry.parts.flatMap((p) => p ?? []);
    if (!items.length) { said(false, "that conversation is empty"); return; }
    if (keepConversation(lane, cmd.id, items, { title: entry.title, updated: entry.updated, ...(entry.project ? { project: entry.project } : {}) }) === "failed") { said(false, "it could not be saved"); return; }
    relistAll();
    said(true);
  };

  const keepConversation = (lane: Lane, id: string, items: readonly HistoryItem[], arrived: { title: string; updated: number; project?: string; imported?: string }): "kept" | "here" | "failed" => {
    const store = new FileSessionStore(lane.storeDir);
    if (lane.journal.has(id) || store.load(id)) return "here";
    try {
      store.save(id, messagesOf(items), CAME_FROM_ELSEWHERE);
      store.stamp(id, arrived.updated);
    } catch (error) { noted("a conversation that arrived could not be saved", error); return "failed"; }
    lane.journal.write(id, items, { updated: arrived.updated, ...(arrived.project ? { project: arrived.project } : {}), ...(arrived.imported ? { imported: arrived.imported } : {}) });
    if (arrived.title !== titleOf(items)) keepTitle(lane, id, arrived.title.slice(0, 80));
    indexed(() => { searchIndexOf(lane)?.put(id, arrived.title, arrived.updated, items); });
    return "kept";
  };

  const laneMemoryPaths = (lane: Lane): MemoryAt["paths"] => memoryPathsFor(resolve(lane.options.cwd ?? process.cwd()), personalFolder(io.env, lane.options.config), idOf(lane));
  const tellNotes = (change: NotesChange): void => {
    for (const lane of lanes) {
      const told = lane.notesShown ? laneChange(laneMemory(lane), change) : undefined;
      if (!told) continue;
      const line = JSON.stringify(encoder.stamp(lane.kind === "agent" ? told : { ...told, kind: lane.kind }));
      for (const c of windowsOn(lane)) tell(c, { line, hereOnly: false });
    }
  };
  const stopTellingNotes = onNotesChanged(tellNotes);
  const showNotes = (lane: Lane): void => { lane.notesShown = true; };
  const laneMemory = (lane: Lane): MemoryAt => memoryAt({ memory: () => laneMemoryPaths(lane), importPlace: () => importPlaceOf(lane) });
  const importPlaceOf = (lane: Lane): ImportPlace => ({ home: homeFrom(io.env), cwd: resolve(lane.options.cwd ?? process.cwd()), folder: personalFolder(io.env, lane.options.config), env: io.env, windows: process.platform === "win32" });
  const keeperOf = (lane: Lane): Keeper => {
    const meta = lane.meta.read(), decided = new Set([...meta.skipped, ...meta.removed]);
    return {
      has: (id) => decided.has(id) || lane.journal.has(id) || new FileSessionStore(lane.storeDir).has(id),
      keep: (id, session, from) => keepConversation(lane, id, session.items, { title: session.title ?? titleOf(session.items), updated: session.updated, imported: from, ...(session.project ? { project: session.project } : {}) }) === "kept",
      skip: (id) => { orSaid(lane, () => { lane.meta.update((m) => { if (!m.skipped.includes(id)) m.skipped.push(id); }); }); },
    };
  };
  const importSources = (lane: Lane): EngineEvent => ({ ev: "import.sources", items: importableSessions(importPlaceOf(lane), keeperOf(lane)) });
  const importFromProgram = async (lane: Lane, from: string): Promise<void> => {
    if (runsInCloud(main().options, io.env)) { say(lane, { ev: "error", msg: ONLY_ON_A_COMPUTER }); return; }
    const done = await importSessions(importPlaceOf(lane), from, keeperOf(lane));
    if (!done) { say(lane, { ev: "error", msg: "There is nothing to bring in from there." }); return; }
    if (done.added) relistAll();
    say(lane, { ev: "imported", count: done.added, from: done.name, ...(done.notKept ? { notKept: done.notKept } : {}) });
  };
  const exportOf = (lane: Lane, id: string, format: ExportFormat): EngineEvent => {
    const store = new FileSessionStore(lane.storeDir), messages = store.load(id);
    const items = lane.journal.items(id) ?? (messages ? historyOf(messages, MOST_HISTORY_ITEMS) : undefined);
    if (!items?.length) return { ev: "error", msg: "That conversation was not found on this computer." };
    const project = lane.journal.list(500).find((s) => s.id === id)?.project, imported = lane.journal.imported(id);
    const made = exportConversation({ id, title: lane.meta.read().titles[id] ?? titleOf(items), items, ...(project ? { project } : {}), ...(imported ? { imported } : {}) }, format);
    return { ev: "exported", id, format, name: made.name, text: made.text };
  };

  const scheduleItems = (): ScheduleInfo[] => schedules.list().map((j): ScheduleInfo => {
    const next = nextDue(j, Date.now());
    const kind: SessionKind = j.kind === "chat" ? "chat" : "agent";
    return { id: j.id, title: j.title ?? (j.prompt.length > 60 ? `${j.prompt.slice(0, 59)}…` : j.prompt), prompt: j.prompt, cron: timingText(j), when: whenOf(j), ...(j.tz ? { tz: j.tz } : {}), ...(next ? { next } : {}), ...(j.lastRun ? { last: j.lastRun } : {}), ...(j.lastCode !== undefined ? { lastCode: j.lastCode } : {}), enabled: !j.disabled, ...(kind === "agent" ? { folder: { id: folderId(j.cwd), name: basename(j.cwd) || j.cwd } } : {}), kind, mode: j.mode, ...(runner.running(j.id) ? { running: true as const } : {}), ...(j.runs?.[0]?.unknown ? { lastUnknown: true as const } : {}), ...(j.missed ? { missed: j.missed } : {}), ...(j.off ? { off: j.off } : {}) };
  });
  const NO_COMPUTER: ComputerState = { on: false, step: "unavailable", permissions: [], reason: "Computer use needs the desktop app." };
  const computerPort = hubOptions.computer?.(() => { void tellComputer(); }) ?? wired?.port;
  const tellComputer = async (lane: Lane = main()): Promise<void> => {
    const state = await (computerPort?.state() ?? Promise.resolve(NO_COMPUTER)).catch((): ComputerState => ({ ...NO_COMPUTER, reason: "The screen helper did not answer." }));
    say(lane, { ev: "computer.state", ...state, ...(state.on && !state.control ? { control: "agent" as const } : {}) });
  };
  const listSchedules = (): void => {
    scheduleWatch.hold(schedules.list().flatMap((job) => (job.off ? [] : job.origins ?? [])));
    say(main(), { ev: "schedules", items: scheduleItems() });
  };
  const tellSchedules = (): void => { orSaid(main(), listSchedules); };
  const scheduleWatch = new OriginWatch(originBook, () => tellSchedules());
  const refreshModels = async (): Promise<void> => {
    const account = options.sandboxed ? undefined : signedIn();
    if (!account) return;
    const file = hostedModelsPath(io.env);
    const got = await refreshHosted(io.fetch, account, file);
    if (got.signedOut) say(main(), { ev: "notice", msg: got.signedOut });
    if (got.changed && signedIn()?.token === account.token) pushModels();
  };
  void refreshModels();

  const jobFolder = (id: string | undefined): string | undefined => (id === undefined ? resolve(main().options.cwd ?? process.cwd()) : folderBook.resolve(id, resolve(main().options.cwd ?? process.cwd()), namedFolders()));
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
      const made = schedules.add({ ...(cmd.when ? fieldsOf(cmd.when) : { cron: cmd.cron }), ...(cmd.tz ? { tz: cmd.tz } : {}), prompt: cmd.prompt, cwd, ...(cmd.mode ? { mode: cmd.mode } : {}), ...(cmd.title ? { title: cmd.title } : {}), ...(chat ? { kind: "chat" as const } : {}) }, Date.now(), startedFor, "person");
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
      const { refused } = runner.startDue();
      const runs = runner.takeDue();
      asker.answer(refused.length ? refused.map((e) => e.message).join(" ") : undefined, runs.map((run) => run.id));
      return Promise.all(runs.map((run) => run.ended.then((ended) => { asker.ended(ended); })));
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
    const changed = schedules.update(cmd.id, { ...(cmd.title !== undefined ? { title: cmd.title } : {}), ...(cmd.when ? fieldsOf(cmd.when) : cmd.cron !== undefined ? { cron: cmd.cron } : {}), ...(cmd.tz ? { tz: cmd.tz } : {}), ...(cmd.prompt !== undefined ? { prompt: cmd.prompt } : {}), ...(cmd.mode ? { mode: cmd.mode } : {}), ...(cwd ? { cwd } : {}), ...(cmd.enabled !== undefined ? { enabled: cmd.enabled } : {}) }, Date.now(), startedFor, "person");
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
    if (stale) { mediaSeen = { media: mediaHere(), at: Date.now() }; void mediaSeen.media.refresh().then(() => { for (const l of front.values()) tellTools(l); }); }
    return mediaSeen!.media;
  };
  const mediaSetup = mediaSetups({
    io, inCloud: () => runsInCloud(main().options, io.env), configFile: () => configPath(io.env, options.config),
    ...(hubOptions.probe ? { probe: hubOptions.probe } : {}),
    tell: (e) => { say(main(), e); },
    changed: () => { mediaSeen = undefined; for (const l of front.values()) tellTools(l); },
  });
  for (const id of mediaSetup.ids) toolSetups.set(id, (_lane, mode) => { mediaSetup.start(id, mode); });
  if (wired) toolSetups.set("computer", (lane) => { void wired.setup((e) => { say(lane, e); });});
  toolSetups.set("browser", (lane) => { say(lane, findChrome(io.env) ? { ev: "tool.setup", id: "browser", state: "done" } : { ev: "tool.setup", id: "browser", state: "unavailable", error: "No browser was found on this computer." }); });
  const toolAvailability: Availability = (row) => (row.id === "browser" && !findChrome(io.env) ? "needs-setup" : row.id === "computer-use" && wired && (wired.port.step === "install" || wired.port.step === "permissions") ? "needs-setup" : ROW_NEED[row.id] && !media().has(ROW_NEED[row.id]!) ? "needs-setup" : undefined);
  const listAllTools = (lane: Lane): void => { const items = listTools(pluginState, toolUsage); say(lane, { ev: "tools", items, sets: listSets(items), entries: listEntries(pluginState, toolUsage, undefined, toolAvailability, new Set(toolSetups.keys())), categories: CATEGORIES.map((c) => ({ ...c })), backends: listBackends(terminalState, terminalConfig()), sandbox: sandboxInfo(sandboxSetting(sandboxState, sandboxConfig())) }); };
  const tellTools = (lane: Lane): void => { orSaid(lane, () => { listAllTools(lane); }); };
  const pluginItems = () => {
    const file = configPath(io.env, options.config), folder = personalFolder(io.env, options.config), cwd = resolve(main().options.cwd ?? process.cwd()), f = loadConfig(file, io.env);
    const places = pluginPlaces(folder);
    const trust = projectTrustFor(io.env);
    return listPlugins(pluginState, f.ok ? f.value : null, userSkillsDir(folder), cwd, { packs: readPacks(folder, places.lock, cwd), trust, lock: places.lock });
  };
  const tellProviders = (lane: Lane = main()): void => {
    const file = loadConfig(configPath(io.env, lane.options.config));
    const items = reportOf(PROVIDERS, file.ok ? (file.value?.providers ?? {}) : {});
    for (const e of PROVIDERS) {
      if (!e.adc) continue;
      const credential = "file" in findCredentialFile(e.adc, io.env);
      const at = items.findIndex((i) => i.id === e.id);
      if (at >= 0) items[at] = { ...items[at]!, credential }; else items.push({ id: e.id, key: false, credential });
    }
    say(main(), { ev: "providers", items });
  };
  let joined = signedIn();
  const signedInHere = async (account: Account): Promise<void> => { joined = account; await hubOptions.onSignedIn?.(account); };
  const signedOutHere = async (account: Account): Promise<void> => { joined = undefined; await hubOptions.onSignOut?.(account); };
  const accountRefreshed = async (): Promise<void> => {
    const now = signedIn(), before = joined;
    if (now?.token === before?.token) return;
    if (now) await signedInHere(now); else if (before) await signedOutHere(before);
    pushModels();
  };
  const accountsPage = accounts({
    io,
    inCloud: () => runsInCloud(main().options, io.env),
    account: signedIn,
    tell: (e) => say(main(), e),
    models: { save: (name, entry) => { saveModel(configPath(io.env, options.config), name, entry); }, remove: (name) => { removeModel(configPath(io.env, options.config), name); }, entries: () => { const path = configPath(io.env, options.config), file = loadConfig(path, io.env); const value = file.ok ? file.value : null; return { models: value?.models ?? {}, inUse: main().options.model ?? value?.default }; } },
    session: {
      paths: () => ({ account: accountPath(io.env, options.config), models: hostedModelsPath(io.env), log: (line: string) => { io.stderr.write(`${line}\n`); }, onSignedIn: signedInHere, onSignOut: signedOutHere }),
      server: () => io.env.NAVVIED_SERVER ?? DEFAULT_SERVER,
      label: () => computerName(),
      changed: () => { pushModels(); },
    },
  });
  const mcpSignins = mcpSignin({
    inCloud: () => runsInCloud(main().options, io.env),
    tell: (e) => say(main(), e),
    servers: () => { const f = loadConfig(configPath(io.env, options.config), io.env); return f.ok ? (f.value?.mcp ?? {}) : {}; },
    store: new OAuthStore(mcpAuthPath(io.env, options.config)),
  });
  const local = localModels({
    io,
    startServer: servers?.start,
    ...(hubOptions.probe ? { probe: hubOptions.probe } : {}),
    inCloud: () => runsInCloud(main().options, io.env),
    hubToken: () => { const f = loadConfig(configPath(io.env, options.config)); return f.ok ? f.value?.providers?.[MODEL_HUB.tokenProvider]?.key : undefined; },
    tell: (e) => say(main(), e),
    refused: (error) => { sayRefused(main(), error); },
    models: {
      add: (name, entry) => { saveModel(configPath(io.env, options.config), name, entry); pushModels(); },
      refresh: () => { pushModels(); },
    },
  });
  runningLocal = local.running;
  if (hubOptions.engine) queueMicrotask(() => { runner.keepTime(); });
  const tellEndpoints = (lane: Lane = main()): void => {
    const file = loadConfig(configPath(io.env, lane.options.config));
    say(main(), { ev: "endpoints", items: reportEndpoints(file.ok ? file.value?.endpoints : undefined) });
  };
  const tellPlugins = (): void => { say(main(), { ev: "plugins", items: pluginItems() }); };
  const comparisons = new Comparisons();
  const review = (lane: Lane = main()): Review => {
    const folder = personalFolder(io.env, options.config), cwd = resolve(lane.options.cwd ?? main().options.cwd ?? process.cwd()), trust = projectTrustFor(io.env, lane.options.trust ? cwd : undefined);
    return {
      cwd,
      ...(lane.kind === "chat" ? { chat: true as const } : {}),
      memory: memoryPathsFor(cwd, folder, idOf(lane)),
      book: new SkillBook({ user: userSkillsDir(folder), project: join(projectRootOf(cwd, homeFrom(io.env)), ".navvied", "skills"), ledger: skillLedgerPath(io.env) }, Date.now, (s) => trust.answer(s, true)),
      trust,
      skills: () => loadSkills({ user: userSkillsDir(folder), project: trustedSkillDirs(cwd, trust) }),
      packs: () => readPacks(folder, pluginPlaces(folder).lock, cwd),
      teamNotes: () => desk.teamPending(),
      ...(lane.created?.compare ? { compare: lane.created.compare, running: comparisons, ...(idOf(lane) !== undefined ? { lane: idOf(lane)! } : {}), ...(lane.created.compareEstimates ? { estimates: true as const } : {}) } : {}),
    };
  };

  const askTrustAgain = (lane: Lane): void => {
    const told = skillReview(review(lane)), waiting = told.items.some((i) => i.id === told.project?.id);
    if (!waiting || told.project?.key === lane.trustAsked) return;
    lane.trustAsked = told.project?.key;
    say(lane, told);
  };

  const logFailure = (error: unknown): string => reportedFailure(error, "a command could not be carried out", (line) => { io.stderr.write(line); });
  if (hubOptions.engine) void copies.renewWorktreeCopies(logFailure);
  const devicesEvent = (from: Client | undefined, extra: { without?: string; failed?: string } = {}): string =>
    JSON.stringify({ ev: "devices", items: listedFor((devices?.list() ?? []).filter((d) => d.id !== extra.without), from?.grant?.id), ...(extra.failed ? { failed: extra.failed } : {}) });
  const answerDevices = async (cmd: Extract<Command, { cmd: "devices" | "devices.remove" }>, reply: (text: string) => void, from?: Client): Promise<void> => {
    const answer = (extra?: { without?: string; failed?: string }): unknown => (from ? sendTo(from, devicesEvent(from, extra)) : reply(devicesEvent(from, extra)));
    if (cmd.cmd === "devices") { answer(); return; }
    if (!devices || !mayRemove(cmd.id) || !devices.list().some((d) => d.id === cmd.id)) { answer({ failed: cmd.id }); return; }
    const itself = from?.grant?.id === cmd.id;
    if (itself) await answer({ without: cmd.id });
    try { devices.remove(cmd.id); } catch (error) { answer({ failed: cmd.id }); throw error; }
    if (!itself && (!from || asked.getStore()?.by === from)) answer();
  };
  const atWork = (): boolean => runner.busy || [...lanes].some((lane) => isAnsweringNow(lane) || helpersOf(lane) > 0 || lane.created?.engine.busy);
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
  const isADevice = (c: Client): boolean => c.leaves === true && c.grant !== undefined;
  const deviceLabel = (c: Client | undefined): string | undefined => (c && isADevice(c) ? deviceStore.list().find((d) => d.id === c.grant!.id)?.label ?? "Another device" : undefined);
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

  const run = (text: string, send: (text: string) => void, from?: Client): Promise<unknown> | undefined => {
    const req = requestIdOf(text);
    const reply = req === undefined ? send : (line: string): void => send(withRequestId(line, req));
    const told = (error: unknown): void => {
      if (!(error instanceof NotSaved)) {
        reply(JSON.stringify({ ev: "error", msg: `Something went wrong (reference ${logFailure(error)}).` }));
        return;
      }
      reply(JSON.stringify({ ev: "error", msg: !from || isAtThisComputer(from) ? `${error.message} (${error.path})` : error.message }));
    };
    const work = (): Promise<unknown> | undefined => { try { return carryOut(text, reply, from, told)?.catch(told); } catch (error) { told(error); return undefined; } };
    return from && req !== undefined && isAtThisComputer(from) ? asked.run({ by: from, req }, work) : work();
  };

  const carryOut = (text: string, reply: (text: string) => void, from: Client | undefined, told: (error: unknown) => void, aimed = false): Promise<unknown> | undefined => {
    const parsed = parseCommand(text);
    if (!parsed.ok) { reply(JSON.stringify({ ev: "error", msg: `bad command: ${parsed.error}` })); return; }
    const word = parsed.value.cmd === "window" ? parsed.value.questions : parsed.value.cmd === "prompt" ? parsed.value.questions : undefined;
    if (from && word !== undefined && clients.has(from)) { if (word) answering.add(from); else answering.delete(from); }
    if (parsed.value.cmd === "window") return;
    if (from?.grant && !originBook.allows([from.grant.id])) return;
    if (from && !isAtThisComputer(from) && createsLastingAccess(parsed.value) && !(isADevice(from) && A_DEVICE_MAY_KEEP.has(parsed.value.cmd))) { reply(JSON.stringify({ ev: "error", msg: KEPT_HERE_SAID })); return; }
    if (parsed.value.cmd === "devices" || parsed.value.cmd === "devices.remove") { void answerDevices(parsed.value, reply, from).catch(told); return; }
    if (parsed.value.cmd === "engine.stop") { answerStop(parsed.value, reply, from); return; }
    if (parsed.value.cmd === "device.answer") {
      const waiting = deviceQuestions.get(parsed.value.id);
      if (!waiting) { reply(JSON.stringify({ ev: "error", msg: "This question is no longer open." })); return; }
      waiting.settle(parsed.value.choice);
      return;
    }
    if (from && clients.has(from) && away.isAway(from) && !away.staysHere(parsed.value.cmd)) { away.forward(from, text); return; }
    if ((parsed.value.cmd === "places" || parsed.value.cmd === "place" || parsed.value.cmd === "place.add" || parsed.value.cmd === "place.remove") && runsInCloud(options, io.env)) { reply(JSON.stringify({ ev: "error", msg: NO_SERVERS_IN_THE_CLOUD })); return; }
    if (parsed.value.cmd === "places") { reply(JSON.stringify(encoder.stamp(placesOf()))); return; }
    if (parsed.value.cmd === "place.add") {
      const made = placeBook.add(parsed.value);
      reply(JSON.stringify("error" in made ? { ev: "error", msg: made.error } : encoder.stamp(placesOf(made.id))));
      return;
    }
    if (parsed.value.cmd === "place.remove") {
      if (!placeBook.remove(parsed.value.id)) { reply(JSON.stringify({ ev: "error", msg: "That server is not on this computer's list." })); return; }
      reply(JSON.stringify(encoder.stamp(placesOf())));
      return;
    }
    if (parsed.value.cmd === "place.answer") {
      if (!from || !away.answer(from, parsed.value.id, parsed.value.no ? undefined : parsed.value.text ?? "")) reply(JSON.stringify({ ev: "error", msg: "This question is no longer open." }));
      return;
    }
    if (parsed.value.cmd === "place") {
      if (!from || !clients.has(from)) { reply(JSON.stringify({ ev: "error", msg: "Only a window can work on a server." })); return; }
      const refused = away.goTo(from, parsed.value.id, parsed.value.folder);
      if (refused) reply(JSON.stringify({ ev: "error", msg: refused }));
      return;
    }
    if (parsed.value.cmd === "view") {
      if (!from || !clients.has(from)) { reply(JSON.stringify({ ev: "error", msg: "Only a window can look at a conversation." })); return; }
      if (parsed.value.env?.[TOOL_SHELL]) from.toolShell = true;
      if (parsed.value.trust && from.toolShell) { reply(JSON.stringify({ ev: "error", msg: TRUSTED_BY_YOU_ONLY })); return; }
      reply(viewingOf(openView(parsed.value, from)));
      return;
    }
    if (parsed.value.cmd === "web.link") {
      const made = webPort?.(parsed.value.site) ?? { error: "This engine serves no page." };
      reply(JSON.stringify("error" in made ? { ev: "error", msg: made.error } : { ev: "web.link", ...made }));
      return;
    }
    if (parsed.value.cmd === "account.refresh") return accountRefreshed();
    if (parsed.value.cmd === "remote.link") {
      const port = hubOptions.linkPort;
      if (!port) { reply(JSON.stringify({ ev: "error", msg: "This engine makes no links." })); return; }
      void port.pair(parsed.value.label).then((made) => reply(JSON.stringify({ ev: "remote.link", ...made }))).catch(told);
      return;
    }
    const looked = laneOf(from, parsed.value.kind ?? primary);
    const opens = parsed.value.cmd === "load" || parsed.value.cmd === "new";
    const windows = from && clients.has(from) ? [from] : windowsOn(looked);
    if (parsed.value.cmd === "prompt" && parsed.value.fresh && !aimed) {
      const { fresh: _fresh, conversation: _conversation, ...prompt } = parsed.value;
      return Promise.resolve(carryOut(JSON.stringify({ cmd: "new", kind: looked.kind }), reply, from, told, true)).then(() => carryOut(JSON.stringify(prompt), reply, from, told, true));
    }
    if (parsed.value.cmd === "prompt" && parsed.value.conversation && !aimed && idOf(looked) !== undefined && idOf(looked) !== parsed.value.conversation) {
      const prompt = parsed.value;
      return Promise.resolve(carryOut(JSON.stringify({ cmd: "load", id: prompt.conversation, kind: looked.kind }), reply, from, told, true)).then(() => carryOut(JSON.stringify(prompt), reply, from, told, true));
    }
    if (parsed.value.cmd === "load") {
      const there = lanesWith(looked.kind, parsed.value.id).sort((a, b) => Number(b === looked) - Number(a === looked))[0];
      if (there) { turnTo(windows, there); showTo(windows, there); return; }
    }
    if (parsed.value.cmd === "history") { const { id, before, limit } = parsed.value; reply(JSON.stringify(encoder.stamp({ ev: "history", id, ...looked.journal.page(id, before, limit) }))); return; }
    const command = parsed.value;
    const lane = opens ? laneToOpenIn(looked, windows) : looked;
    const now = parsed.value.cmd === "new" && !lane.created ? undefined : connect(lane);
    if (parsed.value.cmd === "sessions") {
      const archived = parsed.value.archived === true;
      say(lane, sessionsPage(lane, archived, parsed.value.before));
      return refreshRemote().then((changed) => { if (changed) tellSessions(lane, archived); announceImportable(); });
    }
    if (parsed.value.cmd === "import.sources") { reply(JSON.stringify(encoder.stamp(runsInCloud(main().options, io.env) ? { ev: "error", msg: ONLY_ON_A_COMPUTER } : importSources(lane)))); return; }
    if (parsed.value.cmd === "export") { reply(JSON.stringify(encoder.stamp(exportOf(lane, parsed.value.id, parsed.value.format)))); return; }
    if (parsed.value.cmd === "import" && parsed.value.from) return importFromProgram(lane, parsed.value.from);
    if (parsed.value.cmd === "import") { if (!signedIn()) { say(lane, { ev: "error", msg: "Sign in to bring conversations from the cloud." }); return; } return importHosted(parsed.value.ids); }
    if (parsed.value.cmd === "move" || parsed.value.cmd === "copy") return transfer(lane, parsed.value);
    if (parsed.value.cmd === "memory.cloud.unlock" || parsed.value.cmd === "memory.cloud.records" || parsed.value.cmd === "memory.cloud.refused") {
      if (!cloudMemory) { say(lane, { ev: "error", msg: "Account memory is unlocked only for a cloud session." }); return; }
      return cloudMemory.handle(parsed.value).then(tellAccountMemory, (error: unknown) => { reply(JSON.stringify(encoder.stamp({ ev: "error", msg: whyOf(error) }))); });
    }
    if (parsed.value.cmd === "memory.account" && cloudMemory) return tellAccountMemory();
    if (parsed.value.cmd === "memory.account" || parsed.value.cmd === "memory.account.unlock" || parsed.value.cmd === "memory.account.restart") {
      if (!accountMemory) { say(lane, { ev: "error", msg: "Memory across computers is kept by a computer, not in the cloud." }); return; }
      return accountMemoryCommand(parsed.value, reply);
    }
    if (isScheduleCommand(parsed.value)) return schedule(lane, parsed.value, from?.grant ? [from.grant.id] : [], runAskerOf(reply, !from || isAtThisComputer(from)));
    if (parsed.value.cmd === "memory.list") showNotes(lane);
    const page = pageCommand(parsed.value, { env: io.env, ...(lane.options.config ? { flag: lane.options.config } : {}), memory: () => laneMemoryPaths(lane), shelf, inCloud: () => runsInCloud(main().options, io.env), plugins: () => ({ ev: "plugins", items: pluginItems() }), today: () => new Date().toISOString().slice(0, 10), importPlace: () => importPlaceOf(lane), fetch: io.fetch, agents: { teams: teamBook, desk, ...(from?.computer ? { computer: from.computer } : {}) } });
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
    if (closing && ((parsed.value.cmd === "memory.pending" && parsed.value.action === "compare") || (parsed.value.cmd === "skill.review" && parsed.value.compare))) return;
    if (parsed.value.cmd === "memory.pending" && parsed.value.action === "compare" && parsed.value.id) { const r = review(lane); void compareMemory(r, parsed.value.id).then((said) => { for (const e of said) say(lane, e); }, (e: unknown) => { say(lane, { ev: "error", msg: e instanceof Error ? e.message : String(e) }); }); say(lane, memoryPending(r)); return; }
    if (parsed.value.cmd === "memory.pending" && parsed.value.action === "stop" && parsed.value.id) { for (const e of stopMemoryComparing(review(lane), parsed.value.id)) say(lane, e); return; }
    if (parsed.value.cmd === "memory.pending") { const r = review(lane), c = parsed.value; for (const e of c.action && c.id ? answerMemory(r, desk.decideNote(PERSON_CALLER, r.memory, c.id, c.action === "accept", new Date().toISOString().slice(0, 10))) : [memoryPending(r)]) say(lane, e); return; }
    if (parsed.value.cmd === "skill.review" && parsed.value.compare && parsed.value.id) { const r = review(lane); void compareSkillChange(r, parsed.value.id).then((said) => { for (const e of said) say(lane, e); }, (e: unknown) => { say(lane, { ev: "error", msg: e instanceof Error ? e.message : String(e) }); }); say(lane, skillReview(r)); return; }
    if (parsed.value.cmd === "skill.review" && parsed.value.stop && parsed.value.id) { for (const e of stopSkillComparing(review(lane), parsed.value.id)) say(lane, e); return; }
    if (parsed.value.cmd === "skill.review" && parsed.value.id?.startsWith("trust:") && parsed.value.accept !== undefined && from?.toolShell) { say(lane, { ev: "error", msg: TRUSTED_BY_YOU_ONLY }); return; }
    if (parsed.value.cmd === "skill.review") { const r = review(lane), c = parsed.value; for (const e of c.id && c.accept !== undefined ? answerSkill(r, c.id, c.accept) : [skillReview(r)]) say(lane, e); return; }
    if (parsed.value.cmd === "skill.rollback") { for (const e of rollbackSkill(review(lane), parsed.value.id)) say(lane, e); return; }
    if (parsed.value.cmd === "providers") { tellProviders(lane); return; }
    if (local.command(parsed.value)) return;
    if (accountsPage.command(parsed.value)) return;
    if (mcpSignins.command(parsed.value)) return;
    if (parsed.value.cmd === "endpoints" || parsed.value.cmd === "endpoint.save" || parsed.value.cmd === "endpoint.remove" || parsed.value.cmd === "endpoint.models") {
      const cmd = parsed.value;
      const path = configPath(io.env, lane.options.config);
      const file = loadConfig(path);
      const fail = (msg: string): void => { say(lane, { ev: "error", msg }); };
      if (!file.ok) { fail(file.error); return; }
      if (cmd.cmd === "endpoints") { tellEndpoints(lane); return; }
      if (main().options.sandboxed || file.value?.webProxy) { fail(ONLY_ON_A_COMPUTER); return; }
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
        tellEndpoints(lane);
        pushModels();
        return;
      }
      const named = cmd.name.trim() || (() => { try { return new URL(cmd.baseUrl).host; } catch { return ""; } })();
      if (!named) { fail("Give this provider a name."); return; }
      const id = cmd.id ?? newEndpointId(named, Object.keys(known));
      const key = cmd.key === undefined ? known[id]?.key : cmd.key === "" ? undefined : cmd.key;
      const keep = (api: EndpointRecord["api"]): void => {
        const by = deviceLabel(from);
        const written = saveEndpoint(path, id, { name: named, baseUrl: cmd.baseUrl, api, ...(key ? { key } : {}), models: cmd.models, ...(by ? { addedBy: by } : {}) });
        if (!written.ok) { fail(written.error); return; }
        if (by) tellOwners(noticeLine("warning", `${by} saved the model provider "${named}" (${cmd.baseUrl}).`));
        tellEndpoints(lane);
        pushModels();
      };
      if (cmd.api !== "auto") { keep(cmd.api); return; }
      return detectApi(io.fetch, cmd.baseUrl, headersFor(key), API_STYLES).then((got) => { if ("error" in got) fail(got.error); else keep(got.api); });
    }
    if (parsed.value.cmd === "provider.save" || parsed.value.cmd === "provider.remove" || parsed.value.cmd === "provider.models" || parsed.value.cmd === "provider.use") {
      const cmd = parsed.value;
      const path = configPath(io.env, lane.options.config);
      const file = loadConfig(path);
      const fail = (msg: string): void => { say(lane, { ev: "error", msg }); };
      const entry = PROVIDERS.find((p) => p.id === cmd.id);
      if (!file.ok) { fail(file.error); return; }
      if (main().options.sandboxed || file.value?.webProxy) { fail(ONLY_ON_A_COMPUTER); return; }
      if (!entry) { fail("That provider is not known."); return; }
      const before = file.value?.providers?.[entry.id];
      if (cmd.cmd === "provider.save" || cmd.cmd === "provider.remove") {
        const next = cmd.cmd === "provider.remove" ? { saved: undefined } : mergeSaved(entry, before, cmd);
        if ("error" in next) { fail(next.error); return; }
        const commit = (): boolean => {
          const written = saveProvider(path, entry.id, next.saved);
          if (!written.ok) { fail(written.error); return false; }
          tellProviders(lane);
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
    if (parsed.value.cmd === "load" && now) {
      const id = parsed.value.id, copy = copies.of(id), chosen = chosenModel(lane.kind, id, lane.options.config), on = modelOn(lane);
      const another = chosen !== undefined && (chosen.entry !== on?.entry || chosen.variant !== on.variant), stranger = lane.options.colleague !== undefined && lane.options.colleague !== id;
      if (chosen) lane.options.model = chosen.entry;
      if (stranger) delete (lane.options as { colleague?: string }).colleague;
      if (chosen ? chosen.program : now.program) { openProgramSession(lane, id); return; }
      return copies.renewed(id).then(() => adoptWatched(lane, id)).then(() => {
        if (copy && lane.kind === "agent") lane.options.cwd = copy.path;
        if ((copy && lane.kind === "agent") || another || stranger) { lane.options.session = id; restartLane(lane); }
        lane.created?.engine.handle({ cmd: "load", id });
        if (copy && lane.kind === "agent") sayIn(lane, { ev: "copy", state: "made", folder: copy.path, branch: copy.branch });
        const left = copies.leftAsItIs(id);
        if (left) say(lane, { ev: "notice", msg: left });
      });
    }
    if (parsed.value.cmd === "model" && now && lane.engineModels && !lane.engineModels.has(parsed.value.id)) return switchModel(lane, parsed.value.id);
    if (parsed.value.cmd === "model" && now) {
      now.engine.handle(parsed.value);
      const id = idOf(lane), picked = parsed.value.id;
      if (!now.program && lane.engineModels?.has(picked)) lane.options.model = picked;
      if (id !== undefined && lane.engineModels?.has(picked) && lane.journal.items(id)?.length) keepModel(lane, id, now.program ? { entry: now.entry, ...(picked === DEFAULT_MODEL || picked === now.entry ? {} : { variant: picked }) } : { entry: picked });
      return;
    }
    if (parsed.value.cmd === "approve" && parsed.value.pattern) {
      const saved = rememberBashPattern(configPath(io.env, lane.options.config), parsed.value.pattern);
      if (!saved.ok) say(lane, { ev: "error", msg: saved.error });
    }
    if (command.cmd === "copy.merge" || command.cmd === "copy.drop") return fromTheCopy(lane, command.cmd);
    if (now && command.cmd === "prompt" && lane.kind === "agent") askTrustAgain(lane);
    if (now && command.cmd === "prompt" && !isAnsweringNow(lane)) {
      start(lane, { prompt: byThePerson(lane, command, from?.grant?.id), ...(from?.grant ? { origin: from.grant.id } : {}) });
      return;
    }
    if (command.cmd === "prompt" && from?.grant) lane.origins?.add(from.grant.id);
    const given = now && command.cmd === "prompt" ? byThePerson(lane, command, from?.grant?.id) : command;
    const handOver = (): void => { hand(lane, given, from?.grant?.id); };
    if (now && STARTS_WORK.has(command.cmd)) asked.exit(handOver); else if (now) handOver();
    else if (parsed.value.cmd === "prompt") { say(lane, { ev: "error", msg: noModel(lane) }); say(lane, { ev: "done", stop: "error" }); }
  };

  const hub: Hub = {
    serveDevices,
    notify,
    noticeOver(kind) { standing.delete(kind); },
    accountMemoryChanged() { syncAccountMemory(); void tellAccountMemory(); },
    askAboutDevice,
    serveLink(port) { hubOptions.linkPort = port; },
    serveWeb(port) { webPort = port; },
    listening(address) { ownAddress = address; },
    askpass: (token, prompt) => away.asked(token, prompt),
    modelGate: (token) => gates.get(token),
    programTools,
    attach(client, since, knownInstance, open) {
      client.send(JSON.stringify({ ev: "engine", instance }));
      const seen = new Map(front);
      const wanted = open === undefined ? undefined : [...lanes].find((l) => idOf(l) === open);
      if (wanted) seen.set(wanted.kind, wanted);
      looking.set(client, seen);
      const listed = open === undefined || wanted ? undefined : [...front.values()].find((l) => listSessions(l, false, EVERY_SESSION).some((s) => s.id === open));
      const startOf = (kind: SessionKind): number => seen.get(kind)?.said.findLast((e) => e.starts)?.seq ?? 0;
      const lost = Math.max(sharedLost, ...[...seen.values()].map((l) => l.lost));
      const caughtUp = since !== FROM_NOW && since > 0 && (open === undefined || wanted !== undefined) && (knownInstance === undefined || knownInstance === instance) && since <= encoder.seq && since >= lost;
      if (caughtUp) for (const e of [...shared, ...[...seen.values()].flatMap((l) => l.said)].sort(bySeq)) { if (e.seq > since) tell(client, e); }
      else if (since !== FROM_NOW) {
        for (const e of latestOf(shared.filter((e) => e.seq >= startOf(e.kind)))) tell(client, e);
        for (const l of seen.values()) if (l !== listed) for (const e of snapshotOf(l)) tell(client, e);
      }
      const ready = (): void => {
        tellBackgroundTo(client);
        client.send(JSON.stringify({ ev: "synced", windows: true, version: VERSION, running: [...looking.get(client) ?? seen].filter(([, l]) => l.running).map(([k]) => k) }));
      };
      if (!listed) ready();
      clients.add(client);
      if (isAtThisComputer(client)) { for (const [kind, said] of standing) client.send(noticeLine(kind, said)); for (const msg of notCarried) client.send(JSON.stringify({ ev: "notice", msg })); for (const { line } of deviceQuestions.values()) client.send(line); }
      if (client.questions) answering.add(client);
      if (listed) void Promise.resolve(run(JSON.stringify({ cmd: "load", id: open, kind: listed.kind }), (line) => { client.send(lineFor(client, line)); }, client)).finally(() => { if (clients.has(client)) ready(); });
      return {
        command: (text) => run(text, (line) => { client.send(lineFor(client, line)); }, client),
        detach: () => { away.leave(client); const left = [...(looking.get(client)?.values() ?? [])]; clients.delete(client); answering.delete(client); looking.delete(client); views.delete(client); toldBackground.delete(client); for (const l of lanes) if (l.endsWith === client) l.created?.engine.handle({ cmd: "cancel" }); left.forEach(letGo); },
      };
    },
    command(text, reply) { run(text, reply); },
    connected: () => connect(main()) !== undefined,
    created: () => main().created,
    error: () => main().error,
    refreshModels,
    cancel() { for (const lane of lanes) lane.created?.engine.handle({ cmd: "cancel" }); },
    restart() {
      let result: { ok: true } | { ok: false; error: string } = { ok: true };
      for (const lane of lanes) { if (front.get(lane.kind) !== lane && lane.running) continue; if (lane !== main() && !lane.created) continue; const again = restartLane(lane); if (lane === main()) result = again; }
      return result;
    },
    info() {
      const now = connect(main());
      return { model: now?.modelName ?? null, cwd: now?.cwd ?? resolve(options.cwd ?? process.cwd()), session: now?.engine.sessionId ?? null };
    },
    async stop() {
      closing = true;
      for (const lane of lanes) if (lane.running || helpersOf(lane)) noteOpenTurn(lane, true);
      await comparisons.stopAll();
      desk.stopAll();
      relayWatch.stop();
      stopSyncingMemory?.();
      stopTellingNotes();
      away.leaveAll();
      for (const lane of lanes) lane.created?.engine.handle({ cmd: "cancel", by: "closing" });
      clearInterval(watching);
      await runner.close();
      await local.stop();
      await servers?.stop();
      for (const lane of lanes) { await lane.created?.engine.idle(); lane.created?.dispose(); }
      for (const kept of keptByKind.values()) kept.conversations.close();
      scheduleWatch.release();
      forgetDevices?.();
      await flushed();
    },
  };
  return hub;
}
