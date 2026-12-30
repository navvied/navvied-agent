import { CHECKERS_OFF, checkersFor } from "./checkers.ts";
import { leanSoul, referenceFor, soulFor, type Brain } from "./soul.ts";
import { DeviceStore } from "./devices.ts";
import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { deepestHolding, nestedRepositories, pinRepository, type FileWriters, type Repository, type AgentControl, type CompareChange, type MemoryPaths, NotSaved, ConversationGate, PROGRAM_IS_THE_MODEL, secretNames, ChatCompletionsProvider, type SkillInfo, SkillBook, loadSkills, type ComputerHelper, type MediaShelf, type ToolContext, loadAgents, Rules, hasRules, homeFrom, nativePaths, type RuleSet, commandHooks, keepMemoryReady, memoryText, noteTexts, connectMcp, OAuthStore, projectDirs, projectRootOf, type ModelSwitch, Checkpoints, Engine, FileSessionStore, MessagesApiProvider, OllamaProvider, ResponsesApiProvider, defaultTools, instructionFiles, loadInstructions, agentDirs, type AgentEngine, type ChatCompletionsConfig, type Credentials, type Provider, FallbackProvider, RetryProvider, type Billing, type FallbackLink, type RetryOptions, type OriginBook, type EngineOptions, type AgentProfile } from "@navvied/engine";
import { randomUUID } from "node:crypto";
import { CodexEngine, StreamEngine, type Lend, type ToolDesk, type TurnSource } from "@navvied/stream-engine";
import { HOSTED_SESSION_ENV, type Effort, type EngineEvent, type ModelInfo, type Result } from "@navvied/protocol";
import type { Options } from "./args.ts";
import { toolSwitch } from "./tools-info.ts";
import { TerminalState, backendFor } from "./terminal.ts";
import { SandboxState, sandboxSetting } from "./sandbox.ts";
import { rulesOf } from "./project-rules.ts";
import { accountPath, attachmentsDir, chatFilesDir, chatSessionsDir, checkpointsDir, configPath, mcpAuthPath, jobsDir, toolFilesDir, schedulesPath, skillLedgerPath, userSkillsDir, loadConfig, chatFolderOf, ownFoldersOf, stateSecretFiles, searchIndexPath, pluginStatePath, terminalStatePath, sandboxStatePath, spentModelsPath, a2aTokensPath, devicesPath, resolveModel, sessionsDir, type ConfigFile, type ModelEntry, type ResolvedModel, LOCAL_HOSTS, personalFolder, runsInCloud } from "./config.ts";
import { Conversations } from "./conversations.ts";
import { scheduleFor } from "./schedule-tool.ts";
import type { TaskDesk } from "./schedule-run.ts";
import type { IO } from "./io.ts";
import { PROGRAM_BRAIN, WITHIN_FOLDER_ENV, commandCompare, comparisonFor, freeByOrigin, holdOf, billingOf, type Origin } from "./compare-command.ts";
import { memoryPathsFor } from "./memory-ui.ts";
import { PERSON_CALLER, offlineDesk } from "./agent-desk.ts";
import { meaningFor, notesByMeaning, vectorsFor } from "./meaning.ts";
import { DEFAULT_SERVER, catalogOf, includedModel, navviedCatalogOf, readAccount } from "./account.ts";
import { SpentModels } from "./spent-models.ts";
import { instructionNamesFor, userInstructionFiles, PROVIDERS, SIGN_IN_PROGRAMS, knownEffort, signInVariables } from "./presets.ts";
import { adcCredentials } from "./adc.ts";
import { LiveProvider } from "./live-provider.ts";
import { engineLog } from "./engine-log.ts";
import { whyOf } from "./why.ts";
import { savedSecrets } from "./providers.ts";
import { credentialsFor } from "./logins.ts";
import { mediaFor } from "./media-setup.ts";
import type { LocalVisionConfig } from "./media-config.ts";
import { peerBook } from "./a2a-peers.ts";
import { PluginState, projectSkillDirs, heldSkillsNote, activeHooks, activePacks, activeSkills, mcpId, packServers, pluginPlaces, readPacks, trustedSkillDirs, withPackHooks } from "./plugins.ts";
import { PROGRAM_WAITS_FOR_TRUST, TOOL_SHELL, ownFolder, projectTrustFor } from "./project-trust.ts";

export function searchFor(env: Record<string, string | undefined>, options: { config?: string; sandboxed?: boolean }, proxied: boolean): NonNullable<ToolContext["search"]> {
  const order = env.NAVVIED_SEARCH_ORDER?.split(",").map((x) => x.trim()).filter(Boolean);
  return {
    ...(env.NAVVIED_SEARCH_URL ? { url: env.NAVVIED_SEARCH_URL } : {}),
    ...(order?.length ? { order } : {}),
    ...(proxied || options.sandboxed ? {} : { navvied: () => { const account = readAccount(accountPath(env, options.config)); return { server: account?.server ?? env.NAVVIED_SERVER ?? DEFAULT_SERVER, ...(account ? { token: account.token } : {}) }; } }),
  };
}

export type LocalVisionOf = (config: LocalVisionConfig) => Provider | undefined;

export function visionFor(file: ConfigFile | null, model: ResolvedModel, env: Record<string, string | undefined>, path: string, local?: LocalVisionOf): Provider | undefined {
  const v = file?.media?.vision;
  if (v && "local" in v) return local?.(v.local);
  const named = v?.model;
  if (named) {
    const other = resolved(named, file, env, path);
    return other.ok && other.value.provider && other.value.vision !== false ? serviceOf(named, other.value, file, env, path) : undefined;
  }
  return model.vision === true && model.provider ? serviceOf(model.name, model, file, env, path) : undefined;
}

export interface Created { engine: AgentEngine; dispose(): void; shutdown(): Promise<void>; entry: string; modelName: string; where: string; cwd: string; tools?: string[]; notes: string[]; heldSkills?: () => string | undefined; heldProject?: () => boolean; program?: true; compare?: CompareChange; compareEstimates?: true }

const credentialsOf = (m: { signIn?: { provider: string; file?: string }; adc?: { file: string; tokenUri: string; scope: string } }, env: Record<string, string | undefined>): Credentials | undefined =>
  m.signIn ? credentialsFor(m.signIn, env) : m.adc ? adcCredentials(m.adc) : undefined;

export type Wrap = (made: Provider, model: ResolvedModel) => Provider;

export function serviceOf(name: string, now: ResolvedModel, file: ConfigFile | null, env: Record<string, string | undefined>, path: string, wrap?: Wrap): Provider {
  const build = (m: ResolvedModel): Provider => { const made = providerFor(m.api, m.provider!, m.window, credentialsOf(m, env), m.pdf); return wrap ? wrap(made, m) : made; };
  const entry = file?.models[name];
  if (!entry?.provider && !entry?.endpoint && !entry?.local) return build(now);
  return new LiveProvider(() => { const f = loadConfig(path, env); return f.ok ? resolveModel(name, f.value, env, path) : { ok: false, error: f.error }; }, build, now, wrap !== undefined);
}

export interface Place { env: Record<string, string | undefined>; path: string; accountFile: string; sandboxed: boolean }

export function originFor(m: ResolvedModel, f: ConfigFile | null, server: string | undefined, at: Place): Origin {
  const e = f?.models[m.name];
  return { sandboxed: at.sandboxed, hostedSession: at.env[HOSTED_SESSION_ENV] === "1", included: includedModel(m.name, m.provider?.baseUrl, server), startedByNavvied: e?.local !== undefined, ...(m.provider ? { baseUrl: m.provider.baseUrl } : {}), key: m.provider?.apiKey !== undefined || e?.apiKey !== undefined || e?.apiKeyEnv !== undefined || e?.credential !== undefined, personKey: personKeyOf(e, f?.webProxy?.token, at.env, e?.endpoint ? f?.endpoints?.[e.endpoint] : undefined), proxied: e?.route !== undefined || f?.webProxy !== undefined };
}

export function billingNow(m: ResolvedModel, at: Place): Billing {
  const loaded = loadConfig(at.path, at.env);
  const f = loaded.ok ? loaded.value : null;
  const server = readAccount(at.accountFile)?.server;
  const e = f?.models[m.name];
  return billingOf(originFor(m, f, server, at), { signIn: m.signIn !== undefined, freeCatalog: e !== undefined && navviedCatalogOf(m.name, e, server) !== undefined });
}

const providerFor = (api: "chat" | "messages" | "responses" | "ollama" | undefined, cfg: ChatCompletionsConfig, window: number, credentials?: Credentials, pdf?: boolean): Provider =>
  api === "messages" ? new MessagesApiProvider({ ...(pdf ? { readsPdf: true } : {}), baseUrl: cfg.baseUrl, model: cfg.model, window, ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}), ...(cfg.headers ? { headers: cfg.headers } : {}), ...(credentials ? { credentials } : {}) })
  : api === "responses" ? new ResponsesApiProvider({ ...(pdf ? { readsPdf: true } : {}), baseUrl: cfg.baseUrl, model: cfg.model, ...(cfg.apiKey ? { apiKey: cfg.apiKey } : {}), ...(cfg.headers ? { headers: cfg.headers } : {}), ...(credentials ? { credentials } : {}) })
  : api === "ollama" ? new OllamaProvider({ baseUrl: cfg.baseUrl, model: cfg.model, contextTokens: window, ...(cfg.headers ? { headers: cfg.headers } : {}) })
  : new ChatCompletionsProvider(cfg, credentials);

function rulesFor(own: RuleSet | undefined, cwd: string, env: Record<string, string | undefined>): Rules | undefined {
  const set = rulesOf(own, cwd);
  return hasRules(set) ? new Rules(set, cwd, { ...nativePaths, home: homeFrom(env) }) : undefined;
}

const sourceScript = (): string | undefined => (process.argv[1] && /[\\/]main\.ts$/.test(process.argv[1]) ? process.argv[1] : process.argv[1] && !process.argv[1].startsWith("/$bunfs") && !process.argv[1].startsWith("B:\\~BUN") ? join(import.meta.dir, "main.ts") : process.argv[1]);

export function selfArgv(exec: string = process.execPath, script: string | undefined = sourceScript()): string[] {
  const compiled = !script || script.startsWith("/$bunfs") || script.startsWith("B:\\~BUN") || /[\\/]navvied(\.exe)?$/.test(exec);
  return compiled ? [exec] : [exec, script!];
}

export function guardCommandFor(configFile: string, cwd: string, platform: NodeJS.Platform = process.platform, exec: string = process.execPath, script: string | undefined = sourceScript()): string {
  const q = (s: string): string => (platform === "win32" ? `"${s.replace(/"/g, '\\"')}"` : `'${s.replace(/'/g, `'\\''`)}'`);
  const compiled = !script || script.startsWith("/$bunfs") || script.startsWith("B:\\~BUN") || /[\\/]navvied(\.exe)?$/.test(exec);
  return [q(exec), ...(compiled ? [] : [q(script!)]), "guard", "--config", q(configFile), "--cwd", q(cwd)].join(" ");
}

const retryFrom = (env: Record<string, string | undefined>): RetryOptions => {
  const more = Number(env.NAVVIED_RETRIES);
  return env.NAVVIED_RETRIES !== undefined && Number.isInteger(more) && more >= 0 && more <= 20 ? { attempts: more + 1 } : {};
};

type Serve = (name: string, model: ResolvedModel) => Provider;

const linkName = (id: string, file: ConfigFile | null): string => { const e = file?.models[id]; return e ? shownName(id, e) : id; };

function withFallback(first: Provider, name: string, file: ConfigFile | null, env: Record<string, string | undefined>, path: string, emit: (e: EngineEvent) => void, serve: Serve): Provider {
  const chain: FallbackLink[] = [{ id: name, name: linkName(name, file), provider: first }];
  for (const other of file?.fallback ?? []) {
    if (chain.some((l) => l.id === other)) continue;
    const next = resolved(other, file, env, path);
    if (!next.ok || next.value.cli || !next.value.provider || file?.models[other]?.display?.locked) continue;
    chain.push({ id: other, name: linkName(other, file), provider: serve(other, next.value) });
  }
  return chain.length > 1 ? new FallbackProvider(chain, (msg) => emit({ ev: "notice", msg }), { spent: new SpentModels(spentModelsPath(env)) }) : first;
}



export const secretsOf = (file: ConfigFile | null): string[] =>
  [...Object.values(file?.models ?? {}).map((m) => m.apiKey), ...Object.values(file?.endpoints ?? {}).map((e) => e.key), ...savedSecrets(PROVIDERS, file?.providers), file?.webProxy?.token].filter((k): k is string => !!k);

export function describeEntry(e: ModelEntry): string {
  if (e.signIn) return e.signIn.provider === "claude" ? "Through your Claude subscription, with navvied's own tools." : "Through your ChatGPT plan, with navvied's own tools.";
  if (e.command) return e.adapter === "codex" ? "Through your ChatGPT plan." : "Through a program you are signed in to.";
  try { return LOCAL_HOSTS.has(new URL(e.baseUrl ?? "").hostname) ? "On this computer." : "A hosted service."; } catch { return "A hosted service."; }
}

function describeModel(cli: { adapter?: string } | undefined, baseUrl: string | undefined): string {
  if (cli) return cli.adapter === "codex" ? "through your ChatGPT plan" : "through a program you are signed in to";
  try { return LOCAL_HOSTS.has(new URL(baseUrl ?? "").hostname) ? "running on this computer" : "through a hosted service"; } catch { return "through a hosted service"; }
}

const TOOL_NAMES = (): string[] => defaultTools().map((t) => t.name).filter((n) => n !== "BashOutput" && n !== "BashInput" && n !== "KillShell");
const brainFor = (name: string, model: string | undefined, small: boolean, shown?: string): Brain => ({ label: `"${shown ?? model ?? name}"`, tools: TOOL_NAMES(), small });

export function resolved(choice: string | undefined, file: ConfigFile | null, env: Record<string, string | undefined>, path: string): ReturnType<typeof resolveModel> {
  const r = resolveModel(choice, file, env, path);
  if (!r.ok || !r.value.provider || r.value.cli || r.value.efforts || r.value.provider.reasoning === "none") return r;
  const known = knownEffort({ baseUrl: r.value.provider.baseUrl, model: r.value.provider.model, ...(r.value.signIn ? { signIn: r.value.signIn } : {}) });
  if (!known) return r;
  return { ok: true, value: { ...r.value, efforts: known.efforts, provider: { ...r.value.provider, ...(known.field ? { effortField: known.field } : {}) } } };
}

const THIS_COMPUTER = "This computer";
const LOOKS_LIKE_AN_ADDRESS = /^[a-z]+:\/\//i;
const shownName = (id: string, e: ModelEntry): string => [e.display?.name, e.model, id].find((n): n is string => !!n && !LOOKS_LIKE_AN_ADDRESS.test(n)) ?? id;
const hostOf = (address: string | undefined): string | undefined => { try { return address ? new URL(address).host : undefined; } catch { return undefined; } };
export function providerOf(e: ModelEntry, file?: ConfigFile | null): string | undefined {
  if (e.endpoint) return file?.endpoints?.[e.endpoint]?.name ?? e.endpoint;
  if (e.provider) return PROVIDERS.find((p) => p.id === e.provider)?.name ?? e.provider;
  if (e.local) return THIS_COMPUTER;
  if (e.signIn) return SIGN_IN_PROGRAMS.find((p) => p.id === e.signIn!.provider)?.label.split(",")[0];
  return hostOf(e.baseUrl);
}
export const modelInfoOf = (id: string, e: ModelEntry, file?: ConfigFile | null): ModelInfo => ({ id, name: shownName(id, e), ...(providerOf(e, file) ? { provider: providerOf(e, file)! } : {}), blurb: e.display?.blurb ?? describeEntry(e), ...(e.display?.brand ? { brand: e.display.brand } : {}), ...(e.display?.badge ? { badge: e.display.badge } : {}), ...(e.display?.locked ? { locked: true } : {}), ...(catalogOf(id, e) ? { catalog: catalogOf(id, e)! } : {}), ...(e.local?.tools !== undefined ? { tools: e.local.tools } : {}) });

function switcherFor(file: ConfigFile | null, current: string, env: Record<string, string | undefined>, path: string, window: number, efforts: Effort[] | undefined, serve: Serve): ModelSwitch | undefined {
  const own = Object.entries(file?.models ?? {}).filter(([, e]) => !e.command);
  if (own.length < 2) return undefined;
  return {
    models: own.map(([id, e]) => modelInfoOf(id, e, file)),
    current,
    ...(efforts?.length ? { efforts } : {}),
    use(id) {
      if (file?.models[id]?.display?.locked) return { error: `${file.models[id]!.display!.name ?? id} is not available yet.` };
      const next = resolved(id, file, env, path);
      if (!next.ok) return { error: next.error };
      if (next.value.cli || !next.value.provider) return { error: "That model runs in a different program, so it needs a new conversation." };
      return {
        provider: serve(id, next.value), window: next.value.window, small: next.value.small,
        ...(next.value.efforts ? { efforts: next.value.efforts } : {}),
        ...(next.value.vision !== undefined ? { vision: next.value.vision } : {}),
        persona: leanSoul(brainFor(id, next.value.provider.model, next.value.small, file?.models[id]?.display?.name)),
        ...(referenceFor(brainFor(id, next.value.provider.model, next.value.small, file?.models[id]?.display?.name)) ? { reference: referenceFor(brainFor(id, next.value.provider.model, next.value.small, file?.models[id]?.display?.name))! } : {}),
      };
    },
  };
}

export interface EngineExtras {
  launchedFrom?: Record<string, string>; programTools?: ToolDesk; originBook?: OriginBook; writers?: FileWriters; wake?: boolean; attended?: () => boolean; conversations?: Conversations; inbound?: true; computer?: ComputerHelper | (() => ComputerHelper | undefined); shelf?: MediaShelf; schedulesChanged?: () => void; backgroundChanged?: () => void; tasks?: TaskDesk; lookOnly?: boolean; bornOf?: readonly string[]; localVision?: LocalVisionOf; earlier?: string; colleague?: Colleague }
export interface Colleague { control: AgentControl; profile(conversation: string): AgentProfile | undefined }

const INBOUND_OFF = new Set(["Remember", "SkillManage", "Recall"]);
const whoOf = (p: AgentProfile | undefined): string | undefined => {
  const who = [p?.soul, p?.role ? `Your role: ${p.role}.` : undefined].filter(Boolean).join("\n\n");
  return who ? `# Who you are\n${who}` : undefined;
};
const withWho = (who: string | undefined, rest: string | undefined): string | undefined => (who ? `${who}${rest ? `\n\n${rest}` : ""}` : rest);

const AUTH_HEADERS = /auth|key|token|secret|session|cookie/i;
export const programKeyFiles = (env: Record<string, string | undefined>, config?: string): string[] => [configPath(env, config), accountPath(env, config), mcpAuthPath(env, config), ...stateSecretFiles(env)];

export const personKeyOf = (entry: ModelEntry | undefined, gatewayToken: string | undefined, env: Record<string, string | undefined>, endpoint?: { key?: string }): boolean =>
  (entry?.apiKey !== undefined && entry.apiKey !== gatewayToken) || entry?.apiKeyEnv !== undefined || entry?.credential !== undefined || entry?.signIn !== undefined || entry?.provider !== undefined || entry?.adc !== undefined
  || Object.keys(entry?.headers ?? {}).some((name) => AUTH_HEADERS.test(name)) || endpoint?.key !== undefined || env.NAVVIED_API_KEY !== undefined;

export function createEngine(options: Options, io: IO, say: (e: EngineEvent) => void, extras: EngineExtras = {}): Result<Created> {
  try { return builtEngine(options, io, say, extras); } catch (error) {
    if (!(error instanceof NotSaved)) throw error;
    return { ok: false, error: error.message };
  }
}

function builtEngine(options: Options, io: IO, say: (e: EngineEvent) => void, extras: EngineExtras): Result<Created> {
  const path = configPath(io.env, options.config), folder = personalFolder(io.env, options.config);
  const file = loadConfig(path, io.env);
  if (!file.ok) return file;
  const model = resolved(options.model, file.value, io.env, path);
  if (!model.ok) return model;

  const kind = options.kind ?? "agent";
  if (kind === "chat" && model.value.cli) return { ok: false, error: "A chat needs a model that navvied runs itself, not one reached through another program." };
  const sessionId = options.session ?? randomUUID(), chatRoot = resolve(chatFilesDir(io.env));
  const cwd = kind === "chat" && (options.cwd === undefined || resolve(options.cwd) === chatRoot) ? chatFolderOf(io.env, sessionId) : resolve(options.cwd ?? process.cwd());
  if (kind === "chat") { try { mkdirSync(cwd, { recursive: true, mode: 0o700 }); } catch {} }
  const repository = pinRepository(cwd), repositories: Repository[] = repository ? [repository] : [];
  const scanned = repository ? nestedRepositories(repository).then((found) => { repositories.push(...found); }) : Promise.resolve();
  const inRepository = (path: string) => deepestHolding(repositories, path);
  try { if (!statSync(cwd).isDirectory()) throw new Error(); } catch { return { ok: false, error: `--cwd "${cwd}" is not a directory` }; }
  const book = extras.conversations ?? new Conversations(kind, io.env, () => basename(cwd), options.config);
  const journal = extras.conversations || extras.inbound ? undefined : book.journal();
  const emit = journal ? (e: EngineEvent): void => { journal.record(e); say(e); } : say;
  const home = homeFrom(io.env);
  const projectTrust = projectTrustFor(io.env, options.trust && !extras.inbound ? cwd : undefined), trusted = (): boolean => projectTrust.folderTrusted(cwd);
  const checkers = kind === "agent" && !extras.inbound && !runsInCloud(options, io.env) ? checkersFor({ env: io.env, fetchFn: io.fetch ?? fetch, off: file.ok && file.value?.checkers === CHECKERS_OFF }) : undefined;
  const memory = (conversation: string): MemoryPaths => ({ ...memoryPathsFor(cwd, folder, conversation, home), trustedAt: projectTrust.trustedAt });
  const meaning = kind === "chat" || extras.inbound ? undefined : meaningFor(file.value?.memory?.embeddings, io.env, vectorsFor(searchIndexPath(io.env)));
  const byMeaning = meaning && notesByMeaning(meaning, (conversation = sessionId) => noteTexts(memory(conversation)));
  const ready = kind === "chat" || extras.inbound ? undefined : keepMemoryReady(() => memory(sessionId), (error) => io.stderr.write(`navvied memory: the notes could not be made ready: ${whyOf(error)}\n`));
  const standing = (conversation: string, request: string, small?: boolean, touched?: readonly string[]): string | undefined => {
    const text = memoryText(memory(conversation), request, byMeaning?.like(), small, touched), why = text ? byMeaning?.notice() : undefined;
    ready?.again();
    return why ? `${text}\n(${why})` : text;
  };
  const common = { cwd, window: model.value.window, emit };
  const { cli, provider } = model.value;
  const theirInstructions = userInstructionFiles({ home, env: io.env }, cli), names = instructionNamesFor(cli);
  const shown = file.value?.models[model.value.name]?.display?.name;
  const brain: Brain = { label: cli ? (cli.adapter === "codex" ? "the model of the user's ChatGPT plan" : "the model of the program the user is signed in to") : `"${shown ?? provider?.model ?? model.value.name}"`, ...(cli ? { program: true, ownTools: TOOL_NAMES() } : { tools: TOOL_NAMES(), small: model.value.small }), ...(kind === "chat" ? { chat: true } : {}) };
  const layersFor = (touched: readonly string[] = [], notes?: string): string => (extras.inbound ? loadInstructions(cwd, undefined, undefined, names, touched, [], home, projectTrust.trustedAt) : loadInstructions(cwd, folder, notes, names, touched, theirInstructions, home, projectTrust.trustedAt));
  const programPersona = (lent: boolean): string => `${soulFor({ ...brain, lent })}${extras.earlier ? `\n\n${extras.earlier}` : ""}`;
  const programContext: TurnSource = async ({ userText, touched, small }) => {
    try { await byMeaning?.prepare({ userText, conversation: sessionId }); } catch {}
    return { instructions: layersFor(touched), ...(extras.inbound ? {} : { notes: standing(sessionId, userText, small, touched) }) };
  };
  const rules = rulesFor(file.value?.permissions, cwd, io.env);
  const program = cli && { ...common, ...(rules ? { rules } : {}), entry: { id: model.value.name, name: shown ?? model.value.name }, persona: programPersona(false), context: programContext, ...(options.session ? { sessionId: options.session } : {}), guard: guardCommandFor(path, cwd), command: cli.command, args: cli.args, env: { ...cli.env, [TOOL_SHELL]: "1" }, signIn: signInVariables(cli.command), trusted, own: (conversation: string) => ownFoldersOf(io.env, options.config, conversation, cwd), held: () => (!trusted() && projectTrust.itemsOf(cwd).length ? PROGRAM_WAITS_FOR_TRUST : undefined), ...(extras.launchedFrom ? { base: { ...process.env, ...extras.launchedFrom } } : {}), ...(cli.model ? { model: cli.model } : {}), ...(cli.models?.length ? { models: cli.models.map((m) => ({ id: m.id, name: m.name, ...(m.badge ? { badge: m.badge } : {}), ...(m.blurb ? { blurb: m.blurb } : {}) })) } : {}), ...(model.value.efforts ? { efforts: model.value.efforts } : {}) };
  const scrub = { from: { ...process.env, ...extras.launchedFrom, [TOOL_SHELL]: "1" }, drop: secretNames(io.env), keep: [...(file.value?.terminal?.env ?? []), ...(io.env.NAVVIED_TERMINAL_ENV?.split(",").map((n) => n.trim()).filter(Boolean) ?? [])] };
  const pluginState = new PluginState(pluginStatePath(io.env));
  const own = model.value.provider;
  const place: Place = { env: io.env, path, accountFile: accountPath(io.env, options.config), sandboxed: options.sandboxed === true };
  const billed: Wrap = (made, m) => new RetryProvider(made, { ...retryFrom(io.env), billing: () => billingNow(m, place) });
  const serve: Serve = (name, m) => serviceOf(name, m, file.value, io.env, path, billed);
  const comparing = comparisonFor(file.value?.skills?.compare, cli ? PROGRAM_BRAIN : own && { baseUrl: own.baseUrl, model: own.model, window: model.value.window, free: freeByOrigin(originFor(model.value, file.value, readAccount(place.accountFile)?.server, place)), ...(model.value.api ? { api: model.value.api } : {}), ...(own.apiKey ? { key: own.apiKey } : {}) }, io.env, selfArgv());
  const comparer = "command" in comparing && !extras.inbound ? commandCompare(comparing.command, io.env, comparing.env) : undefined;
  const compareHeld = holdOf(comparing);
  const places = pluginPlaces(folder);
  const live = kind === "chat" ? [] : activePacks(pluginState, projectTrust, readPacks(folder, places.lock, cwd), cwd);
  const hookConfig = withPackHooks(activeHooks(pluginState, file.value?.hooks), live);
  const switcher = cli ? undefined : switcherFor(file.value, model.value.name, io.env, path, model.value.window, model.value.efforts, serve);
  const skillsNow = (): SkillInfo[] => {
    const all = activeSkills(pluginState, { user: userSkillsDir(folder), project: trustedSkillDirs(cwd, projectTrust), plugins: live.map((p) => join(p.dir, "skills")) }, projectTrust), own = extras.colleague?.profile(engine.sessionId)?.skills;
    return own ? all.filter((s) => own.includes(s.name)) : all;
  };
  const originBook = extras.originBook ?? new DeviceStore(devicesPath(io.env)).originBook;
  const born = extras.bornOf ?? [];
  const sessionNow = (): string => engine.sessionId;
  const toolSide = (): Omit<EngineOptions, "provider"> => ({
    ...common,
    sessionId,
    ownFolders: (conversation: string) => ownFoldersOf(io.env, options.config, conversation, cwd),
    attachments: attachmentsDir(io.env),
    toolOn: extras.inbound ? ((on) => (name: string) => on(name) && !INBOUND_OFF.has(name))(toolSwitch(new PluginState(pluginStatePath(io.env)))) : toolSwitch(new PluginState(pluginStatePath(io.env))),
    ...(extras.inbound ? { outside: true as const } : file.value?.a2a && Object.keys(file.value.a2a.peers).length ? { peers: peerBook(file.value.a2a.peers, io.env, io.fetch, undefined, options.config) } : {}),
    backend: backendFor(new TerminalState(terminalStatePath(io.env)), file.value?.terminal),
    env: scrub,
    trusted,
    ...(checkers ? { checkers } : {}),
    confinement: { setting: () => sandboxSetting(new SandboxState(sandboxStatePath(io.env)), file.value?.sandbox), hide: () => programKeyFiles(io.env, options.config), protect: () => programKeyFiles(io.env, options.config), repositories: () => repositories, ready: scanned },
    jobsDir: jobsDir(io.env),
    ...(extras.backgroundChanged ? { backgroundChanged: extras.backgroundChanged } : {}),
    originBook,
    bornOf: born,
    ...(extras.inbound ? {} : { recall: book.recall(sessionNow) }),
    ...(extras.colleague ? { colleagues: extras.colleague.control } : kind === "agent" && !extras.inbound && !options.sandboxed ? { colleagues: offlineDesk(folder, sessionsDir(io.env)).controlFor(PERSON_CALLER) } : {}),
    schedule: scheduleFor({ env: io.env, file: schedulesPath(io.env), webProxy: file.value?.webProxy, cwd, chat: kind === "chat", changed: extras.schedulesChanged, desk: extras.tasks, lookOnly: extras.lookOnly, originBook }),
    toolFolder: (tool) => join(toolFilesDir(io.env), sessionNow(), tool),
    toolFolderRoot: () => join(toolFilesDir(io.env), sessionNow()),
    ...(repository ? { repository } : {}),
    ...(extras.computer ? { computer: extras.computer } : {}),
    ...(extras.shelf ? { shelf: extras.shelf } : {}),
    ...(extras.attended ? { attended: extras.attended } : {}),
    ...(Number(io.env.NAVVIED_ASK_WAIT_SECONDS) >= 0 && io.env.NAVVIED_ASK_WAIT_SECONDS ? { askWaitMs: Number(io.env.NAVVIED_ASK_WAIT_SECONDS) * 1000 } : {}),
    secrets: secretsOf(file.value),
    kind,
    ...(options.sandboxed ? { sandboxed: true } : {}),
    ...(io.env[WITHIN_FOLDER_ENV] === "1" ? { within: true as const } : {}),
    ...(kind === "chat" ? {} : {
      agents: loadAgents([...live.map((p) => join(p.dir, "agents")), ...agentDirs(io.env.HOME ?? io.env.USERPROFILE ?? homedir(), folder, []), ...(trusted() ? projectTrust.agentDirsOf(cwd) : [])]),
      ...(rules ? { rules } : {}),
    home,
      ...(hookConfig ? { hooks: commandHooks(hookConfig, cwd, () => sessionId, scrub) } : {}),
      skills: skillsNow,
      held: () => [...skillsNow().filter((s) => !s.trusted), ...(trusted() ? [] : loadSkills({ project: projectSkillDirs(cwd) }))],
      skillBook: new SkillBook({ user: userSkillsDir(folder), project: join(projectRootOf(cwd, home), ".navvied", "skills"), ledger: skillLedgerPath(io.env) }, Date.now, (s) => projectTrust.answer(s, true)),
      skillApproval: () => file.value?.skills?.approval ?? "auto",
      ...(comparer ? { compare: comparer } : {}),
      ...(compareHeld ? { compareHeld } : {}),
    }),
    search: searchFor(io.env, options, !!file.value?.webProxy),
    ...(file.value?.webProxy ? { webProxy: file.value.webProxy } : {}),
    media: mediaFor(io.env, file.value?.media, { ...(options.config ? { config: options.config } : {}), ...(options.sandboxed ? { sandboxed: true } : {}), ...(file.value?.webProxy ? { webProxy: file.value.webProxy } : {}) }, visionFor(file.value, model.value, io.env, path, extras.localVision)),
    ...(io.env.NAVVIED_ALLOW_PRIVATE_NETWORK === "1" ? { allowPrivateNetwork: true } : {}),
    ...(kind === "chat" || extras.inbound ? {} : { memory }),
    ...(file.value?.applyPatch ? { applyPatch: file.value.applyPatch } : {}),
  });
  const connectPrograms = (host: Engine): void => {
    if (kind !== "agent" || !(file.value?.mcp || live.some((p) => Object.keys(p.mcp).length))) return;
    const off = new PluginState(pluginStatePath(io.env)).disabled();
    const servers = { ...Object.fromEntries(Object.entries(file.value?.mcp ?? {}).filter(([name]) => !off.has(mcpId(name))).map(([name, e]) => [name, { ...e, cwd: e.cwd ?? cwd }])), ...Object.fromEntries(Object.entries(packServers(live)).map(([name, e]) => [name, { ...e, cwd: e.cwd ?? cwd }])) };
    host.loadTools(connectMcp(servers, model.value.small, host.closing, { window: model.value.window, store: new OAuthStore(mcpAuthPath(io.env, options.config)), host: host.mcpHost }));
  };
  const programBrain = (): AgentEngine => {
    let lend: Lend | undefined;
    const gate = new ConversationGate(originBook);
    if (extras.programTools) {
      const host = new Engine({ ...toolSide(), provider: PROGRAM_IS_THE_MODEL, gate, heartbeatMs: 0 });
      connectPrograms(host);
      lend = { desk: extras.programTools, tools: host, persona: programPersona(true) };
    }
    const given = { ...program!, originBook, bornOf: born, gate, ...(lend ? { lend } : {}) };
    return cli!.adapter === "codex" ? new CodexEngine(given) : new StreamEngine(given);
  };
  const ownBrain = (): Engine => {
    const own = new Engine({
      ...toolSide(),
      small: model.value.small,
      ...(model.value.vision !== undefined ? { vision: model.value.vision } : {}),
      ...(!switcher && model.value.efforts?.length ? { efforts: model.value.efforts } : {}),
      ...(io.env.NAVVIED_CODE_OFFER === "always" ? { codeOffer: { mode: "always" as const } } : {}),
      ...(extras.wake ? { wake: true } : {}),
      ...(extras.writers ? { writers: extras.writers } : {}),
      provider: withFallback(serve(model.value.name, model.value), model.value.name, file.value, io.env, path, emit, serve),
      ...(io.engineLog ? { log: engineLog(io.engineLog, undefined, io.env) } : {}),
      store: new FileSessionStore(kind === "chat" ? chatSessionsDir(io.env) : sessionsDir(io.env)),
      persona: leanSoul(brain),
      ...(referenceFor(brain) ? { reference: referenceFor(brain)! } : {}),
      ...(switcher ? { switcher } : {}),
      ...(extras.colleague ? { own: (conversation: string) => { const p = extras.colleague!.profile(conversation); return p && { ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) }; } } : {}),
      model: { id: model.value.name, name: shown ?? provider?.model ?? model.value.name, ...(file.value?.models[model.value.name] ? { blurb: describeEntry(file.value.models[model.value.name]!) } : {}), ...(file.value?.models[model.value.name]?.display?.brand ? { brand: file.value.models[model.value.name]!.display!.brand! } : {}), ...(file.value?.models[model.value.name] && catalogOf(model.value.name, file.value.models[model.value.name]!) ? { catalog: catalogOf(model.value.name, file.value.models[model.value.name]!)! } : {}) },
      ...(kind === "chat" ? {} : { instructions: (request) => (extras.inbound ? layersFor(request.touched) : withWho(whoOf(extras.colleague?.profile(request.conversation)), layersFor(request.touched, standing(request.conversation, request.userText, request.small, request.touched)))) }),
      ...(byMeaning ? { prepare: byMeaning.prepare } : {}),
      ...(kind === "chat" || extras.inbound || !file.value?.memory?.extract ? {} : { memoryExtract: file.value.memory.extract }),
      ...(kind === "chat" ? {} : { checkpoints: new Checkpoints({ dir: checkpointsDir(io.env), session: sessionId, repositoryOf: inRepository }) }),
    });
    connectPrograms(own);
    return own;
  };
  const engine: AgentEngine = cli ? programBrain() : ownBrain();
  const notes = instructionFiles(cwd, folder, names, [], theirInstructions, home, projectTrust.trustedAt);
  let disposed = false;
  const end = (stop: () => Promise<void> | void): Promise<void> | void => {
    if (disposed) return;
    disposed = true;
    ready?.close();
    const ended = stop();
    if (!extras.conversations) book.close();
    return ended;
  };
  const dispose = (): void => { void end(() => engine.close()); };
  const shutdown = async (): Promise<void> => { await end(() => engine.shutdown()); };
  return { ok: true, value: { engine, dispose, shutdown, entry: model.value.name, modelName: shown || provider?.model || cli?.model || model.value.name, where: describeModel(cli, provider?.baseUrl), cwd, ...(kind === "chat" || cli ? {} : { heldSkills: () => heldSkillsNote(skillsNow(), projectTrust) }), ...(kind === "chat" || extras.inbound ? {} : { heldProject: () => !trusted() && projectTrust.itemsOf(cwd).length > 0 }), ...(cli ? { program: true as const } : { tools: defaultTools().map((t) => t.name) }), ...(comparer ? { compare: comparer, ...("command" in comparing && !comparing.custom ? { compareEstimates: true as const } : {}) } : {}), notes } };
}
