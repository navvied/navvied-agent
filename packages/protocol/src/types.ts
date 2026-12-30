import type { Envelope } from "./memory-seal.ts";
export const PROTOCOL_VERSION = 1;

export type SessionKind = "agent" | "chat";
export const SESSION_KINDS: readonly SessionKind[] = ["agent", "chat"];

export type PermMode = "ask" | "edits" | "plan" | "auto" | "bypass";
export const PERM_MODES: readonly PermMode[] = ["ask", "edits", "plan", "auto", "bypass"];

export type Effort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const EFFORTS: readonly Effort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export interface ImageInput {
  mime: string;
  data: string;
}

export interface FileInput {
  name: string;
  mime: string;
  data: string;
}

export type FileKind = "image" | "text" | "pdf" | "document" | "refused";
export interface FileNote {
  name: string;
  kind: FileKind;
  pages?: number;
  note?: string;
}


export interface PromptCommand {
  cmd: "prompt";
  text: string;
  conversation?: string;
  fresh?: true;
  from?: PromptFrom;
  writer?: Extract<PromptWriter, "model">;
  qid?: string;
  images?: ImageInput[];
  files?: FileInput[];
  effort?: Effort;
  mode?: PermMode;
  questions?: true;
  note?: string;
  continues?: true;
  paths?: string[];
}
export interface PromptFrom { agent: string; name: string; caps?: string[] }
export type PromptWriter = "person" | "model";
export type PromptSender = Pick<PromptCommand, "from" | "writer">;
export type StoppedBy = { name: string } | "person" | "closing";
export interface CancelCommand { cmd: "cancel"; by?: StoppedBy }
export interface UnsendCommand { cmd: "unsend"; qid: string; by?: "sender" }
export interface QueueOrderCommand { cmd: "queue.order"; qids: string[] }
export interface ApproveCommand { cmd: "approve"; id: string; optionId: string; input?: string; unasked?: boolean; pattern?: string }
export interface AnswerCommand { cmd: "answer"; id: string; answers: string[][] }
export interface CompactCommand { cmd: "compact" }
export interface InitCommand { cmd: "init" }
export interface WindowCommand { cmd: "window"; questions: boolean }
export interface LoadCommand { cmd: "load"; id: string }
export interface HistoryCommand { cmd: "history"; id: string; before: number; limit?: number }
export interface SessionsCommand { cmd: "sessions"; archived?: boolean; before?: number }
export interface SearchCommand { cmd: "search"; query: string; limit?: number; includeArchived?: boolean }
export interface ModelCommand { cmd: "model"; id: string }
export interface EffortCommand { cmd: "effort"; level: Effort | "auto" }
export interface ModeCommand { cmd: "mode"; mode: PermMode }
export interface JobStopCommand { cmd: "job.stop"; id: string }
export interface CheckpointsCommand { cmd: "checkpoints" }
export interface NewCommand { cmd: "new"; folder?: string }
export interface ImportCommand { cmd: "import"; ids?: string[]; from?: string }
export interface ImportSourcesCommand { cmd: "import.sources" }
export interface ExportCommand { cmd: "export"; id: string; format: ExportFormat }
export const EXPORT_FORMATS = ["markdown", "json"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export interface ReceiveCommand { cmd: "receive"; id: string; title: string; project?: string; updated: number; part: number; parts: number; items: HistoryItem[] }
export interface TransferCommand { cmd: "move" | "copy"; id: string; to: string }
export interface ForkCommand { cmd: "fork"; id: string }
export interface ArchiveCommand { cmd: "archive"; id: string; archived: boolean }
export interface MarkCommand { cmd: "mark"; id: string; read?: boolean; done?: boolean }
export interface SchedulesCommand { cmd: "schedules" }
export interface ScheduleAddCommand { cmd: "schedule.add"; title?: string; cron?: string; when?: ScheduleWhen; tz?: string; prompt: string; folder?: string; mode?: "plan" | "auto" }
export interface ScheduleUpdateCommand { cmd: "schedule.update"; id: string; title?: string; cron?: string; when?: ScheduleWhen; tz?: string; prompt?: string; enabled?: boolean; mode?: "plan" | "auto"; folder?: string }
export type ScheduleWhen = { kind: "cron"; cron: string } | { kind: "every"; ms: number; start?: number } | { kind: "at"; at: number };
export interface ScheduleRemoveCommand { cmd: "schedule.remove"; id: string }
export interface ScheduleRunCommand { cmd: "schedule.run"; id: string }
export interface ScheduleCancelCommand { cmd: "schedule.cancel"; id: string }
export interface ScheduleDueCommand { cmd: "schedule.due" }
export interface ScheduleRunsCommand { cmd: "schedule.runs"; id: string; limit?: number }
export interface ComputerStateCommand { cmd: "computer.state" }
export interface ComputerPermissionCommand { cmd: "computer.permission"; id: ComputerPermissionId }
export interface ComputerOnCommand { cmd: "computer.on"; on: boolean }
export interface PluginsCommand { cmd: "plugins" }
export interface DraftCommand { cmd: "draft"; key: string; text: string }
export interface DraftsCommand { cmd: "drafts" }
export interface ToolsCommand { cmd: "tools" }
export interface ToolToggleCommand { cmd: "tool.toggle"; name: string; enabled: boolean }
export interface DevicesCommand { cmd: "devices" }
export interface EngineStopCommand { cmd: "engine.stop"; whenIdle?: true; waitSeconds?: number }
export interface DeviceRemoveCommand { cmd: "devices.remove"; id: string }
export type DeviceChoice = "once" | "always" | "no";
export interface DeviceAnswerCommand { cmd: "device.answer"; id: string; choice: DeviceChoice }
export interface ViewCommand { cmd: "view"; folder?: string; config?: string; model?: string; session?: string; mine?: true; trust?: true; env?: Record<string, string> }
export interface WebLinkCommand { cmd: "web.link"; site?: string }
export interface PlaceInfo { id: string; host: string; name: string; port?: number; key?: string }
export interface PlaceCommand { cmd: "place"; id?: string; folder?: string }
export interface PlacesCommand { cmd: "places" }
export interface PlaceAddCommand { cmd: "place.add"; host: string; port?: number; key?: string; name?: string }
export interface PlaceRemoveCommand { cmd: "place.remove"; id: string }
export interface PlaceAnswerCommand { cmd: "place.answer"; id: string; text?: string; no?: true }
export interface CopyCommand { cmd: "copy.merge" | "copy.drop" }
export interface AccountRefreshCommand { cmd: "account.refresh" }
export interface RemoteLinkCommand { cmd: "remote.link"; label?: string }
export type ComputerNoticeKind = "replaced" | "signed-out" | "join-failed" | "warning";

export type DeviceVia = "account" | "link" | "website";
export interface DeviceListItem { id: string; name: string; via: DeviceVia; added?: number; used?: number; here?: true; removable: boolean }
export interface ToolSetupCommand { cmd: "tool.setup"; id: string; mode?: PermMode }
export interface ToolSetupAnswerCommand { cmd: "tool.setup.approve" | "tool.setup.cancel"; id: string }
export interface TerminalUseCommand { cmd: "terminal.use"; backend: "local" | "docker" }
export interface SandboxUseCommand { cmd: "sandbox.use"; on?: boolean; network?: boolean }
export interface ProvidersCommand { cmd: "providers" }
export interface ProviderSaveCommand { cmd: "provider.save"; id: string; key?: string; region?: string; base?: string; fields?: Record<string, string> }
export interface ProviderModelsCommand { cmd: "provider.models"; id: string }
export interface ProviderUseCommand { cmd: "provider.use"; id: string; model: string }
export interface EndpointModel { id: string; window?: number; vision?: boolean; pdf?: boolean }
export interface EndpointsCommand { cmd: "endpoints" }
export interface EndpointSaveCommand { cmd: "endpoint.save"; id?: string; name: string; baseUrl: string; api: "auto" | "chat" | "responses" | "messages" | "ollama"; key?: string; models: EndpointModel[] }
export interface EndpointRemoveCommand { cmd: "endpoint.remove"; id: string }
export type EndpointModelsCommand = { cmd: "endpoint.models"; id: string } | { cmd: "endpoint.models"; baseUrl: string; api: "auto" | "chat" | "responses" | "messages" | "ollama"; key?: string };
export interface MachineCommand { cmd: "machine" }
export interface LocalSearchCommand { cmd: "local.search"; query: string; window?: number }
export interface LocalRuntimeCommand { cmd: "local.runtime" | "local.runtime.install" | "local.runtime.cancel" | "local.runtime.remove" }
export interface LocalFileCommand { cmd: "local.pull" | "local.pause" | "local.cancel" | "local.remove"; repo: string; file: string }
export interface LocalRecommendedCommand { cmd: "local.recommended"; window?: number }
export interface AccountsCommand { cmd: "accounts" }
export interface AccountLoginCommand { cmd: "account.login" | "account.login.cancel" | "account.logout" }
export interface AccountSigninCommand { cmd: "account.signin"; id: string; device?: boolean }
export interface AccountSigninCodeCommand { cmd: "account.signin.code"; id: string; code: string }
export interface AccountSigninIdCommand { cmd: "account.signin.cancel" | "account.signout"; id: string }
export interface McpSigninCommand { cmd: "mcp.signin" | "mcp.signin.cancel"; server: string }
export interface McpPromptsCommand { cmd: "mcp.prompts" }
export interface McpPromptCommand { cmd: "mcp.prompt"; server: string; name: string; args?: Record<string, string> }
export interface AccountInstallCommand { cmd: "account.install"; id: string }
export interface LocalRunCommand { cmd: "local.run"; repo: string; file: string; window?: number }
export interface LocalStopCommand { cmd: "local.stop" }
export interface LocalModelsCommand { cmd: "local.models" }
export interface LocalOllamaCommand { cmd: "local.ollama" }
export interface LocalOllamaPullCommand { cmd: "local.ollama.pull" | "local.ollama.cancel"; model: string }
export interface ProviderRemoveCommand { cmd: "provider.remove"; id: string }
export interface PluginToggleCommand { cmd: "plugin.toggle"; id: string; enabled: boolean }
export interface MemoryPendingCommand { cmd: "memory.pending"; action?: "accept" | "reject" | "compare" | "stop"; id?: string }
export interface SkillReviewCommand { cmd: "skill.review"; id?: string; accept?: boolean; compare?: true; stop?: true }
export interface SkillRollbackCommand { cmd: "skill.rollback"; id?: string }
export interface ArtifactsCommand { cmd: "artifacts"; id?: string }
export interface ArtifactReadCommand { cmd: "artifact.read"; id: string }
export interface MediaReadCommand { cmd: "media.read"; id: string; offset?: number; length?: number }
export interface A2aListCommand { cmd: "a2a.list" }
export interface A2aPeerAddCommand { cmd: "a2a.peer.add"; name: string; url: string; token?: string; tokenEnv?: string; tokenFile?: string; timeoutSeconds?: number }
export interface A2aPeerRemoveCommand { cmd: "a2a.peer.remove"; name: string }
export interface A2aTokenAddCommand { cmd: "a2a.token.add"; name: string }
export interface A2aTokenRevokeCommand { cmd: "a2a.token.revoke"; name: string }
export interface MemoryListCommand { cmd: "memory.list"; scope?: MemoryScope; find?: string; after?: string; from?: number; size?: number }
export interface MemoryAddCommand { cmd: "memory.add"; scope: MemoryScope; text: string; record?: MemoryFields }

export interface LookSetCommand { cmd: "look.set"; theme?: string; accent?: string }
export interface MemoryEditCommand { cmd: "memory.edit"; id: string; scope: MemoryScope; text: string; record?: MemoryFields; to?: MemoryScope }
export interface MemoryForgetCommand { cmd: "memory.forget"; id: string; scope: MemoryScope }
export interface MemoryRetireCommand { cmd: "memory.retire"; id: string; scope: MemoryScope }
export interface MemoryUnretireCommand { cmd: "memory.unretire"; id: string; scope: MemoryScope; file: string }
export interface MemoryUndoCommand { cmd: "memory.undo"; id?: string; at?: number }
export interface MemoryRestoreCommand { cmd: "memory.restore"; id: string; at: number }
export interface MemoryAccountCommand { cmd: "memory.account" | "memory.account.restart" }
export interface MemoryAccountUnlockCommand { cmd: "memory.account.unlock"; id: string; code: string }
export interface MemoryAsk { id: string; code: string }
export interface SealedMemoryRecord { id: string; version: number; seq: number; epoch: number; sealed: string; deleted: boolean }
export interface MemoryCloudWrite { id: string; base: number; epoch: number; sealed: string; deleted: boolean }
export interface MemoryCloudRefusedCommand { cmd: "memory.cloud.refused"; id: string; reason: string }
export interface MemoryCloudUnlockCommand { cmd: "memory.cloud.unlock"; account: string; envelope: Envelope; trusted: string[] }
export interface MemoryCloudRecordsCommand { cmd: "memory.cloud.records"; records: SealedMemoryRecord[] }
export interface AgentFields { name: string; soul?: string; role?: string; skills?: string[]; team?: string; leader?: boolean; model?: string; effort?: Effort; folder?: string; reply?: string; plan?: boolean }
export interface AgentsListCommand { cmd: "agents.list" | "agents.stop" | "agents.feed" }
export const AGENT_PICTURE_MOST = 256 * 1024;
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const AGENT_SKILLS_MOST = 40;
export interface AgentPictureSetCommand { cmd: "agent.picture.set"; id: string; data: string }
export interface AgentSaveCommand extends AgentFields { cmd: "agent.save"; id?: string }
export interface AgentIdCommand { cmd: "agent.wake" | "agent.stop" | "agent.remove" | "agent.picture.clear" | "agent.picture.read"; id: string }
export interface AgentMessageCommand { cmd: "agent.message"; to: string; text: string; from?: string; sender?: string; caps?: string[]; thread?: string; reply?: true; hop?: number; messageKind?: AgentMessageKind; approved?: boolean; team?: string; context?: TeamContextLine[]; path?: string[]; circle?: true; covers?: string[] }
export const AGENT_REMOTE_ACTIONS = ["wake", "stop", "join", "leave", "tasks", "take", "update", "state", "note", "waits", "withdraw", "watch", "file"] as const;
export const AGENT_STATES = ["on", "working", "off"] as const;
export type AgentState = (typeof AGENT_STATES)[number];
export interface AgentRemoteCommand { cmd: "agent.remote"; to: string; action: (typeof AGENT_REMOTE_ACTIONS)[number]; from: string; sender: string; caps?: string[]; team?: string; task?: number; status?: TeamTaskStatus; text?: string; state?: AgentState; thread?: string; name?: string; data?: string }
export interface TeamMemberCommand { cmd: "team.member.add" | "team.member.remove"; team: string; computer: string; agent: string }
export interface AgentAnswerCommand { cmd: "agent.answer"; id: string; accept: boolean; text?: string }
export interface AgentInfo extends AgentFields { id: string; soul: string; on: boolean; busy: boolean; reachable?: false; picture?: string; doing?: string }
export interface TeamInfo { name: string; leader?: string; members: string[] }
export interface AgentModelInfo { id: string; name: string; efforts?: Effort[] }
export interface MemoryExportCommand { cmd: "memory.export" }
export interface MemoryPendingItem { id: string; scope: MemoryScope; team?: string; action: "add" | "replace" | "forget" | "retire"; text: string; target?: string; origin: MemoryOrigin; source: "message" | "file" | "web" | "tool"; n?: number; at: number; unsupported?: string[]; compare?: true; comparing?: true; cost?: string; proof?: string; reason?: string; kind?: MemoryKind; evidence?: string }
export interface AgentAskInfo { id: string; from: string; to: string; kind: "plan" | "stop"; text?: string }
export const AGENT_MOST_HOPS = 6;
export const AGENT_ID_CHARS = "[A-Za-z0-9_-]{1,80}";
export const AGENT_ID = new RegExp(`^${AGENT_ID_CHARS}$`);
const AWAY_AGENT = new RegExp(`^away:(${AGENT_ID_CHARS}):(${AGENT_ID_CHARS})$`);
export const awayAgentId = (computer: string, agent: string): string => `away:${computer}:${agent}`;
export const awayAgentOf = (id: string): { computer: string; id: string } | undefined => { const m = AWAY_AGENT.exec(id); return m ? { computer: m[1]!, id: m[2]! } : undefined; };
export const AGENT_MESSAGE_KINDS = ["message", "task_assignment", "plan_approval_request", "plan_approval_response", "stop_request", "stop_approved", "stop_refused"] as const;
export type AgentMessageKind = (typeof AGENT_MESSAGE_KINDS)[number];
export const TEAM_NAME_MOST = 40;
export const TEAM_NAME = new RegExp(`^[\\p{L}\\p{N}][\\p{L}\\p{N} _-]{0,${TEAM_NAME_MOST - 1}}$`, "u");
export const TEAM_TASK_STATUSES = ["pending", "in_progress", "completed", "deleted"] as const;
export type TeamTaskStatus = (typeof TEAM_TASK_STATUSES)[number];
export interface TeamTaskInfo { id: string; number: number; subject: string; body?: string; owner?: string; status: TeamTaskStatus; blockedBy: string[]; ready: boolean }
export interface TeamFeedLine { at: number; from: string; to: string; kind: AgentMessageKind | "answer" | "wake" | "stop" | "task" | "memory"; mode?: PermMode; text?: string }
export interface TeamCommand { cmd: "team.tasks" | "team.feed" | "team.conversation"; team: string }
export interface TeamSaid { at: number; from: string; text: string; mentions?: string[] }
export interface TeamContextLine { from: string; text: string }
export const TEAM_CONTEXT_LINES = 12;
export const TEAM_CONTEXT_CHARS = 400;
export const teamConversationId = (team: string): string => `team:${team}`;
export interface TeamSayCommand { cmd: "team.say"; team: string; text: string }
export interface TeamTaskAddCommand { cmd: "team.task.add"; team: string; subject: string; body?: string; owner?: string; blockedBy?: number[] }
export interface TeamTaskUpdateCommand { cmd: "team.task.update"; team: string; number: number; subject?: string; body?: string; status?: TeamTaskStatus; owner?: string }
export interface MemoryImportableCommand { cmd: "memory.importable" }
export interface MemoryImportCommand { cmd: "memory.import"; from: string }
export type MemoryExtract = "off" | "rules" | "model";
export interface MemoryExtractCommand { cmd: "memory.extract"; mode?: MemoryExtract }
export interface McpResourcesCommand { cmd: "mcp.resources"; server?: string }
export interface McpResourceCommand { cmd: "mcp.resource"; server: string; uri: string }
export interface McpToolsCommand { cmd: "mcp.tools"; query?: string; server?: string }
export interface PluginInstallCommand { cmd: "plugin.install"; from: string; fingerprint?: string }
export interface ComputerControlCommand { cmd: "computer.takeover" | "computer.giveback" }
export interface RenameCommand { cmd: "rename"; id: string; title: string }
export interface RemoveCommand { cmd: "remove"; id: string }
export interface PinCommand { cmd: "pin"; id: string; pinned: boolean }
export interface RestoreCommand { cmd: "restore"; id: string; preview?: boolean }

export type Command = (InitCommand | UnsendCommand | QueueOrderCommand | MemoryAddCommand | LookSetCommand | EngineStopCommand | ScheduleCancelCommand | ScheduleDueCommand | McpSigninCommand | McpPromptsCommand | McpPromptCommand | ProvidersCommand | LocalRunCommand | LocalStopCommand | LocalFileCommand | LocalModelsCommand | AccountsCommand | AccountSigninCommand | AccountSigninCodeCommand | AccountSigninIdCommand | AccountLoginCommand | AccountInstallCommand | LocalRecommendedCommand | LocalOllamaCommand | LocalOllamaPullCommand | LocalRuntimeCommand | LocalSearchCommand | MachineCommand | EndpointsCommand | EndpointSaveCommand | EndpointRemoveCommand | EndpointModelsCommand | ProviderModelsCommand | ProviderUseCommand | ProviderSaveCommand | ProviderRemoveCommand | PromptCommand | CancelCommand | ApproveCommand | AnswerCommand | WindowCommand | CompactCommand | ModelCommand | EffortCommand | ModeCommand | LoadCommand | HistoryCommand | SessionsCommand | SearchCommand | CheckpointsCommand | RestoreCommand | JobStopCommand | NewCommand | RenameCommand | RemoveCommand | PinCommand | ImportCommand | ImportSourcesCommand | ExportCommand | TransferCommand | ForkCommand | ArchiveCommand | MarkCommand | ReceiveCommand | SchedulesCommand | ScheduleAddCommand | ScheduleUpdateCommand | ScheduleRemoveCommand | ScheduleRunCommand | ScheduleRunsCommand | ComputerStateCommand | ComputerPermissionCommand | ComputerOnCommand | PluginsCommand | PluginToggleCommand | DraftCommand | DraftsCommand | ToolsCommand | DevicesCommand | DeviceRemoveCommand | DeviceAnswerCommand | RemoteLinkCommand | ViewCommand | WebLinkCommand | AccountRefreshCommand | CopyCommand | PlaceCommand | PlacesCommand | PlaceAddCommand | PlaceRemoveCommand | PlaceAnswerCommand | ToolToggleCommand | ToolSetupCommand | ToolSetupAnswerCommand | TerminalUseCommand | SandboxUseCommand | ArtifactsCommand | ArtifactReadCommand | MemoryPendingCommand | SkillReviewCommand | SkillRollbackCommand | MediaReadCommand | A2aListCommand | A2aPeerAddCommand | A2aPeerRemoveCommand | A2aTokenAddCommand | A2aTokenRevokeCommand | MemoryListCommand | MemoryEditCommand | MemoryForgetCommand | MemoryRetireCommand | MemoryUnretireCommand | MemoryUndoCommand | MemoryRestoreCommand | MemoryAccountCommand | MemoryAccountUnlockCommand | MemoryCloudUnlockCommand | MemoryCloudRecordsCommand | MemoryCloudRefusedCommand | MemoryExportCommand | MemoryImportableCommand | MemoryImportCommand | AgentsListCommand | AgentPictureSetCommand | AgentSaveCommand | AgentIdCommand | AgentMessageCommand | AgentAnswerCommand | AgentRemoteCommand | TeamMemberCommand | TeamCommand | TeamSayCommand | TeamTaskAddCommand | TeamTaskUpdateCommand | MemoryExtractCommand | McpResourcesCommand | McpResourceCommand | McpToolsCommand | PluginInstallCommand | ComputerControlCommand) & { kind?: SessionKind };
export interface MachineInfo {
  os: "linux" | "wsl" | "macos" | "windows" | "unknown";
  arch: "x64" | "arm64" | "unknown";
  gpus: { name: string; vendor: "nvidia" | "amd" | "intel" | "apple" | "unknown"; kind: "discrete" | "integrated" | "unified" | "unknown"; memoryMb?: number; freeMb?: number; driver?: string }[];
  ramMb: number;
  freeRamMb?: number;
  disk?: { path: string; freeMb: number; totalMb: number };
}
export interface LocalFile { repo: string; page: string; file: string; quant: string; sizeMb: number; parts: number; gated: boolean; tools?: boolean; fit?: "gpu" | "ram" | "none"; needMb?: number; gpuLayers?: number; window?: number }
export interface AccountInfo { id: string; installed?: boolean; version?: string; signedIn?: boolean; email?: string; plan?: string }
export interface McpPromptInfo { server: string; name: string; description?: string; arguments?: { name: string; description?: string; required?: true }[] }
export interface EndpointSaved { id: string; name: string; baseUrl: string; api: "chat" | "responses" | "messages" | "ollama"; key: boolean; models: EndpointModel[]; addedBy?: string }
export interface ProviderSaved { id: string; key: boolean; base?: string; credential?: boolean; region?: string; fields?: Record<string, string> }
export type CommandName = Command["cmd"];


export interface SessionInfo { kind?: SessionKind; running?: true; unread?: true; done?: true; archived?: true; where?: "this" | "cloud"; pinned?: true; id: string; title: string; updated: number; messages: number; source?: string; project?: string; imported?: string }

export interface ArtifactInfo { id: string; conversation: string; name: string; bytes: number; updated: number; mime: string; path?: string }

export interface ToolInfo { name: string; title: string; about: string; access: "read" | "change" | "run" | "web"; enabled: boolean; core: boolean; small: boolean; calls: number; set: string }
export type ToolState = "on" | "off" | "needs-setup" | "soon" | "unavailable-here" | "experimental";
export interface ToolCategory { id: string; title: string }
export interface ToolEntry { id: string; category: string; names: string[]; title: string; about: string; on: boolean; state: ToolState; setup?: true; calls: number }
export interface ToolSetInfo { id: string; title: string; about: string; tools: string[]; enabled: boolean; calls: number }
export interface BackendInfo { id: "local" | "docker"; label: string; about: string; ready: boolean; using: boolean; hint?: string }
export interface SandboxInfo { on: boolean; network: boolean; how: "bubblewrap" | "seatbelt" | "jobobject" | "none"; why?: string }
export interface PluginInfo {
  id: string;
  kind: "skill" | "mcp" | "hook" | "plugin";
  name: string;
  description: string;
  enabled: boolean;
  source: "user" | "project" | "config";
  fromNext?: true;
  version?: string;
  origin?: string;
  hash?: string;
  brings?: { skills: string[]; agents: string[]; commands: string[]; hooks: number; mcp: string[] };
  runs?: { what: string; command: string; source: string; findings?: string[] }[];
  trusted?: boolean;
  findings?: string[];
  problem?: string;
}

export interface ScheduleInfo { id: string; title: string; prompt: string; cron: string; when: ScheduleWhen; tz?: string; next?: number; last?: number; lastCode?: number | null; enabled: boolean; folder?: { id: string; name: string }; kind: SessionKind; mode: "plan" | "auto"; running?: true; off?: ScheduleOff; lastUnknown?: true; missed?: ScheduleMiss }
export interface ScheduleMiss { at: number; reason: "off" }
export type ScheduleOff = "device-removed";
export interface ScheduleRunInfo { at: number; outcome: "fine" | "failed" | "stopped" | "running" | "missed" | "unknown"; due?: number; said?: string }

export interface SearchHit { id: string; title: string; snippet: string; updated: number; where?: "cloud"; project?: string }

export interface HistoryStep { status?: Exclude<ToolStatus, "running">; input?: unknown; output?: string; code?: number | null; ms?: number; startedAt?: number; outcome?: ToolOutcome; truncated?: true; parent?: number }
export interface HistoryItem { k: "user" | "assistant" | "tool" | "summary"; text: string; from?: PromptFrom; qid?: string; step?: HistoryStep }

export interface ModelInfo {
  id: string;
  name: string;
  brand?: string;
  badge?: string;
  blurb?: string;
  locked?: boolean;
  current?: boolean;
  catalog?: string;
  handover?: true;
  files?: boolean;
  tools?: boolean;
  enabled?: boolean;
  provider?: string;
}

export type ToolStatus = "running" | "done" | "error";
export type StopReason = "end_turn" | "cancelled" | "compacted" | "error" | "stuck" | (string & {});

export interface ApprovalOption {
  optionId: string;
  name: string;
  kind?: "allow_once" | "allow_always" | "reject_once" | "reject_always" | (string & {});
  editable?: { value: string };
}
export type ToolOutcome = "denied" | "blocked" | "timeout" | "stopped" | "skipped" | "background" | "redirected";

export type ScreenReason = "no_window";
export interface ScreenOutcome { verdict: "delivered" | "unverified" | "refused"; code?: string; reason?: ScreenReason; which?: string; app?: string; next?: string }

export interface ScreenAsk { app: string; about: "capture" | "input" | "foreground"; lines: string[] }
export interface UploadAsk { path: string; bytes: number; site: string }
export type ComputerPermissionId = "accessibility" | "screen-recording";
export interface ComputerPermission { id: ComputerPermissionId; state: "granted" | "missing" | "not-needed" }
export interface ComputerState { on: boolean; step: "install" | "permissions" | "ready" | "unavailable"; permissions: ComputerPermission[]; reason?: string; control?: "agent" | "person" }

export interface SetupStep { name: string; state: "waiting" | "active" | "done" | "failed"; bytes: number; total: number }
export interface MediaRef { id: string; kind: "image" | "audio" | "video"; mime: string; bytes: number; name: string; width?: number; height?: number; seconds?: number }
export interface A2aPeerInfo { name: string; url: string; token: boolean; timeoutSeconds?: number }
export interface A2aTokenInfo { name: string; createdAt: number; lastUsed?: number }
export const MEMORY_KINDS = ["soul", "user", "instruction", "note", "skill", "lesson"] as const;
export const MEMORY_STATUSES = ["active", "proposed", "stale"] as const;
export const MEMORY_LOST_HOWS = ["changed", "forgotten", "kept"] as const;
export const MEMORY_SCOPES = ["conversation", "team", "folder", "path", "local", "project", "computer", "user"] as const;
export const MEMORY_ORIGINS = ["user", "self", "web", "import"] as const;
export type MemoryOrigin = (typeof MEMORY_ORIGINS)[number];
export type MemoryScope = (typeof MEMORY_SCOPES)[number];
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];
export type MemoryLostHow = (typeof MEMORY_LOST_HOWS)[number];
export interface MemoryFields { title?: string; kind?: MemoryKind; tags?: string[]; evidence?: string; status?: MemoryStatus; paths?: string[] }
export interface MemoryVersion { at: number; title: string; body: string; tags: string[]; lost?: MemoryLostHow }
export interface MemoryLost extends MemoryVersion { id: string; lost: MemoryLostHow }
export interface MemoryRetired { id: string; scope: MemoryScope; file: string; title: string; body: string }
export interface MemoryNote { id: string; scope: MemoryScope; date: string; text: string; origin: MemoryOrigin; title: string; body: string; kind: MemoryKind; tags: string[]; evidence?: string; paths?: string[]; author?: string; status: MemoryStatus; uses: number; history?: MemoryVersion[]; undoable?: true; inFiles?: true }
export interface MemoryListHead { counts: Partial<Record<MemoryScope, number>>; files?: { scope: MemoryScope; path: string }[]; places?: MemoryScope[]; undo?: { id: string; title: string; at: number }; lost?: MemoryLost[]; retired?: MemoryRetired[]; exportable: boolean }
export interface MemoryPut { note: MemoryNote; after?: string }
export interface McpResourceInfo { server: string; uri: string; name?: string; description?: string; mimeType?: string; template?: true }
export interface McpToolFound { server: string; name: string; tool: string; description: string; signature: string }
export interface McpResourceContent { uri?: string; mime?: string; bytes: number; text?: string; data?: string; truncated?: true }
export type HookDecision = "allowed" | "blocked" | "asked" | "changed" | "added";
export type BrowserNote =
  | { what: "dialog"; state: "opened"; type: string; message: string; defaultPrompt?: string }
  | { what: "dialog"; state: "answered"; type: string; accepted: boolean }
  | { what: "download"; state: "started" | "done" | "failed"; name: string; bytes?: number; path?: string; note?: string }
  | { what: "upload"; state: "asked" }
  | { what: "upload"; state: "done"; name: string; bytes: number }
  | { what: "ref"; state: "expired"; ref?: number; why: "page-changed" | "gone" | "unknown" | "unnumbered" };
export interface PictureInfo { path: string; bytes: number; width: number; height: number; mime: string }
export interface TurnTokens { in: number; out: number; calls: number; cacheRead: number; cacheWrite: number }
export type ApprovalChange =
  | { tool: "Edit"; file: string; old: string; new: string; truncated?: true }
  | { tool: "Write"; file: string; content: string; truncated?: true }
  | { tool: "Bash"; command: string; truncated?: true };
export interface PlanEntry { title: string; status: "pending" | "in_progress" | "completed" | (string & {}); activeForm?: string }
export interface QuestionItem { question: string; choices?: string[]; multi?: true; secret?: true }

export interface Capabilities {
  steer: boolean;
  modes: PermMode[];
  defaultMode?: PermMode;
  mode?: PermMode;
  compact: boolean;
  checkpoints?: boolean;
  kind?: SessionKind;
  manage?: true;
  folders?: { id: string; name: string; path?: string; last?: number; current?: true }[];
  rowActions?: true;
  exports?: true;
  imports?: true;
  schedule?: true;
  plugins?: true;
  memory?: true;
  skillReview?: true;
  toolList?: true;
  drafts?: true;
  artifacts?: true;
  scheduleNote?: string;
}

export interface CheckpointInfo { id: string; at: number; label: string; repos: string[] }
export type RestoreChange = "revert" | "recreate" | "remove";
export interface RestoreEntry { repo: string; path: string; change: RestoreChange }

export type BackgroundState = "working" | "approval";
export interface ComputerNoticeEvent { ev: "computer.notice"; kind: ComputerNoticeKind; said: string }
export type EngineEvent = (EngineEventBody & { kind?: SessionKind }) | ComputerNoticeEvent;
export const sessionKindOf = (e: EngineEvent): SessionKind => (e.ev === "computer.notice" ? "agent" : e.kind ?? "agent");
type EngineEventBody =
  | { ev: "session"; id: string }
  | { ev: "imported"; count: number; from?: string; notKept?: number }
  | { ev: "import.sources"; items: { id: string; name: string; count: number }[] }
  | { ev: "exported"; id: string; format: ExportFormat; name: string; text: string }
  | { ev: "schedules"; items: ScheduleInfo[] }
  | { ev: "schedule.runs"; id: string; runs: ScheduleRunInfo[] }
  | { ev: "schedule.answer"; ok: boolean; running: string[]; started?: string[]; msg?: string }
  | { ev: "schedule.ran"; id: string; code: number | null; said: string; file?: string }
  | { ev: "schedule.ended"; id: string; code: number | null; text: string; file?: string; notKept?: { path: string; reason: string } }
  | ({ ev: "computer.state" } & ComputerState)
  | { ev: "plugins"; items: PluginInfo[] }
  | { ev: "memory.pending"; count: number; items: MemoryPendingItem[] }
  | { ev: "skill.review"; items: { id: string; kind: "change" | "trust"; name: string; summary: string; findings?: string[]; compare?: true; comparing?: true; cost?: string }[]; history: { id: string; name: string; action: "create" | "patch" | "delete"; actor: "agent" | "person"; at: number; state: "applied" | "waiting" | "rejected" | "undone" }[]; project?: { id: string; trusted: boolean; summary: string; key: string } }
  | { ev: "providers"; items: ProviderSaved[] }
  | { ev: "endpoints"; items: EndpointSaved[] }
  | ({ ev: "machine" } & MachineInfo)
  | { ev: "local.found"; items: LocalFile[]; notes?: string[]; recommended?: true }
  | { ev: "local.file"; repo: string; file: string; state: "idle" | "downloading" | "paused" | "nodisk" | "done" | "running" | "failed"; bytes?: number; total?: number; error?: string }
  | { ev: "local.installed"; items: { repo: string; file: string; quant: string; sizeMb: number; tools?: boolean; state: "done" | "running" | "downloading" | "paused" | "nodisk" | "failed"; bytes?: number; total?: number; error?: string }[] }
  | { ev: "local.ollama"; state: "missing" | "ready"; baseUrl?: string; version?: string; models?: { name: string; tools?: boolean }[] }
  | { ev: "local.ollama.model"; model: string; state: "downloading" | "verifying" | "done" | "failed" | "idle"; bytes?: number; total?: number; error?: string }
  | { ev: "accounts"; items: AccountInfo[] }
  | { ev: "account.login"; state: "waiting" | "done" | "denied" | "expired" | "failed" | "stopped"; url?: string; code?: string; expires?: number; email?: string; error?: string }
  | { ev: "account.signin"; id: string; state: "waiting" | "done" | "failed" | "stopped"; url?: string; code?: string; error?: string }
  | { ev: "mcp.signin"; server: string; state: "needed" | "waiting" | "done" | "failed" | "stopped"; url?: string; code?: string; reason?: string }
  | { ev: "mcp.prompts"; items: McpPromptInfo[] }
  | { ev: "media"; id: string; mime: string; bytes: number; offset: number; data: string; done: boolean }
  | { ev: "a2a"; peers: A2aPeerInfo[]; tokens: A2aTokenInfo[]; syncSeconds: number }
  | { ev: "a2a.token"; name: string; token: string }
  | ({ ev: "memory.notes"; items: MemoryNote[]; more: boolean; versions: Record<string, string>; scope?: MemoryScope; find?: string; after?: string } & MemoryListHead)
  | ({ ev: "memory.changed"; place: string; from: string; to: string; put: MemoryPut[]; gone: string[]; reset?: true } & MemoryListHead)
  | { ev: "memory.done" }
  | { ev: "memory.remembered"; id: string; scope: MemoryScope; title: string; at?: number }
  | { ev: "memory.undone"; id: string; at: number; title: string }
  | { ev: "memory.account"; state: "waiting" | "lost" | "paused" | "on" | "signed-out" | "locked"; code?: string; records?: number; cloud?: MemoryAsk[]; error?: string }
  | { ev: "memory.cloud"; key: string }
  | ({ ev: "memory.cloud.write" } & MemoryCloudWrite)
  | { ev: "agents"; items: AgentInfo[]; teams: TeamInfo[]; models?: AgentModelInfo[] }
  | { ev: "memory.export"; files: { name: string; text: string }[] }
  | { ev: "agent"; item: AgentInfo }
  | { ev: "agent.asks"; items: AgentAskInfo[] }
  | { ev: "team.tasks"; team: string; items: TeamTaskInfo[] }
  | { ev: "team.feed"; team: string; items: TeamFeedLine[]; added?: true }
  | { ev: "agents.feed"; items: TeamFeedLine[]; added?: true }
  | { ev: "team.conversation"; team: string; id: string; items: TeamSaid[]; added?: true }
  | { ev: "agent.picture"; id: string; mime: string; data: string }
  | { ev: "memory.importable"; items: { id: string; name: string; count: number }[] }
  | { ev: "memory.extract"; mode: MemoryExtract }
  | { ev: "look"; theme: string; accent: string }
  | { ev: "mcp.resources"; items: McpResourceInfo[]; problems?: { server: string; reason: string }[] }
  | { ev: "mcp.resource"; server: string; uri: string; contents: McpResourceContent[] }
  | { ev: "mcp.tools"; query: string; items: McpToolFound[]; total: number }
  | { ev: "hook"; event: string; decision: HookDecision; hook: string; source?: string; step?: string; tool?: string; reason?: string }
  | { ev: "plugin.install"; state: "ask" | "done" | "failed"; from: string; name?: string; version?: string; description?: string; hash?: string; brings?: { skills: string[]; agents: string[]; commands: string[]; hooks: number; mcp: string[] }; runs?: { what: string; command: string; source: string; findings?: string[] }[]; findings?: string[]; error?: string }
  | ({ ev: "browser"; tool?: string } & BrowserNote)
  | { ev: "account.install"; id: string; state: "installing" | "done" | "failed"; error?: string }
  | { ev: "local.server"; state: "starting" | "running" | "stopped" | "failed"; repo?: string; file?: string; window?: number; layers?: number; error?: string }
  | { ev: "tool.setup"; id: string; state: "ask" | "downloading" | "verifying" | "installing" | "done" | "failed" | "unavailable" | "idle"; files?: { name: string; sizeMb: number }[]; totalMb?: number; file?: string; bytes?: number; total?: number; error?: string; steps?: SetupStep[]; percent?: number }
  | { ev: "local.runtime"; server: "running" | "stopped"; state: "none" | "installing" | "verifying" | "failed" | "ready"; version: string; backend?: string; file?: string; bytes?: number; total?: number; error?: string }
  | { ev: "endpoint.models"; api: "chat" | "responses" | "messages" | "ollama"; items: { id: string; window?: number }[] }
  | { ev: "provider.models"; id: string; models: string[]; skipped?: { id: string; reason: string }[] }
  | { ev: "queued"; qid: string; text: string; place?: number; images?: number; files?: FileNote[]; from?: PromptFrom }
  | { ev: "dropped"; qids: string[]; unread?: true }
  | { ev: "queue.order"; qids: string[] }
  | { ev: "tools"; items: ToolInfo[]; sets: ToolSetInfo[]; entries: ToolEntry[]; categories: ToolCategory[]; backends: BackendInfo[]; sandbox?: SandboxInfo }
  | { ev: "background"; items: { id: string; kind?: SessionKind; state: BackgroundState }[] }
  | { ev: "drafts"; items: { key: string; text: string; updated: number }[] }
  | { ev: "artifacts"; items: ArtifactInfo[] }
  | { ev: "artifact"; id: string; name: string; mime: string; bytes: number; text?: string; data?: string; truncated?: true }
  | { ev: "importable"; count: number }
  | { ev: "forked"; id: string; newId?: string; ok: boolean; msg?: string }
  | { ev: "received"; id: string; ok: boolean; msg?: string }
  | { ev: "moved"; id: string; to: string; ok: boolean; copy?: boolean; newId?: string; msg?: string }
  | { ev: "engine"; instance: string }
  | { ev: "devices"; items: DeviceListItem[]; failed?: string }
  | { ev: "engine.stopping" }
  | { ev: "engine.busy" }
  | { ev: "device.added"; name: string; via: DeviceVia; title: string; said: string }
  | { ev: "device.asking"; id: string; origin: string; code: string }
  | { ev: "device.asked"; id: string }
  | { ev: "idle" }
  | { ev: "places"; items: PlaceInfo[]; configured: string[]; added?: string }
  | { ev: "place.state"; place: string; state: "connecting" | "installing" | "ready" | "lost" | "failed"; said?: string }
  | { ev: "place.asking"; id: string; place: string; prompt: string; secret: boolean }
  | { ev: "place.asked"; id: string }
  | { ev: "copy"; state: "made" | "merged" | "conflict" | "dropped"; folder: string; branch: string; files?: string[]; said?: string }
  | { ev: "viewing"; folder: string; model: { entry: string; name: string; where: string } | null; rules: string[]; held?: string; untrusted?: true; error?: string }
  | { ev: "web.link"; link: string; site: string }
  | { ev: "remote.link"; id: string; link: string; expiresInSeconds: number }
  | { ev: "synced"; windows?: true; version?: string; running?: string[] }
  | { ev: "loaded"; id: string; items?: HistoryItem[]; from?: number }
  | { ev: "history"; id: string; from: number; items: HistoryItem[] }
  | { ev: "summarized" }
  | { ev: "sessions"; items: SessionInfo[]; before?: number; more?: true }
  | { ev: "found"; query: string; items: SearchHit[] }
  | { ev: "caps"; kind?: SessionKind; unsend?: true; queueOrder?: true; questions?: true; init?: true; manage?: true; rowActions?: true; exports?: true; imports?: true; schedule?: true; plugins?: true; skillReview?: true; memory?: true; memoryNotes?: true; agents?: true; media?: true; a2a?: true; mcpBrowse?: true; pluginInstall?: true; toolList?: true; devices?: true; drafts?: true; places?: true; artifacts?: true; scheduleNote?: string; folders?: Capabilities["folders"]; steer: boolean; modes: PermMode[]; defaultMode?: PermMode; mode?: PermMode; compact: boolean; checkpoints?: boolean; models?: ModelInfo[]; efforts?: Effort[]; effort?: Effort; vision?: boolean }
  | { ev: "checkpoints"; items: CheckpointInfo[] }
  | { ev: "restore"; id: string; preview: boolean; changes: RestoreEntry[]; undoId?: string }
  | { ev: "user"; qid: string; text: string; images?: number; files?: FileNote[]; from?: PromptFrom }
  | { ev: "taken"; qid: string; woke?: true }
  | { ev: "text"; text: string }
  | { ev: "thought"; text: string }
  | { ev: "thought_end"; ms: number }
  | { ev: "tool"; id: string; name: string; status: ToolStatus; input?: unknown; output?: string; progress?: number; parent?: string; queued?: true; live?: string; ms?: number; startedAt?: number; code?: number | null; truncated?: true; cached?: true; screen?: ScreenOutcome; picture?: PictureInfo; media?: MediaRef; outcome?: ToolOutcome; check?: true }
  | { ev: "plan"; entries: PlanEntry[]; raw?: string; qid?: string; tool?: string }
  | { ev: "usage"; ctx: number; win: number; out: number; turn?: TurnTokens }
  | { ev: "approval"; id: string; title: string; options: ApprovalOption[]; change?: ApprovalChange; tool?: string; risk?: string; settings?: true; personOnly?: true; screen?: ScreenAsk; upload?: UploadAsk }
  | { ev: "question"; id: string; questions: QuestionItem[]; tool?: string }
  | { ev: "settled"; id: string }
  | { ev: "plan_proposal"; id: string }
  | { ev: "phase"; name: "" | "starting" | "compacting" }
  | { ev: "job"; id: string; title: string; status: "running" | "done" | "failed" | "stopped"; code?: number; startedAt?: number; last?: string }
  | { ev: "alive" }
  | { ev: "queue"; position: number }
  | { ev: "done"; stop: StopReason }
  | { ev: "retry"; reason: string; attempt: number; of: number; inSeconds: number }
  | { ev: "notice"; msg: string }
  | { ev: "error"; msg: string; status?: number; fault?: ModelFault }
  | { ev: "state.refused"; file: string; msg: string };

export type EventName = EngineEvent["ev"];

export type ModelFault = "answered" | "spent" | "silent" | "empty" | "refused" | "unknown address" | "dropped" | "tls";

export type Stamped<E extends EngineEvent = EngineEvent> = E & { seq: number; eid: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
