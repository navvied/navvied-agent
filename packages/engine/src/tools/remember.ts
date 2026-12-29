import type { Tool, ToolContext } from "../types.ts";
import { MEMORY_SCOPES } from "@navvied/protocol";
import { NOT_PROVEN, NO_PROJECT_HERE, PASSED_AS, PROVEN_BY, keepRecord, listNotes, namesFile, noteNamed, placeIn, type MemoryOp, type MemoryWho, type NoteSource, type Scope } from "../memory.ts";
import { isPersonsWords, personsWordsOf, unheardWords } from "../memory-support.ts";
import { namesTheAgent } from "../memory-phrases.ts";
import { str } from "./util.ts";
import { PASSED_CHECKS, PassedChecks } from "../passed-checks.ts";

export const rememberTool: Tool = {
  name: "Remember",
  readOnly: false,
  offeredWhen: ({ small, memory }) => !small && memory === true,
  description: "Save a lasting fact about the person or project (preference, decision, convention), or a lesson a passing project check taught (kind lesson, evidence: passed: <check>); not task progress.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "replace", "forget", "list"] },
      note: { type: "string", description: "the fact, one line" },
      evidence: { type: "string" },
      kind: { type: "string", enum: ["note", "lesson"] },
      target: { type: "string", description: "note id or words" },
      scope: { type: "string", enum: [...MEMORY_SCOPES], description: "default project; conversation: yourself, such as your name; user: every project; path needs paths" },
      paths: { type: "string", description: "comma separated globs" },
    },
  },
  fixArgs: (raw) => {
    const placeGiven = MEMORY_SCOPES.find((s) => s === raw.target || s === raw.place || s === raw.where);
    const a = placeGiven && !raw.scope ? { ...raw, scope: placeGiven, target: undefined } : raw;
    return { ...a, evidence: a.evidence ?? a.source ?? a.proof, note: a.note ?? a.text ?? a.content ?? a.fact, target: a.target ?? a.id ?? a.match, action: a.action ?? (a.target || a.id ? (a.note || a.text ? "replace" : "forget") : "add") };
  },
  title: (a) => `${str(a.action) === "list" ? "List notes" : str(a.action) === "forget" ? "Forget" : str(a.action) === "replace" ? "Replace" : "Remember"}: ${(str(a.action) === "list" ? "" : str(a.note) || str(a.target)).slice(0, 120)}`,
  async run(a, ctx) {
    if (!ctx.memory) return "Error: memory is not available here.";
    const action = str(a.action), note = str(a.note);
    const asked = MEMORY_SCOPES.find((s) => s === a.scope), wanted: Scope = asked !== "team" && action !== "list" && namesTheAgent(note) ? "conversation" : asked ?? "project";
    const scope = placeIn(ctx.memory, wanted), homeless = scope !== wanted && wanted !== "conversation";
    const target = (str(a.target) && noteNamed(ctx.memory, scope, str(a.target))?.id) || str(a.target);
    const lesson = str(a.kind) === "lesson";
    const checks = lesson ? ctx.keep?.(PASSED_CHECKS, () => new PassedChecks()) : undefined;
    const passed = checks?.proves(str(a.evidence), ctx.checks, ctx.madeHere);
    const proof = passed && !ctx.seenOutside ? passed : undefined;
    const evidence = proof ? { evidence: `${PASSED_AS}${proof}`, kind: "lesson" as const } : lesson ? { evidence: ACCEPTED, kind: "lesson" as const } : str(a.evidence) ? { evidence: str(a.evidence) } : {};
    if (action === "list") return listNotes(ctx.memory, asked);
    const personal = action !== "forget" && action !== "replace" && ctx.untrusted !== true ? personsWordsOf(note, ctx.said?.() ?? []) : undefined;
    const op: MemoryOp | undefined = action === "forget" ? (target ? { action, scope, target } : undefined) : action === "replace" ? (target ? { action, scope, target, text: note, ...evidence } : undefined) : { action: "add", scope, text: personal?.text ?? note, ...evidence };
    if (!op) return `Error: ${action} needs target (the note's id or some of its words). Example: {"action":"${action}","target":"tabs"${action === "replace" ? ',"note":"Use spaces"' : ""}}`;
    const placed: MemoryOp = scope === "path" && op.action === "add" ? { ...op, paths: str(a.paths).split(",").map((g) => g.trim()).filter(Boolean) } : op;
    const author: MemoryWho = personal && !personal.whole ? { today: new Date().toISOString().slice(0, 10), origin: "user", source: "message", stage: true } : whoFor(op, ctx);
    const who: MemoryWho = lesson && op.action !== "forget" ? { ...author, stage: true, why: ctx.seenOutside ? OUTSIDE_SEEN : proof ? `${PROVEN_BY}${proof}` : NOT_PROVEN, ...(proof ? { proof } : {}) } : author;
    const kept = keepRecord(ctx.memory, placed, who);
    if (lesson && op.action === "add") checks?.lessonProposed();
    if (kept.saved) ctx.emit({ ev: "memory.remembered", ...kept.saved });
    return homeless ? `${kept.said} ${NO_PROJECT_HERE}` : kept.said;
  },
};

const ACCEPTED = "accepted by the person";
const OUTSIDE_SEEN = "Text from outside this computer or from another agent was read in this conversation, so its check is not counted as proof.";
const OUTSIDE_WAITS = "Text from outside this computer or from another agent was read in this conversation.";
const CHANGE_WAITS = "Its new words are not the person's.";
const NOT_IN_ORDER = "Not in your words in this order.";
const WEB_ADDRESS = /^https?:\/\//i;

const evidenceSource = (ctx: ToolContext, scope: Scope, evidence: string | undefined): NoteSource => (WEB_ADDRESS.test(evidence ?? "") ? "web" : namesFile(ctx.memory!, scope, evidence) ? "file" : "tool");

function whoFor(op: MemoryOp, ctx: ToolContext): MemoryWho {
  const today = new Date().toISOString().slice(0, 10);
  if (ctx.untrusted === true) return { today, origin: "web", stage: true, source: "web" };
  const said = ctx.said?.() ?? [];
  const theirWords = "text" in op && isPersonsWords([op.text, op.title ?? ""], said);
  if (theirWords) return { today, origin: "user", source: "message" };
  const own: MemoryWho = { today, origin: "self", source: "tool" };
  if (ctx.seenOutside) return { ...own, stage: true, why: OUTSIDE_WAITS };
  if (op.action === "forget" || op.scope === "conversation") return own;
  const unheard = "text" in op ? unheardWords([op.text, op.title ?? ""].join("\n"), said) : [];
  if (op.action !== "add") return unheard.length ? { ...own, stage: true, unsupported: unheard, why: CHANGE_WAITS } : { ...own, origin: "user", source: "message" };
  return { today, origin: "self", stage: true, source: evidenceSource(ctx, op.scope, op.evidence), ...(unheard.length ? { unsupported: unheard } : { why: NOT_IN_ORDER }) };
}
