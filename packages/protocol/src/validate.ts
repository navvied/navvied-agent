import { TEAM_CONTEXT_CHARS, TEAM_CONTEXT_LINES, AGENT_ID, AGENT_MESSAGE_KINDS, AGENT_PICTURE_MOST, AGENT_SKILLS_MOST, SKILL_NAME, AGENT_MOST_HOPS, AGENT_REMOTE_ACTIONS, AGENT_STATES, EFFORTS, EXPORT_FORMATS, MEMORY_KINDS, MEMORY_SCOPES, MEMORY_STATUSES, PERM_MODES, SESSION_KINDS, TEAM_NAME, TEAM_TASK_STATUSES, awayAgentOf, type Command, type Effort, type ExportFormat, type MemoryFields, type MemoryScope, type FileInput, type HistoryItem, type ImageInput, type PermMode, type Result, type ScheduleWhen, type MemoryCloudWrite, type SealedMemoryRecord, type SessionKind } from "./types.ts";
import type { Envelope } from "./memory-seal.ts";
import { CARRIED_TEXT, TRANSFER_PART_ITEMS, TRANSFER_PARTS, carriedStepOf } from "./history-step.ts";
import { READABLE_CODE } from "./secure-channel.ts";
import { MEMORY_FIND_MOST, MEMORY_KEY_MOST, MEMORY_PAGE_MOST } from "./memory-list.ts";

export const LIMITS = {
  text: 1_000_000,
  images: 8,
  imageData: 20_000_000,
  attachments: 8,
  fileData: 20_000_000,
  fileName: 255,
  paths: 100,
  pathLength: 4096,
  id: 200,
  historyPage: 200,
} as const;

export const MAX_PROMPT_BYTES = LIMITS.text + LIMITS.attachments * LIMITS.fileData;

export const MAX_SEALED_FRAME = Math.ceil((MAX_PROMPT_BYTES * 4) / 3) + 15_000_000;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const fail = <T>(error: string): Result<T> => ({ ok: false, error });
const ok = <T>(value: T): Result<T> => ({ ok: true, value });

const AGENT_NAME_MOST = 40;
const AGENT_SOUL_MOST = 12_000;
const AGENT_FIELD_MOST = 500;
const AGENT_FROM_MOST = 80;
const MAX_PROMPT_TEXT = 20_000;
const AGENT_REPLY = /^(answer|silent|forward:.{1,40})$/;
const isAgentId = (v: unknown): v is string => typeof v === "string" && AGENT_ID.test(v);
const MOST_IDS = 100;
const TEAM_REMOTE_ACTIONS: ReadonlySet<string> = new Set(["join", "tasks", "take", "update", "state"]);
const THREAD_REMOTE_ACTIONS: ReadonlySet<string> = new Set(["waits", "withdraw", "watch"]);
const isFileSent = (name: unknown, data: unknown): boolean => typeof name === "string" && name.trim() !== "" && name.length <= LIMITS.fileName && typeof data === "string" && data.length <= LIMITS.fileData;
const isIds = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.length <= MOST_IDS && v.every(isAgentId));
const isCaps = (v: unknown): v is string[] | undefined => v === undefined || (Array.isArray(v) && v.length <= AGENT_MOST_HOPS && v.every(isAgentId));
const isColleagueName = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= AGENT_NAME_MOST;
const isTeamName = (v: unknown): v is string => typeof v === "string" && TEAM_NAME.test(v);
const isSkillNames = (v: unknown): v is string[] => Array.isArray(v) && v.length <= AGENT_SKILLS_MOST && v.every((n) => typeof n === "string" && SKILL_NAME.test(n));
const PICTURE_BASE64_MOST = Math.ceil(AGENT_PICTURE_MOST / 3) * 4;
const isPictureData = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= PICTURE_BASE64_MOST && /^[A-Za-z0-9+/]+={0,2}$/.test(v);
const isContextLine = (l: unknown): boolean => { const x = l as { from?: unknown; text?: unknown } | null; return typeof x?.from === "string" && x.from.length <= AGENT_FROM_MOST && typeof x.text === "string" && x.text.length <= TEAM_CONTEXT_CHARS; };
const isContext = (v: unknown): boolean => Array.isArray(v) && v.length <= TEAM_CONTEXT_LINES && v.every(isContextLine);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= MAX_PROMPT_TEXT;

function agentSave(raw: Record<string, unknown>): Result<Command> {
  if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > AGENT_NAME_MOST) return fail(`agent.save.name must be a name of at most ${AGENT_NAME_MOST} characters`);
  if (raw.soul !== undefined && (typeof raw.soul !== "string" || raw.soul.length > AGENT_SOUL_MOST)) return fail(`agent.save.soul must say who the agent is, in at most ${AGENT_SOUL_MOST} characters`);
  if (raw.id !== undefined && !isAgentId(raw.id)) return fail("agent.save.id must be the id of an agent");
  for (const f of ["role", "model", "folder"] as const) if (raw[f] !== undefined && (typeof raw[f] !== "string" || (raw[f] as string).length > AGENT_FIELD_MOST)) return fail(`agent.save.${f} must be text`);
  if (raw.team !== undefined && !isTeamName(raw.team)) return fail("agent.save.team must be a team name of letters, digits, spaces, _ or -");
  if (raw.skills !== undefined && !isSkillNames(raw.skills)) return fail(`agent.save.skills must be at most ${AGENT_SKILLS_MOST} skill names of lowercase letters, digits and hyphens`);
  for (const f of ["leader", "plan"] as const) if (raw[f] !== undefined && typeof raw[f] !== "boolean") return fail(`agent.save.${f} must be true or false`);
  if (raw.effort !== undefined && !EFFORTS.includes(raw.effort as Effort)) return fail(`agent.save.effort must be one of ${EFFORTS.join(", ")}`);
  if (raw.reply !== undefined && (typeof raw.reply !== "string" || !AGENT_REPLY.test(raw.reply))) return fail("agent.save.reply must be answer, silent or forward:<name>");
  const pick = <K extends string>(k: K) => (raw[k] !== undefined ? { [k]: raw[k] } : {});
  return ok({ cmd: "agent.save", ...pick("id"), name: raw.name, ...pick("soul"), ...pick("role"), ...pick("skills"), ...pick("team"), ...pick("leader"), ...pick("model"), ...pick("effort"), ...pick("folder"), ...pick("reply"), ...pick("plan") } as Command);
}

const isTaskNumber = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;
const TASK_SUBJECT_MOST = 200;

function teamTask(raw: Record<string, unknown>): Result<Command> {
  const cmd = raw.cmd as "team.task.add" | "team.task.update";
  if (!isTeamName(raw.team)) return fail(`${cmd} needs the name of a team`);
  const subjectOk = isText(raw.subject) && raw.subject.length <= TASK_SUBJECT_MOST;
  if (cmd === "team.task.add" ? !subjectOk : raw.subject !== undefined && !subjectOk) return fail(`${cmd}.subject must be a short line of what to do`);
  if (raw.body !== undefined && !isText(raw.body)) return fail(`${cmd}.body must be text`);
  if (raw.owner !== undefined && !(raw.owner === "" && cmd === "team.task.update") && !isAgentId(raw.owner) && !(typeof raw.owner === "string" && awayAgentOf(raw.owner))) return fail(`${cmd}.owner must be the id of an agent`);
  const pick = <K extends string>(k: K) => (raw[k] !== undefined ? { [k]: raw[k] } : {});
  if (cmd === "team.task.add") {
    if (raw.blockedBy !== undefined && (!Array.isArray(raw.blockedBy) || !raw.blockedBy.every(isTaskNumber))) return fail("team.task.add.blockedBy must be task numbers");
    return ok({ cmd, team: raw.team, subject: raw.subject, ...pick("body"), ...pick("owner"), ...pick("blockedBy") } as Command);
  }
  if (!isTaskNumber(raw.number)) return fail("team.task.update.number must be a task number");
  if (raw.status !== undefined && !(TEAM_TASK_STATUSES as readonly unknown[]).includes(raw.status)) return fail(`team.task.update.status must be ${TEAM_TASK_STATUSES.join(", ")}`);
  if (["subject", "body", "status", "owner"].every((k) => raw[k] === undefined)) return fail("team.task.update needs something to change");
  return ok({ cmd, team: raw.team, number: raw.number, ...pick("subject"), ...pick("body"), ...pick("status"), ...pick("owner") } as Command);
}

export const CLOUD_RECORDS_PAGE = 100;
export const SEALED_RECORD_MOST = 65_536;
const TRUSTED_MOST = 64;
const REASON_MOST = 300;
const KEY_TEXT = /^[A-Za-z0-9_-]{1,2048}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SEALED_TEXT = /^[A-Za-z0-9_-]*$/;
const isKeyText = (v: unknown): v is string => typeof v === "string" && KEY_TEXT.test(v);
const isCount = (v: unknown, least: number): v is number => Number.isSafeInteger(v) && (v as number) >= least;
export const MOST_RING_CHARS = 32_768;
export const isEnvelope = (v: unknown): v is Envelope => isObj(v) && ["from", "to", "eph", "sig"].every((k) => isKeyText(v[k])) && isCount(v.epoch, 1) && typeof v.sealed === "string" && v.sealed.length > 0 && v.sealed.length <= MOST_RING_CHARS && SEALED_TEXT.test(v.sealed);
export const isCloudWrite = (v: unknown): v is MemoryCloudWrite =>
  isObj(v) && typeof v.id === "string" && RECORD_ID.test(v.id) && isCount(v.base, 0) && isCount(v.epoch, 1) && typeof v.deleted === "boolean" && typeof v.sealed === "string" && v.sealed.length <= SEALED_RECORD_MOST && SEALED_TEXT.test(v.sealed);
const isSealedRecord = (v: unknown): v is SealedMemoryRecord =>
  isObj(v) && typeof v.id === "string" && RECORD_ID.test(v.id) && isCount(v.version, 1) && isCount(v.seq, 0) && isCount(v.epoch, 1) && typeof v.deleted === "boolean" && typeof v.sealed === "string" && v.sealed.length <= SEALED_RECORD_MOST && SEALED_TEXT.test(v.sealed);

function cloudUnlock(raw: Obj): Result<Command> {
  if (typeof raw.account !== "string" || !RECORD_ID.test(raw.account)) return fail("memory.cloud.unlock needs the account");
  if (!isEnvelope(raw.envelope)) return fail("memory.cloud.unlock needs the sealed key");
  if (!Array.isArray(raw.trusted) || !raw.trusted.length || raw.trusted.length > TRUSTED_MOST || !raw.trusted.every(isKeyText)) return fail("memory.cloud.unlock needs the account's computers");
  const { from, to, eph, epoch, sealed, sig } = raw.envelope;
  return ok({ cmd: "memory.cloud.unlock", account: raw.account, envelope: { from, to, eph, epoch, sealed, sig }, trusted: [...raw.trusted] });
}

function cloudRecords(raw: Obj): Result<Command> {
  if (!Array.isArray(raw.records) || raw.records.length > CLOUD_RECORDS_PAGE || !raw.records.every(isSealedRecord)) return fail(`memory.cloud.records needs at most ${CLOUD_RECORDS_PAGE} sealed records`);
  return ok({ cmd: "memory.cloud.records", records: raw.records.map(({ id, version, seq, epoch, sealed, deleted }) => ({ id, version, seq, epoch, sealed, deleted })) });
}

const SCOPE_WORDS = MEMORY_SCOPES.join(", ");
const isMemoryScope = (v: unknown): v is MemoryScope => MEMORY_SCOPES.includes(v as MemoryScope);
const MEMORY_TITLE_MOST = 200;
const MEMORY_TAG_MOST = 40;
const MEMORY_TAGS_MOST = 12;
const MEMORY_EVIDENCE_MOST = 500;
const MEMORY_PATHS_MOST = 12;
const NOTES_FILE_MOST = 4096;
const isNotesFile = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= NOTES_FILE_MOST;
const MEMORY_PATH_MOST = 200;
const isInsidePattern = (v: unknown): boolean => typeof v === "string" && v.trim().length > 0 && v.length <= MEMORY_PATH_MOST && !/^([/\\]|[A-Za-z]:)/.test(v) && !v.split(/[/\\]/).includes("..");

const textUpTo = (v: unknown, most: number): boolean => v === undefined || (typeof v === "string" && v.length <= most);

function memoryRecord(given: unknown): Result<{ record?: MemoryFields }> {
  if (given === undefined) return ok({});
  if (!isObj(given)) return fail("a record's fields are an object");
  const fields = memoryFields(given);
  return fields.ok ? ok({ record: fields.value }) : fields;
}

function memoryFields(raw: Record<string, unknown>): Result<MemoryFields> {
  if (!textUpTo(raw.title, MEMORY_TITLE_MOST)) return fail(`a record's title is text of at most ${MEMORY_TITLE_MOST} characters`);
  if (raw.kind !== undefined && !MEMORY_KINDS.includes(raw.kind as never)) return fail(`a record's kind is one of ${MEMORY_KINDS.join(", ")}`);
  if (raw.status !== undefined && !MEMORY_STATUSES.includes(raw.status as never)) return fail(`a record's status is one of ${MEMORY_STATUSES.join(", ")}; forget retires it`);
  if (raw.tags !== undefined && !(Array.isArray(raw.tags) && raw.tags.length <= MEMORY_TAGS_MOST && raw.tags.every((t) => typeof t === "string" && t.length <= MEMORY_TAG_MOST))) return fail(`a record's tags are at most ${MEMORY_TAGS_MOST} words of at most ${MEMORY_TAG_MOST} characters`);
  if (!textUpTo(raw.evidence, MEMORY_EVIDENCE_MOST)) return fail(`a record's evidence is text of at most ${MEMORY_EVIDENCE_MOST} characters`);
  if (raw.paths !== undefined && !(Array.isArray(raw.paths) && raw.paths.length <= MEMORY_PATHS_MOST && raw.paths.every(isInsidePattern))) return fail(`a record's paths are at most ${MEMORY_PATHS_MOST} patterns inside the project, such as src/**/*.ts`);
  return ok({
    ...(raw.title !== undefined ? { title: raw.title as string } : {}),
    ...(raw.kind !== undefined ? { kind: raw.kind as MemoryFields["kind"] } : {}),
    ...(raw.tags !== undefined ? { tags: raw.tags as string[] } : {}),
    ...(raw.evidence !== undefined ? { evidence: raw.evidence as string } : {}),
    ...(raw.status !== undefined ? { status: raw.status as MemoryFields["status"] } : {}),
    ...(raw.paths !== undefined ? { paths: raw.paths as string[] } : {}),
  });
}
const isKey = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096 && !/\s/.test(v);
function endpointAddress(raw: Obj): { value: { baseUrl: string; api: "auto" | "chat" | "responses" | "messages" | "ollama" } } | { error: string } {
  if (typeof raw.baseUrl !== "string" || raw.baseUrl.length > 2000 || !/^https?:\/\/[^\s]+$/.test(raw.baseUrl)) return { error: "baseUrl must be a web address that starts with http:// or https://" };
  if (raw.api === undefined) return { value: { baseUrl: raw.baseUrl, api: "auto" } };
  if (raw.api !== "auto" && raw.api !== "chat" && raw.api !== "responses" && raw.api !== "messages" && raw.api !== "ollama") return { error: "api must be auto, chat, responses, messages or ollama" };
  return { value: { baseUrl: raw.baseUrl, api: raw.api } };
}
export function isBaseAddress(v: string): boolean {
  if (v.length > 2048) return false;
  try {
    const u = new URL(v);
    if (u.username || u.password || u.hash) return false;
    const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
    return u.protocol === "https:" || (u.protocol === "http:" && loopback);
  } catch { return false; }
}

const isName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(v);
const isAgentName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(v);
const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= LIMITS.id;

function images(v: unknown): Result<ImageInput[]> {
  if (!Array.isArray(v)) return fail("images must be an array");
  if (v.length > LIMITS.images) return fail(`at most ${LIMITS.images} images per prompt`);
  const out: ImageInput[] = [];
  for (const [i, im] of v.entries()) {
    if (!isObj(im) || typeof im.mime !== "string" || typeof im.data !== "string") return fail(`images[${i}] needs mime and data`);
    if (!/^image\/[a-z0-9.+-]+$/i.test(im.mime)) return fail(`images[${i}].mime must be an image type`);
    if (im.data.length > LIMITS.imageData) return fail(`images[${i}] is too large`);
    out.push({ mime: im.mime, data: im.data });
  }
  return ok(out);
}

function files(v: unknown): Result<FileInput[]> {
  if (!Array.isArray(v)) return fail("files must be an array");
  if (v.length > LIMITS.attachments) return fail(`at most ${LIMITS.attachments} images and files per prompt`);
  const out: FileInput[] = [];
  for (const [i, f] of v.entries()) {
    if (!isObj(f) || typeof f.name !== "string" || typeof f.mime !== "string" || typeof f.data !== "string") return fail(`files[${i}] needs name, mime and data`);
    if (!f.name.trim() || f.name.length > LIMITS.fileName) return fail(`files[${i}].name must be a short name`);
    if (f.mime.length > 200) return fail(`files[${i}].mime is too long`);
    if (f.data.length > LIMITS.fileData) return fail(`files[${i}] is too large (15 MB at most)`);
    out.push({ name: f.name, mime: f.mime, data: f.data });
  }
  return ok(out);
}

export const MOST_STOP_WAIT_S = 7 * 24 * 3600;

const MOST_VARIABLES = 5_000;
const SAFE_PLACE = /^[A-Za-z0-9_-]{1,80}$/;
const isEnvironment = (value: unknown): value is Record<string, string> => isObj(value) && Object.keys(value).length <= MOST_VARIABLES && Object.values(value).every((v) => typeof v === "string");

export function validateCommand(raw: unknown): Result<Command> {
  const one = validateOne(raw);
  if (!one.ok || !isObj(raw) || raw.kind === undefined) return one;
  if (!SESSION_KINDS.includes(raw.kind as SessionKind)) return fail(`kind must be one of ${SESSION_KINDS.join(", ")}`);
  return ok({ ...one.value, kind: raw.kind as SessionKind });
}

function validateOne(raw: unknown): Result<Command> {
  if (!isObj(raw)) return fail("a command must be a JSON object");
  switch (raw.cmd) {
    case "prompt": {
      if (typeof raw.text !== "string") return fail("prompt.text must be a string");
      if (raw.text.length > LIMITS.text) return fail("prompt.text is too long");
      const cmd: Command = { cmd: "prompt", text: raw.text };
      if (raw.qid !== undefined) { if (!isId(raw.qid)) return fail("prompt.qid must be a short string"); cmd.qid = raw.qid; }
      if (raw.images !== undefined) { const r = images(raw.images); if (!r.ok) return r; if (r.value.length) cmd.images = r.value; }
      if (raw.files !== undefined) { const r = files(raw.files); if (!r.ok) return r; if (r.value.length) cmd.files = r.value; }
      if ((cmd.images?.length ?? 0) + (cmd.files?.length ?? 0) > LIMITS.attachments) return fail(`at most ${LIMITS.attachments} images and files per prompt`);
      if (raw.effort !== undefined) { if (!EFFORTS.includes(raw.effort as Effort)) return fail(`prompt.effort must be one of ${EFFORTS.join(", ")}`); cmd.effort = raw.effort as Effort; }
      if (typeof raw.conversation === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(raw.conversation)) cmd.conversation = raw.conversation;
      if (raw.fresh === true) cmd.fresh = true;
      if (raw.writer !== undefined) { if (raw.writer !== "model") return fail('prompt.writer can only be "model"'); cmd.writer = "model"; }
      if (raw.mode !== undefined) { if (!PERM_MODES.includes(raw.mode as PermMode)) return fail(`prompt.mode must be one of ${PERM_MODES.join(", ")}`); cmd.mode = raw.mode as PermMode; }
      if (raw.questions === true) cmd.questions = true;
      if (raw.paths !== undefined) {
        if (!Array.isArray(raw.paths) || raw.paths.some((p) => typeof p !== "string" || p.length > LIMITS.pathLength)) return fail("prompt.paths must be an array of paths");
        cmd.paths = (raw.paths as string[]).slice(0, LIMITS.paths);
      }
      if (!cmd.text.trim() && !cmd.images?.length && !cmd.files?.length) return fail("a prompt needs text, an image or a file");
      return ok(cmd);
    }
    case "cancel": return ok({ cmd: "cancel" });
    case "queue.order": return Array.isArray(raw.qids) && raw.qids.length > 0 && raw.qids.every(isId) ? ok({ cmd: "queue.order", qids: raw.qids }) : fail("queue.order.qids must be a list of short strings");
    case "unsend": return isId(raw.qid) ? ok({ cmd: "unsend", qid: raw.qid }) : fail("unsend.qid must be a short string");
    case "window":
      if (typeof raw.questions !== "boolean") return fail("window.questions must be true or false");
      return ok({ cmd: "window", questions: raw.questions });
    case "job.stop":
      if (!isId(raw.id)) return fail("job.stop needs an id");
      return ok({ cmd: "job.stop", id: raw.id });
    case "compact": return ok({ cmd: "compact" });
    case "init": return ok({ cmd: "init" });
    case "model":
      if (!isId(raw.id)) return fail("model needs an id");
      return ok({ cmd: "model", id: raw.id });
    case "mode":
      if (!PERM_MODES.includes(raw.mode as PermMode)) return fail(`mode.mode must be one of ${PERM_MODES.join(", ")}`);
      return ok({ cmd: "mode", mode: raw.mode as PermMode });
    case "effort":
      if (raw.level !== "auto" && !EFFORTS.includes(raw.level as Effort)) return fail(`effort.level must be auto or one of ${EFFORTS.join(", ")}`);
      return ok({ cmd: "effort", level: raw.level as Effort | "auto" });
    case "approve":
      if (!isId(raw.id) || !isId(raw.optionId)) return fail("approve needs id and optionId");
      if (raw.input !== undefined && (typeof raw.input !== "string" || raw.input.length > 20_000)) return fail("approve.input must be text of at most 20000 characters");
      return ok({ cmd: "approve", id: raw.id, optionId: raw.optionId, ...(typeof raw.input === "string" ? { input: raw.input } : {}), ...(raw.unasked === true ? { unasked: true } : {}), ...(typeof raw.pattern === "string" ? { pattern: raw.pattern } : {}) });
    case "answer": {
      if (!isId(raw.id)) return fail("answer needs an id");
      if (!Array.isArray(raw.answers) || raw.answers.length > 4) return fail("answer.answers must be a list of at most 4 lists of text");
      const answers: string[][] = [];
      for (const a of raw.answers) {
        if (!Array.isArray(a) || a.length > 8 || a.some((x) => typeof x !== "string" || x.length > 20_000)) return fail("each answer must be a list of at most 8 texts of at most 20000 characters");
        answers.push(a as string[]);
      }
      return ok({ cmd: "answer", id: raw.id, answers });
    }
    case "load":
      if (!isId(raw.id)) return fail("load needs an id");
      return ok({ cmd: "load", id: raw.id });
    case "history":
      if (!isId(raw.id)) return fail("history needs an id");
      if (!Number.isInteger(raw.before) || (raw.before as number) < 0) return fail("history.before must be the index of an item");
      if (raw.limit !== undefined && (!Number.isInteger(raw.limit) || (raw.limit as number) < 1 || (raw.limit as number) > LIMITS.historyPage)) return fail(`history.limit must be from 1 to ${LIMITS.historyPage}`);
      return ok({ cmd: "history", id: raw.id, before: raw.before as number, ...(raw.limit !== undefined ? { limit: raw.limit as number } : {}) });
    case "sessions": return ok({ cmd: "sessions", ...(raw.archived === true ? { archived: true } : {}), ...(typeof raw.before === "number" && Number.isFinite(raw.before) ? { before: raw.before } : {}) });
    case "receive": {
      if (!isId(raw.id)) return fail("receive needs an id");
      if (typeof raw.title !== "string" || raw.title.length > 200) return fail("receive.title must be text");
      if (typeof raw.updated !== "number" || !Number.isFinite(raw.updated)) return fail("receive.updated must be a number");
      if (!Number.isInteger(raw.part) || !Number.isInteger(raw.parts) || (raw.parts as number) < 1 || (raw.parts as number) > TRANSFER_PARTS || (raw.part as number) < 0 || (raw.part as number) >= (raw.parts as number)) return fail(`receive.part must be below receive.parts (at most ${TRANSFER_PARTS})`);
      if (!Array.isArray(raw.items) || raw.items.length > TRANSFER_PART_ITEMS) return fail(`receive.items must be a list of at most ${TRANSFER_PART_ITEMS} items`);
      const items: HistoryItem[] = [];
      for (const i of raw.items) {
        if (!isObj(i) || (i.k !== "user" && i.k !== "assistant" && i.k !== "tool") || typeof i.text !== "string" || i.text.length > CARRIED_TEXT) return fail(`a received item must be { k, text } with text of at most ${CARRIED_TEXT} characters`);
        const step = i.k === "tool" && i.step !== undefined ? carriedStepOf(i.step) : undefined;
        items.push({ k: i.k, text: i.text, ...(step ? { step } : {}) });
      }
      return ok({ cmd: "receive", id: raw.id, title: raw.title, ...(typeof raw.project === "string" && raw.project ? { project: raw.project.slice(0, 80) } : {}), updated: raw.updated, part: raw.part as number, parts: raw.parts as number, items });
    }
    case "schedules": return ok({ cmd: "schedules" });
    case "plugins": return ok({ cmd: "plugins" });
    case "providers": return ok({ cmd: "providers" });
    case "machine": return ok({ cmd: "machine" });
    case "local.models": return ok({ cmd: "local.models" });
    case "local.stop": return ok({ cmd: "local.stop" });
    case "accounts": return ok({ cmd: "accounts" });
    case "account.login": case "account.login.cancel": case "account.logout": return ok({ cmd: raw.cmd });
    case "account.signin":
      if (!isName(raw.id)) return fail("account.signin.id must be the id of a program");
      if (raw.device !== undefined && typeof raw.device !== "boolean") return fail("account.signin.device must be true or false");
      return ok({ cmd: "account.signin", id: raw.id, ...(raw.device === true ? { device: true } : {}) });
    case "account.signin.code":
      if (!isName(raw.id)) return fail("account.signin.code.id must be the id of a program");
      if (typeof raw.code !== "string" || !raw.code.trim() || raw.code.length > 512 || /[\r\n\0]/.test(raw.code)) return fail("account.signin.code.code must be one line of at most 512 characters");
      return ok({ cmd: "account.signin.code", id: raw.id, code: raw.code.trim() });
    case "account.signin.cancel": case "account.signout":
      if (!isName(raw.id)) return fail(`${raw.cmd}.id must be the id of a program`);
      return ok({ cmd: raw.cmd, id: raw.id });
    case "mcp.signin": case "mcp.signin.cancel":
      if (!isId(raw.server)) return fail(`${raw.cmd}.server must be the name of a connected program`);
      return ok({ cmd: raw.cmd, server: raw.server });
    case "mcp.prompts": return ok({ cmd: "mcp.prompts" });
    case "mcp.prompt": {
      if (!isId(raw.server) || !isId(raw.name)) return fail("mcp.prompt needs the server and the name of a prompt");
      let args: Record<string, string> | undefined;
      if (raw.args !== undefined) {
        if (!raw.args || typeof raw.args !== "object" || Array.isArray(raw.args) || Object.keys(raw.args).length > 20) return fail("mcp.prompt.args must be an object of at most 20 texts");
        const given = Object.entries(raw.args as Record<string, unknown>);
        if (given.some(([k, v]) => k.length > 100 || typeof v !== "string" || v.length > 20_000)) return fail("mcp.prompt.args must be texts");
        args = Object.fromEntries(given as [string, string][]);
      }
      return ok({ cmd: "mcp.prompt", server: raw.server, name: raw.name, ...(args ? { args } : {}) });
    }
    case "account.install":
      if (!isName(raw.id)) return fail("account.install.id must be the id of a program");
      return ok({ cmd: "account.install", id: raw.id });
    case "local.ollama": return ok({ cmd: "local.ollama" });
    case "local.ollama.pull": case "local.ollama.cancel":
      if (typeof raw.model !== "string" || !/^[A-Za-z0-9][\w.\-/:]{0,119}$/.test(raw.model) || raw.model.includes("..")) return fail(`${raw.cmd}.model must be the name Ollama knows the model by, such as name:size`);
      return ok({ cmd: raw.cmd, model: raw.model });
    case "local.run": {
      if (typeof raw.repo !== "string" || !/^[\w.-]{1,96}\/[\w.-]{1,96}$/.test(raw.repo)) return fail("local.run.repo must be the name of a repository, such as owner/name");
      if (typeof raw.file !== "string" || !raw.file || raw.file.length > 300 || !/\.gguf$/i.test(raw.file) || raw.file.split("/").some((b: string) => !b || b === "." || b === "..") || /[\\\0]/.test(raw.file)) return fail("local.run.file must be the path of a .gguf file in the repository");
      if (raw.window !== undefined && !(typeof raw.window === "number" && Number.isInteger(raw.window) && raw.window >= 1024 && raw.window <= 1_048_576)) return fail("local.run.window must be a whole number from 1024 to 1048576");
      return ok({ cmd: "local.run", repo: raw.repo, file: raw.file, ...(raw.window !== undefined ? { window: raw.window as number } : {}) });
    }
    case "local.pull": case "local.pause": case "local.cancel": case "local.remove": {
      if (typeof raw.repo !== "string" || !/^[\w.-]{1,96}\/[\w.-]{1,96}$/.test(raw.repo)) return fail(`${raw.cmd}.repo must be the name of a repository, such as owner/name`);
      if (typeof raw.file !== "string" || !raw.file || raw.file.length > 300 || !/\.gguf$/i.test(raw.file) || raw.file.split("/").some((b: string) => !b || b === "." || b === "..") || /[\\\0]/.test(raw.file)) return fail(`${raw.cmd}.file must be the path of a .gguf file in the repository`);
      return ok({ cmd: raw.cmd, repo: raw.repo, file: raw.file });
    }
    case "local.runtime": case "local.runtime.install": case "local.runtime.cancel": case "local.runtime.remove": return ok({ cmd: raw.cmd });
    case "local.recommended":
      if (raw.window !== undefined && !(typeof raw.window === "number" && Number.isInteger(raw.window) && raw.window >= 1024 && raw.window <= 1_048_576)) return fail("local.recommended.window must be a whole number from 1024 to 1048576");
      return ok({ cmd: "local.recommended", ...(raw.window !== undefined ? { window: raw.window as number } : {}) });
    case "local.search":
      if (typeof raw.query !== "string" || !raw.query.trim() || raw.query.length > 200) return fail("local.search.query must be words of at most 200 characters");
      if (raw.window !== undefined && !(typeof raw.window === "number" && Number.isInteger(raw.window) && raw.window >= 1024 && raw.window <= 1_048_576)) return fail("local.search.window must be a whole number from 1024 to 1048576");
      return ok({ cmd: "local.search", query: raw.query.trim(), ...(raw.window !== undefined ? { window: raw.window as number } : {}) });
    case "endpoints": return ok({ cmd: "endpoints" });
    case "endpoint.remove":
      if (!isName(raw.id)) return fail("endpoint.remove needs the id of an endpoint");
      return ok({ cmd: "endpoint.remove", id: raw.id });
    case "endpoint.models": {
      if (raw.id !== undefined) { if (!isName(raw.id)) return fail("endpoint.models.id must be the id of an endpoint"); return ok({ cmd: "endpoint.models", id: raw.id }); }
      const where = endpointAddress(raw);
      if ("error" in where) return fail(`endpoint.models ${where.error}`);
      if (raw.key !== undefined && !isKey(raw.key)) return fail("endpoint.models.key must be a key of at most 4096 characters, without spaces");
      return ok({ cmd: "endpoint.models", ...where.value, ...(raw.key !== undefined ? { key: raw.key as string } : {}) });
    }
    case "endpoint.save": {
      if (raw.id !== undefined && !isName(raw.id)) return fail("endpoint.save.id must be the id of an endpoint");
      if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.length > 80) return fail("endpoint.save.name must be a name of at most 80 characters");
      const where = endpointAddress(raw);
      if ("error" in where) return fail(`endpoint.save ${where.error}`);
      if (raw.key !== undefined && raw.key !== "" && !isKey(raw.key)) return fail("endpoint.save.key must be a key of at most 4096 characters, without spaces, or empty to remove it");
      if (!Array.isArray(raw.models) || raw.models.length > 500) return fail("endpoint.save.models must be a list of at most 500 models");
      const models: { id: string; window?: number; vision?: boolean; pdf?: boolean }[] = [];
      for (const m of raw.models) {
        if (!isObj(m) || typeof m.id !== "string" || !m.id || m.id.length > 200 || /[\s\u0000-\u001f]/.test(m.id)) return fail("endpoint.save.models: a model needs an id of at most 200 characters, without spaces");
        if (m.window !== undefined && !(typeof m.window === "number" && Number.isInteger(m.window) && m.window > 0 && m.window <= 100_000_000)) return fail("endpoint.save.models: window must be a whole number above zero");
        if ((m.vision !== undefined && typeof m.vision !== "boolean") || (m.pdf !== undefined && typeof m.pdf !== "boolean")) return fail("endpoint.save.models: vision and pdf must be true or false");
        if (models.some((o) => o.id === m.id)) return fail(`endpoint.save.models: ${m.id} is there twice`);
        models.push({ id: m.id, ...(m.window !== undefined ? { window: m.window } : {}), ...(m.vision !== undefined ? { vision: m.vision } : {}), ...(m.pdf !== undefined ? { pdf: m.pdf } : {}) });
      }
      return ok({ cmd: "endpoint.save", ...(raw.id !== undefined ? { id: raw.id as string } : {}), name: raw.name.trim(), ...where.value, ...(raw.key !== undefined ? { key: raw.key as string } : {}), models });
    }
    case "provider.models":
      if (!isName(raw.id)) return fail("provider.models needs the id of a provider");
      return ok({ cmd: "provider.models", id: raw.id });
    case "provider.use":
      if (!isName(raw.id)) return fail("provider.use needs the id of a provider");
      if (typeof raw.model !== "string" || !raw.model || raw.model.length > 200 || /[\s\u0000-\u001f]/.test(raw.model)) return fail("provider.use.model must be the name of a model, without spaces");
      return ok({ cmd: "provider.use", id: raw.id, model: raw.model });
    case "provider.remove":
      if (!isName(raw.id)) return fail("provider.remove needs the id of a provider");
      return ok({ cmd: "provider.remove", id: raw.id });
    case "provider.save": {
      if (!isName(raw.id)) return fail("provider.save needs the id of a provider");
      if (raw.key !== undefined && (typeof raw.key !== "string" || !raw.key || raw.key.length > 4096 || /\s/.test(raw.key))) return fail("provider.save.key must be a key of at most 4096 characters, without spaces");
      if (raw.region !== undefined && !isName(raw.region)) return fail("provider.save.region must be the id of a region");
      if (raw.base !== undefined && !(typeof raw.base === "string" && (raw.base === "" || isBaseAddress(raw.base)))) return fail("provider.save.base must be an https address, or an http address of this computer, without a name or password in it (empty takes it away)");
      let fields: Record<string, string> | undefined;
      if (raw.fields !== undefined) {
        if (!isObj(raw.fields) || Object.keys(raw.fields).length > 12) return fail("provider.save.fields must be an object of at most 12 fields");
        fields = {};
        for (const [k, v] of Object.entries(raw.fields)) {
          if (!isName(k) || typeof v !== "string" || v.length > 2048) return fail("provider.save.fields: a field is named by an id and holds text of at most 2048 characters");
          fields[k] = v;
        }
      }
      return ok({ cmd: "provider.save", id: raw.id, ...(raw.key !== undefined ? { key: raw.key } : {}), ...(raw.region !== undefined ? { region: raw.region } : {}), ...(raw.base !== undefined ? { base: raw.base } : {}), ...(fields ? { fields } : {}) });
    }
    case "tools": return ok({ cmd: "tools" });
    case "drafts": return ok({ cmd: "drafts" });
    case "draft":
      if (typeof raw.key !== "string" || !/^(new|[A-Za-z0-9_-]{1,80})$/.test(raw.key)) return fail("draft needs the id of a conversation, or new");
      if (typeof raw.text !== "string" || raw.text.length > 20_000) return fail("draft.text must be text of at most 20000 characters");
      return ok({ cmd: "draft", key: raw.key, text: raw.text });
    case "tool.setup":
      if (typeof raw.id !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(raw.id)) return fail("tool.setup needs the id of a tool");
      if (raw.mode !== undefined && !PERM_MODES.includes(raw.mode as PermMode)) return fail(`tool.setup.mode must be one of ${PERM_MODES.join(", ")}`);
      return ok({ cmd: "tool.setup", id: raw.id, ...(raw.mode !== undefined ? { mode: raw.mode as PermMode } : {}) });
    case "tool.setup.approve":
    case "tool.setup.cancel":
      if (typeof raw.id !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(raw.id)) return fail(`${raw.cmd} needs the id of a tool`);
      return ok({ cmd: raw.cmd, id: raw.id });
    case "engine.stop":
      if (raw.whenIdle !== undefined && raw.whenIdle !== true) return fail("engine.stop.whenIdle must be true when it is given");
      if (raw.waitSeconds !== undefined && !(Number.isInteger(raw.waitSeconds) && (raw.waitSeconds as number) >= 0 && (raw.waitSeconds as number) <= MOST_STOP_WAIT_S)) return fail(`engine.stop.waitSeconds must be a whole number from 0 to ${MOST_STOP_WAIT_S}`);
      return ok({ cmd: "engine.stop", ...(raw.whenIdle ? { whenIdle: true as const } : {}), ...(raw.waitSeconds !== undefined ? { waitSeconds: raw.waitSeconds as number } : {}) });
    case "devices": return ok({ cmd: "devices" });
    case "devices.remove":
      if (typeof raw.id !== "string" || !/^[A-Za-z0-9_:-]{1,200}$/.test(raw.id)) return fail("devices.remove needs the id of a device");
      return ok({ cmd: "devices.remove", id: raw.id });
    case "device.answer":
      if (typeof raw.id !== "string" || !/^[A-Za-z0-9_:-]{1,200}$/.test(raw.id)) return fail("devices.remove needs the id of a device");
      if (raw.choice !== "once" && raw.choice !== "always" && raw.choice !== "no") return fail("device.answer.choice must be once, always or no");
      return ok({ cmd: "device.answer", id: raw.id, choice: raw.choice });
    case "view": {
      for (const name of ["folder", "config", "model", "session"] as const) if (raw[name] !== undefined && (typeof raw[name] !== "string" || !raw[name])) return fail(`view.${name} must be a string`);
      if (raw.env !== undefined && !isEnvironment(raw.env)) return fail("view.env must be the names and values of an environment");
      return ok({ cmd: "view", ...(raw.folder !== undefined ? { folder: raw.folder } : {}), ...(raw.config !== undefined ? { config: raw.config } : {}), ...(raw.model !== undefined ? { model: raw.model } : {}), ...(raw.session !== undefined ? { session: raw.session } : {}), ...(raw.mine === true ? { mine: true } : {}), ...(raw.trust === true ? { trust: true } : {}), ...(raw.env !== undefined ? { env: raw.env } : {}) } as Command);
    }
    case "web.link":
      if (raw.site !== undefined && (typeof raw.site !== "string" || raw.site.length > 300)) return fail("web.link.site must be a web address");
      return ok({ cmd: "web.link", ...(typeof raw.site === "string" ? { site: raw.site } : {}) });
    case "account.refresh": return ok({ cmd: "account.refresh" });
    case "copy.merge": case "copy.drop":
      return ok({ cmd: raw.cmd });
    case "places": return ok({ cmd: "places" });
    case "place":
      if (raw.id !== undefined && (typeof raw.id !== "string" || !SAFE_PLACE.test(raw.id))) return fail("place.id must be the id of a server");
      if (raw.folder !== undefined && (typeof raw.folder !== "string" || !raw.folder || raw.folder.length > 4096)) return fail("place.folder must be a folder of the server");
      return ok({ cmd: "place", ...(raw.id !== undefined ? { id: raw.id } : {}), ...(raw.folder !== undefined ? { folder: raw.folder } : {}) } as Command);
    case "place.add":
      if (typeof raw.host !== "string" || !raw.host.trim() || raw.host.length > 320) return fail("place.add needs the server, as user@address");
      if (raw.port !== undefined && !(Number.isInteger(raw.port) && (raw.port as number) > 0 && (raw.port as number) < 65536)) return fail("place.add.port must be a number from 1 to 65535");
      for (const name of ["key", "name"] as const) if (raw[name] !== undefined && (typeof raw[name] !== "string" || (raw[name] as string).length > 1024)) return fail(`place.add.${name} must be text`);
      return ok({ cmd: "place.add", host: raw.host.trim(), ...(raw.port !== undefined ? { port: raw.port } : {}), ...(raw.key ? { key: raw.key } : {}), ...(raw.name ? { name: raw.name } : {}) } as Command);
    case "place.remove":
      if (typeof raw.id !== "string" || !SAFE_PLACE.test(raw.id)) return fail("place.remove needs the id of a server");
      return ok({ cmd: "place.remove", id: raw.id });
    case "place.answer":
      if (typeof raw.id !== "string" || !SAFE_PLACE.test(raw.id)) return fail("place.answer needs the id of the question");
      if (raw.text !== undefined && (typeof raw.text !== "string" || raw.text.length > 4096)) return fail("place.answer.text must be text");
      return ok({ cmd: "place.answer", id: raw.id, ...(typeof raw.text === "string" ? { text: raw.text } : {}), ...(raw.no === true ? { no: true } : {}) } as Command);
    case "remote.link":
      if (raw.label !== undefined && (typeof raw.label !== "string" || raw.label.length < 1 || raw.label.length > 80)) return fail("remote.link.label must be 1 to 80 characters");
      return ok({ cmd: "remote.link", ...(typeof raw.label === "string" ? { label: raw.label } : {}) });
    case "tool.toggle":
      if (typeof raw.name !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(raw.name)) return fail("tool.toggle needs the name of a tool");
      if (typeof raw.enabled !== "boolean") return fail("tool.toggle.enabled must be true or false");
      return ok({ cmd: "tool.toggle", name: raw.name, enabled: raw.enabled });
    case "terminal.use":
      if (raw.backend !== "local" && raw.backend !== "docker") return fail("terminal.use.backend must be local or docker");
      return ok({ cmd: "terminal.use", backend: raw.backend });
    case "sandbox.use":
      if ((raw.on !== undefined && typeof raw.on !== "boolean") || (raw.network !== undefined && typeof raw.network !== "boolean")) return fail("sandbox.use.on and sandbox.use.network must be true or false");
      if (raw.on === undefined && raw.network === undefined) return fail("sandbox.use needs on or network");
      return ok({ cmd: "sandbox.use", ...(raw.on !== undefined ? { on: raw.on } : {}), ...(raw.network !== undefined ? { network: raw.network } : {}) });
    case "artifacts":
      if (raw.id !== undefined && !isId(raw.id)) return fail("artifacts.id must be an id");
      return ok({ cmd: "artifacts", ...(typeof raw.id === "string" ? { id: raw.id } : {}) });
    case "artifact.read":
      if (!isId(raw.id)) return fail("artifact.read needs an id");
      return ok({ cmd: "artifact.read", id: raw.id });
    case "media.read": {
      if (!/^[0-9a-f]{16,64}$/.test(String(raw.id))) return fail("media.read needs the id of a picture, sound or video");
      for (const k of ["offset", "length"] as const) if (raw[k] !== undefined && !(typeof raw[k] === "number" && Number.isInteger(raw[k]) && (raw[k] as number) >= (k === "length" ? 1 : 0) && (raw[k] as number) <= 2_000_000_000)) return fail(`media.read.${k} must be a whole number of bytes`);
      return ok({ cmd: "media.read", id: raw.id as string, ...(raw.offset !== undefined ? { offset: raw.offset as number } : {}), ...(raw.length !== undefined ? { length: raw.length as number } : {}) });
    }
    case "a2a.list": return ok({ cmd: "a2a.list" });
    case "a2a.peer.add": {
      if (!isAgentName(raw.name)) return fail("a2a.peer.add.name must be letters, digits, dots, dashes or underscores (at most 32)");
      if (typeof raw.url !== "string" || raw.url.length > 2048 || !/^https?:\/\/[^\s@]+$/.test(raw.url)) return fail("a2a.peer.add.url must be a web address such as https://agent.example.com, without a name or password in it");
      if (raw.token !== undefined && (typeof raw.token !== "string" || !raw.token.trim() || raw.token.length > 4096 || /\s/.test(raw.token.trim()))) return fail("a2a.peer.add.token must be the token as one piece of text");
      if (raw.tokenEnv !== undefined && !(typeof raw.tokenEnv === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(raw.tokenEnv) && raw.tokenEnv.length <= 128)) return fail("a2a.peer.add.tokenEnv must be the name of an environment variable");
      if (raw.tokenFile !== undefined && !(typeof raw.tokenFile === "string" && raw.tokenFile.length > 0 && raw.tokenFile.length <= LIMITS.pathLength)) return fail("a2a.peer.add.tokenFile must be a file path");
      if ([raw.token, raw.tokenEnv, raw.tokenFile].filter((x) => x !== undefined).length > 1) return fail("a2a.peer.add takes one of token, tokenEnv and tokenFile");
      if (raw.timeoutSeconds !== undefined && !(typeof raw.timeoutSeconds === "number" && raw.timeoutSeconds >= 1 && raw.timeoutSeconds <= 3600)) return fail("a2a.peer.add.timeoutSeconds must be from 1 to 3600");
      return ok({ cmd: "a2a.peer.add", name: raw.name, url: raw.url, ...(raw.token !== undefined ? { token: (raw.token as string).trim() } : {}), ...(raw.tokenEnv !== undefined ? { tokenEnv: raw.tokenEnv as string } : {}), ...(raw.tokenFile !== undefined ? { tokenFile: raw.tokenFile as string } : {}), ...(raw.timeoutSeconds !== undefined ? { timeoutSeconds: raw.timeoutSeconds as number } : {}) });
    }
    case "a2a.peer.remove": case "a2a.token.add": case "a2a.token.revoke":
      if (!isAgentName(raw.name)) return fail(`${raw.cmd}.name must be letters, digits, dots, dashes or underscores (at most 32)`);
      return ok({ cmd: raw.cmd, name: raw.name } as Command);
    case "look.set": {
      if (raw.theme === undefined && raw.accent === undefined) return fail("look.set needs a theme or an accent");
      if (raw.theme !== undefined && typeof raw.theme !== "string") return fail("look.set.theme must be a string");
      if (raw.accent !== undefined && typeof raw.accent !== "string") return fail("look.set.accent must be a string");
      return ok({ cmd: "look.set", ...(raw.theme !== undefined ? { theme: raw.theme } : {}), ...(raw.accent !== undefined ? { accent: raw.accent } : {}) } as Command);
    }
    case "memory.list":
      if (raw.scope !== undefined && !isMemoryScope(raw.scope)) return fail(`memory.list.scope must be ${SCOPE_WORDS}`);
      if (raw.find !== undefined && (typeof raw.find !== "string" || raw.find.length > MEMORY_FIND_MOST)) return fail(`memory.list.find must be text of at most ${MEMORY_FIND_MOST} characters`);
      if (raw.after !== undefined && (typeof raw.after !== "string" || raw.after.length > MEMORY_KEY_MOST)) return fail("memory.list.after must be the key of a note");
      if (raw.from !== undefined && !(Number.isInteger(raw.from) && (raw.from as number) >= 0)) return fail("memory.list.from must be a count of notes");
      if (raw.size !== undefined && !(Number.isInteger(raw.size) && (raw.size as number) >= 1 && (raw.size as number) <= MEMORY_PAGE_MOST)) return fail(`memory.list.size must be from 1 to ${MEMORY_PAGE_MOST}`);
      return ok({ cmd: "memory.list", ...(raw.scope ? { scope: raw.scope } : {}), ...(typeof raw.find === "string" && raw.find.trim() ? { find: raw.find.trim() } : {}), ...(raw.after ? { after: raw.after } : {}), ...(raw.from ? { from: raw.from as number } : {}), ...(raw.size ? { size: raw.size as number } : {}) });
    case "memory.add": {
      if (!isMemoryScope(raw.scope)) return fail(`memory.add.scope must be ${SCOPE_WORDS}`);
      if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 2000) return fail("memory.add.text must be the note, in at most 2000 characters");
      const fields = memoryRecord(raw.record);
      return fields.ok ? ok({ cmd: "memory.add", scope: raw.scope, text: raw.text, ...fields.value }) : fields;
    }
    case "memory.edit": case "memory.forget": {
      if (!isId(raw.id)) return fail(`${raw.cmd} needs the id of a note`);
      if (!isMemoryScope(raw.scope)) return fail(`${raw.cmd}.scope must be ${SCOPE_WORDS}`);
      if (raw.cmd === "memory.forget") return ok({ cmd: "memory.forget", id: raw.id, scope: raw.scope });
      if (typeof raw.text !== "string" || !raw.text.trim() || raw.text.length > 2000) return fail("memory.edit.text must be the note, in at most 2000 characters");
      if (raw.to !== undefined && !isMemoryScope(raw.to)) return fail(`memory.edit.to must be ${SCOPE_WORDS}`);
      const fields = memoryRecord(raw.record);
      return fields.ok ? ok({ cmd: "memory.edit", id: raw.id, scope: raw.scope, text: raw.text, ...fields.value, ...(raw.to ? { to: raw.to } : {}) }) : fields;
    }
    case "agents.list": case "agents.stop": case "agents.feed": return ok({ cmd: raw.cmd });
    case "agent.save": return agentSave(raw);
    case "agent.picture.set":
      if (!isAgentId(raw.id)) return fail("agent.picture.set needs the id of an agent");
      return isPictureData(raw.data) ? ok({ cmd: "agent.picture.set", id: raw.id, data: raw.data }) : fail(`agent.picture.set.data must be a picture in base64, at most ${AGENT_PICTURE_MOST / 1024} KB`);
    case "agent.wake": case "agent.stop": case "agent.remove": case "agent.picture.clear": case "agent.picture.read":
      return isAgentId(raw.id) ? ok({ cmd: raw.cmd, id: raw.id }) : fail(`${raw.cmd} needs the id of an agent`);
    case "agent.message":
      if (typeof raw.to !== "string" || !raw.to.trim() || raw.to.length > AGENT_NAME_MOST) return fail("agent.message.to must be the name of an agent or a team");
      if (typeof raw.text !== "string" || (!raw.text.trim() && raw.messageKind === undefined) || raw.text.length > MAX_PROMPT_TEXT) return fail("agent.message.text must be what to say");
      if (raw.from !== undefined && (typeof raw.from !== "string" || !raw.from.trim() || raw.from.length > AGENT_FROM_MOST)) return fail("agent.message.from must be the sending agent's name and computer");
      if (raw.sender !== undefined && !isAgentId(raw.sender)) return fail("agent.message.sender must be the id of the sending agent");
      if (!isCaps(raw.caps)) return fail(`agent.message.caps must be at most ${AGENT_MOST_HOPS} agent ids`);
      if (raw.thread !== undefined && !isAgentId(raw.thread)) return fail("agent.message.thread must be the id of the request it belongs to");
      if (raw.reply !== undefined && raw.reply !== true) return fail("agent.message.reply must be true when given");
      if (raw.hop !== undefined && (!Number.isInteger(raw.hop) || (raw.hop as number) < 1 || (raw.hop as number) > AGENT_MOST_HOPS)) return fail(`agent.message.hop must be 1 to ${AGENT_MOST_HOPS}`);
      if (raw.messageKind !== undefined && !(AGENT_MESSAGE_KINDS as readonly unknown[]).includes(raw.messageKind)) return fail(`agent.message.messageKind must be ${AGENT_MESSAGE_KINDS.join(", ")}`);
      if (raw.approved !== undefined && typeof raw.approved !== "boolean") return fail("agent.message.approved must be true or false");
      if (raw.team !== undefined && !isTeamName(raw.team)) return fail("agent.message.team must be the name of a team");
      if (raw.context !== undefined && (raw.team === undefined || !isContext(raw.context))) return fail(`agent.message.context must be at most ${TEAM_CONTEXT_LINES} lines of the team conversation, each a name and at most ${TEAM_CONTEXT_CHARS} characters`);
      if (raw.circle !== undefined && raw.circle !== true) return fail("agent.message.circle must be true when given");
      if (!isIds(raw.path) || !isIds(raw.covers)) return fail(`agent.message.path and covers must be at most ${MOST_IDS} ids`);
      return ok({ cmd: "agent.message", to: raw.to, text: raw.text, ...(raw.from !== undefined ? { from: raw.from } : {}), ...(raw.sender !== undefined ? { sender: raw.sender } : {}), ...(raw.caps !== undefined ? { caps: raw.caps } : {}), ...(raw.thread !== undefined ? { thread: raw.thread } : {}), ...(raw.reply ? { reply: true } : {}), ...(raw.hop !== undefined ? { hop: raw.hop as number } : {}), ...(raw.messageKind !== undefined ? { messageKind: raw.messageKind } : {}), ...(raw.approved !== undefined ? { approved: raw.approved } : {}), ...(raw.team !== undefined ? { team: raw.team } : {}), ...(raw.context !== undefined ? { context: (raw.context as { from: string; text: string }[]).map((l) => ({ from: l.from, text: l.text })) } : {}), ...(raw.path !== undefined ? { path: raw.path } : {}), ...(raw.circle === true ? { circle: true } : {}), ...(raw.covers !== undefined ? { covers: raw.covers } : {}) } as Command);
    case "agent.remote": {
      if (!isColleagueName(raw.to) || !isColleagueName(raw.from) || !isAgentId(raw.sender)) return fail("agent.remote needs the agent (to), its leader's name (from) and its leader's id (sender)");
      if (!isCaps(raw.caps)) return fail(`agent.remote.caps must be at most ${AGENT_MOST_HOPS} agent ids`);
      if (!(AGENT_REMOTE_ACTIONS as readonly unknown[]).includes(raw.action)) return fail(`agent.remote.action must be ${AGENT_REMOTE_ACTIONS.join(", ")}`);
      const teamNeeded = TEAM_REMOTE_ACTIONS.has(raw.action as string);
      if (teamNeeded ? !isTeamName(raw.team) : raw.team !== undefined && !isTeamName(raw.team)) return fail("agent.remote.team must be the name of a team");
      if (raw.task !== undefined && !isTaskNumber(raw.task)) return fail("agent.remote.task must be a task number");
      if (raw.status !== undefined && !(TEAM_TASK_STATUSES as readonly unknown[]).includes(raw.status)) return fail(`agent.remote.status must be ${TEAM_TASK_STATUSES.join(", ")}`);
      if (raw.text !== undefined && (typeof raw.text !== "string" || raw.text.length > MAX_PROMPT_TEXT)) return fail("agent.remote.text must be text");
      if (raw.action === "state" ? !(AGENT_STATES as readonly unknown[]).includes(raw.state) : raw.state !== undefined) return fail(`agent.remote.state must be ${AGENT_STATES.join(", ")}`);
      if (THREAD_REMOTE_ACTIONS.has(raw.action as string) ? !isAgentId(raw.thread) : raw.thread !== undefined && !isAgentId(raw.thread)) return fail("agent.remote.thread must be the id of the request it is about");
      if ((raw.action === "note" || raw.action === "waits") && !isText(raw.text)) return fail("agent.remote.text must be what to say");
      if (raw.action === "file" ? !isFileSent(raw.name, raw.data) : raw.name !== undefined || raw.data !== undefined) return fail("agent.remote needs a file's name and data (15 MB at most) for file, and only then");
      const pick = <K extends string>(k: K) => (raw[k] !== undefined ? { [k]: raw[k] } : {});
      return ok({ cmd: "agent.remote", to: raw.to, action: raw.action, from: raw.from, sender: raw.sender, ...pick("caps"), ...pick("team"), ...pick("task"), ...pick("status"), ...pick("text"), ...pick("state"), ...pick("thread"), ...pick("name"), ...pick("data") } as Command);
    }
    case "team.member.add": case "team.member.remove":
      return isTeamName(raw.team) && isAgentId(raw.computer) && isAgentId(raw.agent) ? ok({ cmd: raw.cmd, team: raw.team, computer: raw.computer, agent: raw.agent }) : fail(`${raw.cmd} needs the team, the id of a computer and the id of the agent there`);
    case "agent.answer":
      if (!isAgentId(raw.id) || typeof raw.accept !== "boolean") return fail("agent.answer needs the id of an agent and accept, true or false");
      if (raw.text !== undefined && !isText(raw.text)) return fail("agent.answer.text must be what to say");
      return ok({ cmd: "agent.answer", id: raw.id, accept: raw.accept, ...(raw.text !== undefined ? { text: raw.text } : {}) });
    case "team.tasks": case "team.feed": case "team.conversation":
      return isTeamName(raw.team) ? ok({ cmd: raw.cmd, team: raw.team }) : fail(`${raw.cmd} needs the name of a team`);
    case "team.say":
      return isTeamName(raw.team) && isText(raw.text) ? ok({ cmd: "team.say", team: raw.team, text: raw.text }) : fail("team.say needs the name of a team and what to say");
    case "team.task.add": case "team.task.update": return teamTask(raw);
    case "memory.retire": case "memory.unretire":
      if (!isId(raw.id)) return fail(`${raw.cmd} needs the id of a note`);
      if (!isMemoryScope(raw.scope)) return fail(`${raw.cmd}.scope must be ${SCOPE_WORDS}`);
      if (raw.cmd === "memory.retire") return ok({ cmd: "memory.retire", id: raw.id, scope: raw.scope });
      return isNotesFile(raw.file) ? ok({ cmd: "memory.unretire", id: raw.id, scope: raw.scope, file: raw.file }) : fail("memory.unretire.file must be the notes file the list named");
    case "memory.undo":
      if (raw.id !== undefined && !isId(raw.id)) return fail("memory.undo.id must be the id of a note");
      if (raw.at !== undefined && (raw.id === undefined || !Number.isSafeInteger(raw.at) || (raw.at as number) < 0)) return fail("memory.undo.at must be the time of a change to the note it names");
      return ok({ cmd: "memory.undo", ...(raw.id !== undefined ? { id: raw.id } : {}), ...(raw.at !== undefined ? { at: raw.at as number } : {}) });
    case "memory.restore":
      if (!isId(raw.id)) return fail("memory.restore needs the id of a note");
      return Number.isSafeInteger(raw.at) && (raw.at as number) >= 0 ? ok({ cmd: "memory.restore", id: raw.id, at: raw.at as number }) : fail("memory.restore.at must be the time the version was lost");
    case "memory.importable": case "memory.export": return ok({ cmd: raw.cmd });
    case "memory.import":
      return typeof raw.from === "string" && /^[a-z0-9-]{1,40}$/.test(raw.from) ? ok({ cmd: "memory.import", from: raw.from }) : fail("memory.import.from must name a program to bring memory from");
    case "memory.account": case "memory.account.restart": return ok({ cmd: raw.cmd });
    case "memory.account.unlock":
      if (typeof raw.id !== "string" || !RECORD_ID.test(raw.id)) return fail("memory.account.unlock needs the id of a cloud session's ask");
      return typeof raw.code === "string" && READABLE_CODE.test(raw.code) ? ok({ cmd: "memory.account.unlock", id: raw.id, code: raw.code }) : fail("memory.account.unlock needs the code the person checked");
    case "memory.cloud.unlock": return cloudUnlock(raw);
    case "memory.cloud.records": return cloudRecords(raw);
    case "memory.cloud.refused":
      return typeof raw.id === "string" && RECORD_ID.test(raw.id) && typeof raw.reason === "string" && raw.reason.trim() && raw.reason.length <= REASON_MOST ? ok({ cmd: "memory.cloud.refused", id: raw.id, reason: raw.reason }) : fail("memory.cloud.refused needs the record and the reason");
    case "memory.extract":
      if (raw.mode !== undefined && raw.mode !== "off" && raw.mode !== "rules" && raw.mode !== "model") return fail("memory.extract.mode must be off, rules or model");
      return ok({ cmd: "memory.extract", ...(raw.mode ? { mode: raw.mode } : {}) });
    case "mcp.resources":
      if (raw.server !== undefined && !isId(raw.server)) return fail("mcp.resources.server must be the name of a connected program");
      return ok({ cmd: "mcp.resources", ...(typeof raw.server === "string" ? { server: raw.server } : {}) });
    case "mcp.resource":
      if (!isId(raw.server)) return fail("mcp.resource.server must be the name of a connected program");
      if (typeof raw.uri !== "string" || !raw.uri || raw.uri.length > 4096) return fail("mcp.resource.uri must be the address of a document");
      return ok({ cmd: "mcp.resource", server: raw.server, uri: raw.uri });
    case "mcp.tools":
      if (raw.query !== undefined && (typeof raw.query !== "string" || raw.query.length > 200)) return fail("mcp.tools.query must be text of at most 200 characters");
      if (raw.server !== undefined && !isId(raw.server)) return fail("mcp.tools.server must be the name of a connected program");
      return ok({ cmd: "mcp.tools", ...(typeof raw.query === "string" ? { query: raw.query } : {}), ...(typeof raw.server === "string" ? { server: raw.server } : {}) });
    case "plugin.install":
      if (typeof raw.from !== "string" || !raw.from.trim() || raw.from.length > LIMITS.pathLength || /[\0\n]/.test(raw.from)) return fail("plugin.install.from must be a folder, an archive or an address");
      if (raw.fingerprint !== undefined && !(typeof raw.fingerprint === "string" && /^[0-9a-f]{12,64}$/i.test(raw.fingerprint.trim()))) return fail("plugin.install.fingerprint must be at least 12 hex digits");
      return ok({ cmd: "plugin.install", from: raw.from.trim(), ...(typeof raw.fingerprint === "string" ? { fingerprint: raw.fingerprint.trim() } : {}) });
    case "computer.takeover": case "computer.giveback": return ok({ cmd: raw.cmd });
    case "plugin.toggle":
      if (!isId(raw.id)) return fail("plugin.toggle needs an id");
      if (typeof raw.enabled !== "boolean") return fail("plugin.toggle.enabled must be true or false");
      return ok({ cmd: "plugin.toggle", id: raw.id, enabled: raw.enabled });
    case "memory.pending":
      if (raw.action !== undefined && raw.action !== "accept" && raw.action !== "reject" && raw.action !== "compare" && raw.action !== "stop") return fail("memory.pending.action must be accept, reject, compare or stop");
      if (raw.action !== undefined && !isId(raw.id)) return fail("memory.pending needs an id to accept, reject, compare or stop");
      return ok({ cmd: "memory.pending", ...(raw.action ? { action: raw.action } : {}), ...(typeof raw.id === "string" ? { id: raw.id } : {}) });
    case "skill.review":
      if (raw.id !== undefined && !isId(raw.id)) return fail("skill.review.id must be an id");
      if (raw.compare !== undefined && (raw.compare !== true || raw.id === undefined)) return fail("skill.review.compare must be true, with an id");
      if (raw.stop !== undefined && (raw.stop !== true || raw.id === undefined)) return fail("skill.review.stop must be true, with an id");
      if (raw.id !== undefined && raw.compare === undefined && raw.stop === undefined && typeof raw.accept !== "boolean") return fail("skill.review.accept must be true or false");
      return ok({ cmd: "skill.review", ...(typeof raw.id === "string" ? (raw.compare === true ? { id: raw.id, compare: true as const } : raw.stop === true ? { id: raw.id, stop: true as const } : { id: raw.id, accept: raw.accept as boolean }) : {}) });
    case "skill.rollback":
      if (raw.id !== undefined && !isId(raw.id)) return fail("skill.rollback.id must be an id");
      return ok({ cmd: "skill.rollback", ...(typeof raw.id === "string" ? { id: raw.id } : {}) });
    case "schedule.add": case "schedule.update": {
      const add = raw.cmd === "schedule.add";
      const out: Record<string, unknown> = { cmd: raw.cmd };
      if (!add) { if (!isId(raw.id)) return fail("schedule.update needs an id"); out.id = raw.id; }
      if (raw.title !== undefined) { if (typeof raw.title !== "string" || raw.title.length > 80) return fail("title must be text of at most 80 characters"); out.title = raw.title; }
      if (raw.cron !== undefined && raw.when !== undefined) return fail("give when or cron, not both");
      if (add && raw.cron === undefined && raw.when === undefined) return fail("say when: when, or cron of five fields");
      if (raw.cron !== undefined) { if (typeof raw.cron !== "string" || !raw.cron.trim() || raw.cron.length > 100) return fail("cron must be the five fields of a schedule"); out.cron = raw.cron.trim(); }
      if (raw.when !== undefined) { const w = whenOf(raw.when); if (typeof w === "string") return fail(w); out.when = w; }
      if (raw.tz !== undefined) { if (typeof raw.tz !== "string" || !raw.tz.trim() || raw.tz.length > 64) return fail("tz must be a time zone name"); out.tz = raw.tz.trim(); }
      if (add || raw.prompt !== undefined) { if (typeof raw.prompt !== "string" || !raw.prompt.trim() || raw.prompt.length > 4000) return fail("prompt must be 1 to 4000 characters"); out.prompt = raw.prompt; }
      if (raw.mode !== undefined) { if (raw.mode !== "plan" && raw.mode !== "auto") return fail("mode must be plan or auto"); out.mode = raw.mode; }
      if (raw.folder !== undefined) { if (!isId(raw.folder)) return fail("folder must be an id"); out.folder = raw.folder; }
      if (!add && raw.enabled !== undefined) { if (typeof raw.enabled !== "boolean") return fail("enabled must be true or false"); out.enabled = raw.enabled; }
      return ok(out as unknown as Command);
    }
    case "schedule.due": return ok({ cmd: "schedule.due" });
    case "schedule.remove": case "schedule.run": case "schedule.cancel":
      if (!isId(raw.id)) return fail(`${raw.cmd} needs an id`);
      return ok({ cmd: raw.cmd, id: raw.id } as Command);
    case "computer.state": return ok({ cmd: "computer.state" });
    case "computer.permission":
      if (raw.id !== "accessibility" && raw.id !== "screen-recording") return fail("computer.permission.id must be accessibility or screen-recording");
      return ok({ cmd: "computer.permission", id: raw.id });
    case "computer.on":
      if (typeof raw.on !== "boolean") return fail("computer.on.on must be true or false");
      return ok({ cmd: "computer.on", on: raw.on });
    case "schedule.runs": {
      if (!isId(raw.id)) return fail("schedule.runs needs an id");
      if (raw.limit !== undefined && (typeof raw.limit !== "number" || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > 20)) return fail("schedule.runs.limit must be a whole number from 1 to 20");
      return ok({ cmd: "schedule.runs", id: raw.id, ...(raw.limit !== undefined ? { limit: raw.limit } : {}) });
    }
    case "import.sources": return ok({ cmd: "import.sources" });
    case "export":
      if (!isId(raw.id)) return fail("export needs an id");
      return (EXPORT_FORMATS as readonly unknown[]).includes(raw.format) ? ok({ cmd: "export", id: raw.id, format: raw.format as ExportFormat }) : fail(`export.format must be one of ${EXPORT_FORMATS.join(", ")}`);
    case "fork":
      if (!isId(raw.id)) return fail("fork needs an id");
      return ok({ cmd: "fork", id: raw.id });
    case "archive":
      if (!isId(raw.id)) return fail("archive needs an id");
      if (typeof raw.archived !== "boolean") return fail("archive.archived must be true or false");
      return ok({ cmd: "archive", id: raw.id, archived: raw.archived });
    case "mark": {
      if (!isId(raw.id)) return fail("mark needs an id");
      if ((raw.read !== undefined && typeof raw.read !== "boolean") || (raw.done !== undefined && typeof raw.done !== "boolean") || (raw.read === undefined && raw.done === undefined)) return fail("mark needs read and/or done, as true or false");
      return ok({ cmd: "mark", id: raw.id, ...(raw.read !== undefined ? { read: raw.read as boolean } : {}), ...(raw.done !== undefined ? { done: raw.done as boolean } : {}) });
    }
    case "new":
      if (raw.folder !== undefined && !isId(raw.folder)) return fail("new.folder must be an id");
      return ok({ cmd: "new", ...(typeof raw.folder === "string" ? { folder: raw.folder } : {}) });
    case "import": {
      if (raw.from !== undefined) return typeof raw.from === "string" && /^[a-z0-9-]{1,40}$/.test(raw.from) && raw.ids === undefined ? ok({ cmd: "import", from: raw.from }) : fail("import.from must name a program to bring conversations from");
      if (raw.ids === undefined) return ok({ cmd: "import" });
      if (!Array.isArray(raw.ids) || raw.ids.length > 50 || raw.ids.some((x) => !isId(x))) return fail("import.ids must be up to 50 ids");
      return ok({ cmd: "import", ids: raw.ids as string[] });
    }
    case "move": case "copy":
      if (!isId(raw.id) || !isId(raw.to)) return fail(`${raw.cmd} needs id and to`);
      return ok({ cmd: raw.cmd, id: raw.id, to: raw.to });
    case "rename": {
      if (!isId(raw.id)) return fail("rename needs an id");
      if (typeof raw.title !== "string" || !raw.title.trim() || raw.title.length > 200) return fail("rename.title must be 1 to 200 characters");
      return ok({ cmd: "rename", id: raw.id, title: raw.title.trim() });
    }
    case "remove":
      if (!isId(raw.id)) return fail("remove needs an id");
      return ok({ cmd: "remove", id: raw.id });
    case "pin":
      if (!isId(raw.id)) return fail("pin needs an id");
      if (typeof raw.pinned !== "boolean") return fail("pin.pinned must be true or false");
      return ok({ cmd: "pin", id: raw.id, pinned: raw.pinned });
    case "search": {
      if (typeof raw.query !== "string" || !raw.query.trim() || raw.query.length > 200) return fail("search needs words to look for (1 to 200 characters)");
      if (raw.limit !== undefined && !(Number.isInteger(raw.limit) && (raw.limit as number) >= 1 && (raw.limit as number) <= 50)) return fail("search.limit must be a whole number from 1 to 50");
      return ok({ cmd: "search", query: raw.query.trim(), ...(raw.limit !== undefined ? { limit: raw.limit as number } : {}), ...(raw.includeArchived === true ? { includeArchived: true } : {}) });
    }
    case "checkpoints": return ok({ cmd: "checkpoints" });
    case "restore": {
      if (!isId(raw.id)) return fail("restore needs an id");
      if (raw.preview !== undefined && typeof raw.preview !== "boolean") return fail("restore.preview must be true or false");
      return ok({ cmd: "restore", id: raw.id, ...(raw.preview === true ? { preview: true } : {}) });
    }
    default:
      return fail(typeof raw.cmd === "string" ? `unknown command "${raw.cmd.slice(0, 40)}"` : "missing cmd");
  }
}

function whenOf(v: unknown): ScheduleWhen | string {
  const w = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
  const time = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0;
  if (w.kind === "cron") return typeof w.cron === "string" && w.cron.trim() && w.cron.length <= 100 ? { kind: "cron", cron: w.cron.trim() } : "when.cron must be the five fields of a schedule";
  if (w.kind === "every") {
    if (typeof w.ms !== "number" || !Number.isInteger(w.ms) || w.ms < 60_000) return "when.ms must be a whole number of milliseconds, at least 60000";
    if (w.start !== undefined && !time(w.start)) return "when.start must be a time in milliseconds";
    return { kind: "every", ms: w.ms, ...(w.start !== undefined ? { start: w.start as number } : {}) };
  }
  if (w.kind === "at") return time(w.at) ? { kind: "at", at: w.at } : "when.at must be a time in milliseconds";
  return "when.kind must be cron, every or at";
}
