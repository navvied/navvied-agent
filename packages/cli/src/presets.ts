import type { ProviderEntry } from "./providers.ts";
import type { Effort } from "@navvied/protocol";
import type { ModelEntry } from "./config.ts";
import { FIRST_THERE, ONLY_BY_PATHS, parseFrontmatter, type ImportPart, type SessionPart, type SkillPlace } from "@navvied/engine";
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export interface LocalServer { name: string; baseUrl: string; models: string[]; ollama?: boolean }

const CLAUDE_MODELS = [
  { id: "default", name: "Let Claude Code choose", blurb: "Its own default for your plan." },
  { id: "opus", name: "Opus", blurb: "The most capable. Uses your plan faster." },
  { id: "sonnet", name: "Sonnet", blurb: "Fast and capable. A good everyday choice." },
  { id: "haiku", name: "Haiku", blurb: "The fastest and lightest." },
];

const CLAUDE_API_MODEL_IDS: Record<string, string> = { default: "claude-sonnet-5-5", opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5" };

export function programEntry(id: string, path: string, readable: boolean, chosen = "default"): { name: string; entry: ModelEntry } {
  if (id === "codex") {
    return readable
      ? { name: "codex", entry: { api: "responses", baseUrl: "https://chatgpt.com/backend-api/codex", model: "gpt-5.5", signIn: { provider: "chatgpt" }, vision: true, window: 200_000, display: { name: "ChatGPT" } } }
      : { name: "codex", entry: { command: path, adapter: "codex", window: 200_000, efforts: ["low", "medium", "high", "xhigh"] } };
  }
  const model = CLAUDE_MODELS.find((m) => m.id === chosen) ?? CLAUDE_MODELS[0]!;
  return readable
    ? { name: "claude", entry: { api: "messages", baseUrl: "https://api.anthropic.com/v1", model: CLAUDE_API_MODEL_IDS[model.id] ?? "claude-sonnet-5-5", signIn: { provider: "claude" }, vision: true, pdf: true, window: 200_000, display: { name: model.id === "default" ? "Claude" : `Claude ${model.name}` } } }
    : { name: "claude", entry: { command: path, window: 200_000, ...(model.id === "default" ? {} : { model: model.id }), models: CLAUDE_MODELS, efforts: ["low", "medium", "high", "xhigh", "max"] } };
}

export type ProgramMaker = "claude" | "codex";

export const PROGRAM_SIGN_IN: Readonly<Record<ProgramMaker, readonly string[]>> = {
  claude: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_IDENTITY_TOKEN", "ANTHROPIC_IDENTITY_TOKEN_FILE"],
  codex: ["CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_API_KEY", "OPENAI_IDENTITY_TOKEN_FILE", "OPENAI_IDENTITY_TOKEN_SOURCE"],
};

export const programMaker = (command: string): ProgramMaker | undefined => {
  const name = command.split(/[\\/]/).at(-1)!.replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
  return name === "claude" || name === "codex" ? name : undefined;
};

export const signInVariables = (command: string): readonly string[] => {
  const maker = programMaker(command);
  return maker ? PROGRAM_SIGN_IN[maker] : [];
};

export const SIGN_IN_PROGRAMS: readonly { id: string; label: string; command: string }[] = [
  { id: "claude", label: "Claude, with your subscription", command: "claude" },
  { id: "codex", label: "Codex, with your ChatGPT plan", command: "codex" },
];

export const ACCOUNT_PROGRAMS: readonly { id: string; command: string; name: string; program: string; page: string }[] = [
  { id: "claude-code", command: "claude", name: "Claude", program: "Claude Code", page: "https://claude.com/product/claude-code" },
  { id: "codex", command: "codex", name: "ChatGPT", program: "Codex", page: "https://developers.openai.com/codex" },
];

const LOCAL_NAMES: Record<number, string> = { 11434: "Ollama", 1234: "LM Studio", 8080: "llama.cpp", 8000: "vLLM" };
export const localName = (baseUrl: string): string => LOCAL_NAMES[Number(new URL(baseUrl).port)] ?? "A model server";

const MOST_MEMORY_TOKENS = 16_384;
const UNKNOWN_MODEL_MEMORY_TOKENS = 8_192;

export async function memoryFor(fetchFn: typeof fetch, root: string, model: string): Promise<number> {
  try {
    const res = await fetchFn(`${root}/api/show`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) });
    const info = ((await res.json()) as { model_info?: Record<string, unknown> }).model_info ?? {};
    const supported = Object.entries(info).find(([k, v]) => k.endsWith(".context_length") && typeof v === "number")?.[1] as number | undefined;
    return supported ? Math.min(MOST_MEMORY_TOKENS, supported) : UNKNOWN_MODEL_MEMORY_TOKENS;
  } catch { return UNKNOWN_MODEL_MEMORY_TOKENS; }
}

export function authHeaders(api: ModelEntry["api"], key: string | undefined): Record<string, string> {
  if (!key) return api === "messages" ? { "anthropic-version": "2023-06-01" } : {};
  return api === "messages" ? { "x-api-key": key, "anthropic-version": "2023-06-01" } : { authorization: `Bearer ${key}` };
}

export const SKILL_FOLDERS: readonly string[] = [".claude/skills", ".agents/skills", ".navvied/skills"];

const AGENTS_FILES = `AGENTS.override.md${FIRST_THERE}AGENTS.md`;
export const INSTRUCTION_FILE_NAMES: readonly string[] = ["NAVVIED.md", AGENTS_FILES, "CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", "GEMINI.md", "QWEN.md", "CRUSH.md", ".cursorrules", ".windsurfrules", ".clinerules", ".github/copilot-instructions.md", ".claude/rules/*.md", ".cursor/rules/*.{md,mdc}", `${ONLY_BY_PATHS}.github/instructions/*.instructions.md`];

const LOADED_BY_THE_PROGRAM: Readonly<Record<"claude" | "codex", readonly string[]>> = { claude: ["CLAUDE.md", "CLAUDE.local.md", ".claude/CLAUDE.md", ".claude/rules/*.md"], codex: [AGENTS_FILES] };
const programOf = (program: { adapter?: string }): "claude" | "codex" => (program.adapter === "codex" ? "codex" : "claude");

export const instructionNamesFor = (program?: { adapter?: string }): readonly string[] => (program ? INSTRUCTION_FILE_NAMES.filter((n) => !LOADED_BY_THE_PROGRAM[programOf(program)].includes(n)) : INSTRUCTION_FILE_NAMES);

export function knownEffort(entry: { baseUrl?: string; model?: string; signIn?: { provider: string } }): { efforts: Effort[]; field?: "reasoning" } | undefined {
  let host = "";
  try { host = new URL(entry.baseUrl ?? "").hostname; } catch {}
  const model = entry.model ?? "";
  if (host === "api.anthropic.com" || entry.signIn?.provider === "claude") {
    if (/^claude-(fable|mythos|opus|sonnet|haiku)-5/.test(model) || /^claude-opus-4-[78]/.test(model)) return { efforts: ["low", "medium", "high", "xhigh", "max"] };
    if (/^claude-(opus|sonnet)-4-6/.test(model) || /^claude-mythos-preview/.test(model)) return { efforts: ["low", "medium", "high", "max"] };
    if (/^claude-opus-4-5/.test(model)) return { efforts: ["low", "medium", "high"] };
    return undefined;
  }
  if (host === "api.deepseek.com") return { efforts: ["low", "high", "max"] };
  if (host === "openrouter.ai") return { efforts: ["minimal", "low", "medium", "high", "xhigh", "max"], field: "reasoning" };
  return undefined;
}

export const PROVIDERS: readonly ProviderEntry[] = [
  { id: "lmstudio", name: "LM Studio", base: "http://localhost:1234/v1", keyOptional: true },
  { id: "deepseek", name: "DeepSeek", base: "https://api.deepseek.com", getKey: "https://platform.deepseek.com/api_keys" },
  { id: "openai", name: "OpenAI API", base: "https://api.openai.com/v1", fields: [{ id: "org", label: "Organization ID", header: "OpenAI-Organization" }, { id: "project", label: "Project ID", header: "OpenAI-Project" }], getKey: "https://platform.openai.com/settings/organization/api-keys" },
  { id: "anthropic", name: "Anthropic", base: "https://api.anthropic.com/v1", fields: [{ id: "workspace", label: "Workspace ID", ph: "Required with an API key that isn’t scoped to a workspace", header: "anthropic-workspace-id" }], api: "messages", getKey: "https://platform.claude.com/settings/keys" },
  { id: "gemini", name: "Gemini API", base: "https://generativelanguage.googleapis.com/v1beta/openai/", getKey: "https://aistudio.google.com/apikey" },
  { id: "azure", name: "Microsoft Foundry", base: "https://{resource}.services.ai.azure.com/openai/v1/", fields: [{ id: "resource", label: "Resource name", ph: "YOUR-RESOURCE-NAME", required: true }], keyHeader: "api-key" },
  { id: "huggingface", name: "Hugging Face", base: "https://router.huggingface.co/v1", fields: [{ id: "billTo", label: "Bill to organization", ph: "my-org-name", header: "X-HF-Bill-To" }], getKey: "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained" },
  { id: "fireworks", name: "Fireworks AI", base: "https://api.fireworks.ai/inference/v1", getKey: "https://app.fireworks.ai/settings/users/api-keys" },
  { id: "openrouter", name: "OpenRouter", base: "https://openrouter.ai/api/v1", getKey: "https://openrouter.ai/keys" },
  { id: "novita", name: "Novita AI", base: "https://api.novita.ai/openai/v1", getKey: "https://novita.ai/settings/key-management" },
  { id: "vercel", name: "Vercel AI Gateway", base: "https://ai-gateway.vercel.sh/v1" },
  { id: "zai", name: "Z.AI", base: "https://api.z.ai/api/paas/v4", getKey: "https://z.ai/manage-apikey/apikey-list" },
  { id: "kimi", name: "Kimi", regions: [{ id: "intl", label: "International", base: "https://api.moonshot.ai/v1", keyUrl: "https://platform.kimi.ai/console/api-keys" }, { id: "cn", label: "China", base: "https://api.moonshot.cn/v1", keyUrl: "https://platform.kimi.com/console/api-keys" }] },
  { id: "gmi", name: "GMI Cloud", base: "https://api.gmi-serving.com/v1", getKey: "https://console.gmicloud.ai" },
  { id: "nebius", name: "Nebius Token Factory", base: "https://api.tokenfactory.nebius.com/v1/", getKey: "https://tokenfactory.nebius.com/project/api-keys" },
  { id: "actual", name: "Actual", base: "https://api.actual.inc/v1", fields: [{ id: "cluster", label: "Cluster ID", header: "X-Cluster-ID" }] },
  { id: "xai", name: "xAI", base: "https://api.x.ai/v1", getKey: "https://console.x.ai/team/default/api-keys" },
  { id: "alibaba", name: "Alibaba Cloud Model Studio", regions: [{ id: "sg", label: "Singapore", base: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", keyUrl: "https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key" }, { id: "us", label: "US (Virginia)", base: "https://dashscope-us.aliyuncs.com/compatible-mode/v1" }, { id: "hk", label: "China (Hong Kong)", base: "https://cn-hongkong.dashscope.aliyuncs.com/compatible-mode/v1" }, { id: "cn", label: "China (Beijing)", base: "https://dashscope.aliyuncs.com/compatible-mode/v1" }], keyNote: "API Keys are region-specific." },
  { id: "kilo", name: "Kilo Code", base: "https://ai-gateway.kilo.ai/api/v1", fields: [{ id: "org", label: "Organization ID", ph: "your_org_id", header: "X-KiloCode-OrganizationId" }] },
  { id: "mimo", name: "Xiaomi MiMo", base: "https://api.xiaomimimo.com/v1", keyHeader: "api-key" },
  { id: "commandcode", name: "Command Code", base: "https://api.commandcode.ai/provider/v1", getKey: "https://commandcode.ai/settings/keys" },
  { id: "stepfun", name: "StepFun", regions: [{ id: "intl", label: "International", base: "https://api.stepfun.ai/v1", keyUrl: "https://platform.stepfun.ai/interface-key" }, { id: "cn", label: "China", base: "https://api.stepfun.com/v1", keyUrl: "https://platform.stepfun.com/interface-key" }] },
  { id: "meta", name: "Meta Model API", base: "https://api.meta.ai/v1", api: "responses" },
  { id: "deepinfra", name: "DeepInfra", base: "https://api.deepinfra.com/v1/openai" },
  { id: "together", name: "Together AI", base: "https://api.together.ai/v1", getKey: "https://api.together.ai/settings/projects/~current/api-keys" },
  { id: "groq", name: "Groq", base: "https://api.groq.com/openai/v1" },
  { id: "cerebras", name: "Cerebras", base: "https://api.cerebras.ai/v1", getKey: "https://cloud.cerebras.ai" },
  { id: "mistral", name: "Mistral AI", base: "https://api.mistral.ai/v1", getKey: "https://console.mistral.ai/api-keys" },
  { id: "bedrock", name: "Amazon Bedrock", base: "https://bedrock-runtime.{region}.amazonaws.com/openai/v1", fields: [{ id: "region", label: "Region", ph: "us-east-1", required: true }], keyLabel: "Amazon Bedrock API key" },
  { id: "upstage", name: "Upstage", base: "https://api.upstage.ai/v1" },
  { id: "ollama-cloud", name: "Ollama", base: "https://ollama.com/v1" },
  { id: "tokenhub", name: "Tencent TokenHub", regions: [{ id: "sg", label: "Singapore (Global)", base: "https://tokenhub-intl.tencentcloudmaas.com/v1" }, { id: "gz", label: "Guangzhou (Chinese mainland)", base: "https://tokenhub.tencentcloudmaas.com/v1" }, { id: "us", label: "Silicon Valley (United States)", base: "https://tokenhub-us.tencentcloudmaas.tech/v1" }] },
  { id: "mimo-plan", name: "Xiaomi MiMo Token Plan", regions: [{ id: "cn", label: "China Cluster", base: "https://token-plan-cn.xiaomimimo.com/v1" }, { id: "sgp", label: "Singapore Cluster", base: "https://token-plan-sgp.xiaomimimo.com/v1" }, { id: "ams", label: "European Cluster", base: "https://token-plan-ams.xiaomimimo.com/v1" }], keyHeader: "api-key" },
  { id: "ramp", name: "Router", base: "https://api.router.com/v1", api: "responses" },
  { id: "nvidia", name: "NVIDIA", base: "https://integrate.api.nvidia.com/v1" },
  { id: "perplexity", name: "Perplexity", base: "https://api.perplexity.ai/v1", api: "responses" },
  { id: "arcee", name: "Arcee", base: "https://api.arcee.ai/api/v1" },
  { id: "minimax", name: "MiniMax", base: "https://api.minimax.io/v1" },
  { id: "zai-plan", name: "GLM Coding Plan", base: "https://api.z.ai/api/coding/paas/v4" },
  { id: "tokenplan", name: "Tencent Token Plan", base: "https://tokenhub-intl.tencentcloudmaas.com/plan/v3", evidence: "community" },
  { id: "minimax-plan", name: "MiniMax Token Plan", regions: [{ id: "intl", label: "minimax.io", base: "https://api.minimax.io/anthropic/v1" }, { id: "cn", label: "minimax.cn", base: "https://api.minimax.cn/anthropic/v1" }], api: "messages", evidence: "community" },
  { id: "alibaba-coding", name: "Alibaba Coding Plan", regions: [{ id: "sg", label: "Singapore", base: "https://coding-intl.dashscope.aliyuncs.com/v1" }, { id: "cn", label: "China", base: "https://coding.dashscope.aliyuncs.com/v1" }], evidence: "community" },
  { id: "alibaba-token", name: "Alibaba Token Plan", regions: [{ id: "sg", label: "Singapore", base: "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1" }, { id: "cn", label: "China (Beijing)", base: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1" }], evidence: "community" },
  { id: "opencode", name: "OpenCode Console", base: "https://opencode.ai/inference/openai/v1", routes: [{ protocol: "chat-completions", api: "chat" }, { protocol: "responses", api: "responses" }, { protocol: "messages", api: "messages" }], getKey: "https://opencode.ai/console" },
  { id: "opencode-go", name: "OpenCode Go", base: "https://opencode.ai/inference/go/openai/v1", routes: [{ protocol: "chat-completions", api: "chat" }, { protocol: "responses", api: "responses" }, { protocol: "messages", api: "messages" }], sessionHeader: "x-opencode-session" },
  { id: "vertex", name: "Vertex AI", base: "https://aiplatform.googleapis.com/v1/projects/{project}/locations/{location}/endpoints/openapi", fields: [{ id: "project", label: "Project ID", ph: "PROJECT_ID", required: true }, { id: "location", label: "Location", ph: "global", required: true }], adc: { env: "GOOGLE_APPLICATION_CREDENTIALS", wellKnown: { posix: ".config/gcloud/application_default_credentials.json", windows: "gcloud\\application_default_credentials.json" }, tokenUri: "https://oauth2.googleapis.com/token", scope: "https://www.googleapis.com/auth/cloud-platform" } },
];

export const API_STYLES = {
  chat: { label: "OpenAI" },
  responses: { label: "OpenAI responses" },
  messages: { label: "Anthropic", path: /\/anthropic(\/|$)/ },
  ollama: { label: "Ollama", port: "11434" },
} as const satisfies Record<"chat" | "responses" | "messages" | "ollama", { label: string; path?: RegExp; port?: string }>;

export const MODEL_HUB = { base: "https://huggingface.co", tokenProvider: "huggingface" } as const;

export const RECOMMENDED_MODELS = [
  { repo: "Qwen/Qwen2.5-Coder-7B-Instruct-GGUF", kind: "coding", licence: "apache-2.0" },
  { repo: "unsloth/Qwen3-4B-Instruct-2507-GGUF", kind: "instruct", licence: "apache-2.0" },
  { repo: "Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF", kind: "coding", licence: "apache-2.0" },
] as const;

export const RUNTIME = {
  tag: "b12651",
  commit: "f5e6915c28f10330885fcb9243a93ae98d3115ab",
  base: "https://github.com/ggml-org/llama.cpp/releases/download",
  assets: [
    { os: "linux", arch: "x64", backend: "cpu", file: "llama-b12651-bin-ubuntu-x64.tar.gz", sha256: "17b242259181d5b1b1f7719aba27929700a8b0dab39bfaef1b971a992b397b38", size: 23297838 },
    { os: "linux", arch: "x64", backend: "vulkan", file: "llama-b12651-bin-ubuntu-vulkan-x64.tar.gz", sha256: "0bbcf2093f15c64c8a9bf54b809c9b2c812b982992dc2fbc9b36720c1d32cf13", size: 36976824 },
    { os: "linux", arch: "x64", backend: "cuda12", file: "llama-b12651-bin-ubuntu-cuda-12.8-x64.tar.gz", sha256: "cb099350c6a025e67eefaa13f2b67b2dcce53e38a0da22476e070d166ef367ea", size: 220195495, with: { file: "cudart-llama-b12651-bin-ubuntu-cuda-12.8-x64.tar.gz", sha256: "485df8f0b0ab30c15807d25fd23a821aeaef62a3947722c683429491a5e0d027", size: 594371475 } },
    { os: "linux", arch: "x64", backend: "cuda13", file: "llama-b12651-bin-ubuntu-cuda-13.5-x64.tar.gz", sha256: "78ffa8d39ee0e54108a33b9f81affca3748e4e1d079d7d8b03368ab6986c6c76", size: 224478514, with: { file: "cudart-llama-b12651-bin-ubuntu-cuda-13.5-x64.tar.gz", sha256: "73bd842d8d178f2ad7a8053eb218a94e0ba9e991965584d0b7af9135cde2d7c6", size: 444078776 } },
    { os: "linux", arch: "arm64", backend: "cpu", file: "llama-b12651-bin-ubuntu-arm64.tar.gz", sha256: "b4a8d17e16a1b42f6a1395dc5cd6967ec0d98005eb3be85b7eb893b082306ed4", size: 18813487 },
    { os: "linux", arch: "arm64", backend: "vulkan", file: "llama-b12651-bin-ubuntu-vulkan-arm64.tar.gz", sha256: "138f97d9d448b7a55c4b839366bba6e2ac7fba634f9160c9a4775a2051a1c7cb", size: 29928246 },
    { os: "macos", arch: "arm64", backend: "metal", file: "llama-b12651-bin-macos-arm64.tar.gz", sha256: "264fd872de61679c45ad57e1e21c2a2a54e29b35734ecf3d50f24166447ab8d2", size: 16644358 },
    { os: "macos", arch: "x64", backend: "cpu", file: "llama-b12651-bin-macos-x64.tar.gz", sha256: "34c19771545479a783d3b68c446383ab703033890c052d3ff0b860a5c9f59e56", size: 12434934 },
    { os: "windows", arch: "x64", backend: "cpu", file: "llama-b12651-bin-win-cpu-x64.zip", sha256: "b2d794fa7587aba29f654d717ff9b73e31caeabf50a7766692903008bbe0855d", size: 25096571 },
    { os: "windows", arch: "x64", backend: "vulkan", file: "llama-b12651-bin-win-vulkan-x64.zip", sha256: "e58fa9a137d8046c69334005ad6fb3e904ddc7e56f2a61ad1b844335826ef3f4", size: 38939211 },
    { os: "windows", arch: "x64", backend: "cuda12", file: "llama-b12651-bin-win-cuda-12.4-x64.zip", sha256: "1a6c090f76fab41260b5b7597c6fb1add1fad2efaac692ae2673a22366220a29", size: 358031654, with: { file: "cudart-llama-bin-win-cuda-12.4-x64.zip", sha256: "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6", size: 391443627 } },
    { os: "windows", arch: "x64", backend: "cuda13", file: "llama-b12651-bin-win-cuda-13.5-x64.zip", sha256: "5ad87e0771f3a129f6461b5fc706d8c2c5e5b71b2bd1f953a4221ca4d7797fef", size: 225702093, with: { file: "cudart-llama-bin-win-cuda-13.5-x64.zip", sha256: "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba", size: 426314199 } },
    { os: "windows", arch: "arm64", backend: "cpu", file: "llama-b12651-bin-win-cpu-arm64.zip", sha256: "756a62761e476536f007c866d46fa14125f6ca32d98cee6af14685659bd9f244", size: 13190749 },
    { os: "windows", arch: "arm64", backend: "vulkan", file: "llama-b12651-bin-win-vulkan-arm64.zip", sha256: "430849ca03a2a891baa90091670df45f29b90c2ec445aab2ad7d830ff423303c", size: 26601338 },
  ],
} as const satisfies import("./runtime.ts").RuntimePin;

export const RUNTIME_DRIVERS = { cuda12: { linux: "570.26", windows: "551.61" }, cuda13: { linux: "620", windows: "620" } } as const;

export interface ImportPlace { home: string; cwd: string; folder: string; env: Readonly<Record<string, string | undefined>>; windows: boolean }
export interface ImportSource { id: string; name: string; parts: (p: ImportPlace) => ImportPart[]; skills: (p: ImportPlace) => SkillPlace[]; sessions?: (p: ImportPlace) => SessionPart[] }

const projectSlugs = (cwd: string): string[] => [...new Set([cwd.replace(/[\\/:]/g, "-"), cwd.replace(/[^A-Za-z0-9]/g, "-")])];
interface AgentHome { variable?: string; folder: string }
export const INSTRUCTION_HOMES = [
  { variable: "CLAUDE_CONFIG_DIR", folder: ".claude", file: "CLAUDE.md" },
  { variable: "CODEX_HOME", folder: ".codex", file: "AGENTS.md" },
  { folder: ".gemini", file: "GEMINI.md" },
] as const;
const [CLAUDE_HOME, CODEX_HOME] = INSTRUCTION_HOMES;
const LETTA_HOME: AgentHome = { variable: "LETTA_CONFIG_DIR", folder: ".letta" };

export type UserPlace = Pick<ImportPlace, "home" | "env">;
const folderOf = (p: UserPlace, home: AgentHome): string => (home.variable && p.env[home.variable]) || join(p.home, home.folder);
const loadsItself = (program: { adapter?: string } | undefined): AgentHome | undefined => (program ? { claude: CLAUDE_HOME, codex: CODEX_HOME }[programOf(program)] : undefined);
export const userInstructionFiles = (p: UserPlace, program?: { adapter?: string }): string[] => INSTRUCTION_HOMES.filter((h) => h !== loadsItself(program)).map((h) => join(folderOf(p, h), h.file));

const agentFolders = (dir: string): ImportPart => ({ reader: "agents", dir, wholeKinds: { persona: "soul" }, itemKinds: { human: "user" } });

const dataHome = (p: ImportPlace): string => p.env.XDG_DATA_HOME || join(p.home, ".local", "share");
const qwenHome = (p: ImportPlace): string => p.env.QWEN_RUNTIME_DIR || p.env.QWEN_HOME || join(p.home, ".qwen");

const hermesHome = (p: ImportPlace): string => p.env.HERMES_HOME || (p.windows ? join(p.env.LOCALAPPDATA || join(p.home, "AppData", "Local"), "hermes") : join(p.home, ".hermes"));

const WHO = "Who the agent is";
const soul = (file: string, root?: string): ImportPart => ({ reader: "whole", file, ...(root ? { root } : {}), title: WHO, kind: "soul", scope: "user" });
const readText = (file: string): string | undefined => { try { return readFileSync(file, "utf8").replace(/^\uFEFF/, ""); } catch { return undefined; } };

const chosenStyle = (claude: string): string | undefined => {
  try { const said = (JSON.parse(readText(join(claude, "settings.json")) ?? "{}") as { outputStyle?: unknown }).outputStyle; return typeof said === "string" ? said : undefined; } catch { return undefined; }
};
const styleFiles = (dir: string): string[] => { try { return readdirSync(dir).filter((f) => f.endsWith(".md")).sort().map((f) => join(dir, f)); } catch { return []; } };
const styleName = (file: string): string => { const said = parseFrontmatter(readText(file) ?? "").meta.name; return typeof said === "string" && said.trim() ? said.trim() : basename(file, ".md"); };
const claudeStyle = (claude: string): ImportPart[] => {
  const chosen = chosenStyle(claude);
  const file = chosen && styleFiles(join(claude, "output-styles")).find((f) => styleName(f) === chosen);
  return file ? [soul(file, claude)] : [];
};

const TOML_TABLE = /^\s*\[/;
const INSTRUCTIONS_KEY = /^\s*model_instructions_file\s*=\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*(?:#.*)?$/;
const tomlString = (basic: string | undefined, literal: string | undefined): string | undefined => { try { return basic !== undefined ? (JSON.parse(`"${basic}"`) as string) : literal; } catch { return undefined; } };
const codexInstructions = (codex: string): ImportPart[] => {
  const lines = (readText(join(codex, "config.toml")) ?? "").split(/\r?\n/);
  const firstTable = lines.findIndex((l) => TOML_TABLE.test(l));
  const top = firstTable < 0 ? lines : lines.slice(0, firstTable);
  const said = top.map((l) => INSTRUCTIONS_KEY.exec(l)).find(Boolean);
  const file = said && tomlString(said[1], said[2]);
  return file ? [soul(resolve(codex, file), codex)] : [];
};

const hermesSkills = (home: string): SkillPlace => ({ dir: join(home, "skills"), builtIn: join(home, "skills", ".bundled_manifest") });
const lettaAgentSkills = (dir: string): SkillPlace[] => { try { return readdirSync(dir).sort().map((agent) => ({ dir: join(dir, agent, "memory", "skills") })); } catch { return []; } };
const lettaMemory = (p: ImportPlace): string => p.env.LETTA_LOCAL_BACKEND_DIR || join(folderOf(p, LETTA_HOME), "lc-local-backend");

export const IMPORT_SOURCES: readonly ImportSource[] = [
  {
    id: "claude", name: "Claude Code",
    parts: (p) => [...projectSlugs(p.cwd).map((slug) => ({ reader: "facts" as const, dir: join(folderOf(p, CLAUDE_HOME), "projects", slug, "memory") })), ...claudeStyle(folderOf(p, CLAUDE_HOME))],
    skills: (p) => [{ dir: join(folderOf(p, CLAUDE_HOME), "skills") }],
    sessions: (p) => [{ format: "tree-content", root: folderOf(p, CLAUDE_HOME) }],
  },
  {
    id: "codex", name: "Codex",
    parts: (p) => [{ reader: "blocks", file: join(folderOf(p, CODEX_HOME), "memories", "MEMORY.md"), kind: "note", scope: "user" }, ...codexInstructions(folderOf(p, CODEX_HOME))],
    skills: (p) => [{ dir: join(folderOf(p, CODEX_HOME), "skills") }, { dir: join(p.home, ".agents", "skills") }],
    sessions: (p) => [{ format: "rollout", root: folderOf(p, CODEX_HOME) }],
  },
  { id: "opencode", name: "OpenCode", parts: () => [], skills: () => [], sessions: (p) => [{ format: "part-store", root: join(dataHome(p), "opencode") }] },
  { id: "gemini", name: "Gemini CLI", parts: () => [], skills: () => [], sessions: (p) => [{ format: "chat-log", root: join(p.env.GEMINI_CLI_HOME || p.home, ".gemini") }] },
  { id: "qwen", name: "Qwen Code", parts: () => [], skills: () => [], sessions: (p) => [{ format: "tree-parts", root: qwenHome(p) }] },
  {
    id: "hermes", name: "Hermes",
    parts: (p) => [
      { reader: "entries", file: join(hermesHome(p), "memories", "MEMORY.md"), delimiter: "\n§\n", kind: "note", scope: "user" },
      { reader: "entries", file: join(hermesHome(p), "memories", "USER.md"), delimiter: "\n§\n", kind: "user", scope: "user" },
      soul(join(hermesHome(p), "SOUL.md")),
    ],
    skills: (p) => [hermesSkills(hermesHome(p))],
  },
  {
    id: "letta", name: "Letta Code",
    parts: (p) => [agentFolders(join(folderOf(p, LETTA_HOME), "agents")), agentFolders(join(lettaMemory(p), "memfs"))],
    skills: (p) => [{ dir: join(folderOf(p, LETTA_HOME), "skills") }, ...lettaAgentSkills(join(folderOf(p, LETTA_HOME), "agents")), ...lettaAgentSkills(join(lettaMemory(p), "memfs"))],
  },
];
