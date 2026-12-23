import type { Tool } from "../types.ts";
import { MEMORY_SCOPES } from "@navvied/protocol";
import { keep, listNotes, type MemoryOp, type Scope } from "../memory.ts";
import { str } from "./util.ts";
import { PASSED_CHECKS, PassedChecks } from "../passed-checks.ts";

export const rememberTool: Tool = {
  name: "Remember",
  readOnly: false,
  offeredWhen: ({ small, memory }) => !small && memory === true,
  description: "Save a lasting fact about the person or the project (a preference, a decision, a convention), not task progress. action add (default), replace, forget or list: target is a note's id or some of its words.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["add", "replace", "forget", "list"] },
      note: { type: "string", description: "the fact, in one line" },
      evidence: { type: "string", description: "where it shows: file:line, a command, or the message" },
      kind: { type: "string", enum: ["note", "lesson"], description: "lesson: learned from a check that passed; evidence is that command" },
      target: { type: "string", description: "replace/forget: id or words of the note" },
      scope: { type: "string", enum: [...MEMORY_SCOPES], description: "project (default), user (every project), computer (this computer), local (this project, only here)" },
    },
  },
  fixArgs: (a) => ({ ...a, evidence: a.evidence ?? a.source ?? a.proof, note: a.note ?? a.text ?? a.content ?? a.fact, target: a.target ?? a.id ?? a.match, action: a.action ?? (a.target || a.id ? (a.note || a.text ? "replace" : "forget") : "add") }),
  title: (a) => `${str(a.action) === "list" ? "List notes" : str(a.action) === "forget" ? "Forget" : str(a.action) === "replace" ? "Replace" : "Remember"}: ${(str(a.action) === "list" ? "" : str(a.note) || str(a.target)).slice(0, 120)}`,
  async run(a, ctx) {
    if (!ctx.memory) return "Error: memory is not available here.";
    const asked = MEMORY_SCOPES.find((s) => s === a.scope);
    const scope: Scope = asked ?? "project";
    const action = str(a.action), target = str(a.target), note = str(a.note);
    const lesson = str(a.kind) === "lesson";
    const passed = lesson ? ctx.keep?.(PASSED_CHECKS, () => new PassedChecks()).proves(str(a.evidence)) : undefined;
    if (lesson && action !== "list" && action !== "forget" && !passed) return "Error: A lesson needs proof: put the command that passed in this conversation as evidence, after running it. Without a passed check, keep it as a note.";
    const evidence = passed ? { evidence: `passed: ${passed}`, kind: "lesson" as const } : str(a.evidence) ? { evidence: str(a.evidence) } : {};
    if (action === "list") return listNotes(ctx.memory, asked);
    const op: MemoryOp | undefined = action === "forget" ? (target ? { action, scope, target } : undefined) : action === "replace" ? (target ? { action, scope, target, text: note, ...evidence } : undefined) : { action: "add", scope, text: note, ...evidence };
    if (!op) return `Error: ${action} needs target (the note's id or some of its words). Example: {"action":"${action}","target":"tabs"${action === "replace" ? ',"note":"Use spaces"' : ""}}`;
    const web = ctx.untrusted === true;
    return keep(ctx.memory, op, { today: new Date().toISOString().slice(0, 10), origin: web ? "web" : "self", stage: web && ctx.mode === "ask" });
  },
};
