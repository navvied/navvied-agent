import type { PermMode, SessionKind } from "@navvied/protocol";
import { contextFrame, framesNote } from "./tools/untrusted.ts";
import type { Proven } from "./passed-checks.ts";
import { escaped } from "./text-match.ts";

export interface PromptInfo {
  cwd: string;
  platform: string;
  persona?: string;
  reference?: string;
  tools?: string[];
  named?: string[];
  small?: boolean;
  kind?: SessionKind;
  sandboxed?: boolean;
  agents?: boolean;
}

export interface StepContext {
  date?: string;
  replaces?: { skills?: boolean; instructions?: boolean };
  noted?: string[];
  proven?: Proven;
  also?: string[];
  finished?: string[];
  skills?: string;
  instructions?: string;
}

const PLAN_NOTE =
  "PLAN MODE: you may only read and research (Read, Glob, Grep, WebFetch, TodoWrite). Do NOT change anything. " +
  "When you know exactly what to do, call ExitPlanMode with a concrete step-by-step plan for the user to approve.";

const REMEMBER_NOTE = "Remember: save lasting facts about the person and project, not task progress.";

const remembers = (info: PromptInfo): boolean => info.named?.includes("Remember") === true;

const smallInstructions = (text: string): string => `Standing instructions from the user. Follow them:\n\n${text}`;
export const standingInstructions = (text: string): string => `Standing instructions; follow them unless the request says otherwise.\n\n${text}`;

const ASK_TOOL = "AskUserQuestion";
const asks = (info: PromptInfo): boolean => info.tools === undefined || info.tools.includes(ASK_TOOL);
const PICK = `Pick tools by the goal, not the words. Clear request: do it, no offers. Must guess a value? Ask one question (${ASK_TOOL}).`;

const CODE_ONLY = "A change to code changes code: leave comments and strings unless asked.";

const BIG_STEPS = "Take big steps: send every call you already know in one go, such as all reads, or all edits with the check after them. Wait for a result only when it decides what comes next.";

const SMALL_RULES = [
  "Chat in plain text. Use tools only to read or change files or run commands.",
  "Read before changing a file; make the smallest change that works; check it. Say what you did.",
  "Send calls together when none needs another's result.",
  "Use Bash for commands, not for answers. Never invent file names.",
].join("\n");

function chatPrompt(info: PromptInfo): string {
  const run = info.sandboxed ? " and run commands (Bash) there, for example to analyse data or to try code" : "";
  return [
    info.persona?.trim(),
    "You are a helpful assistant in a conversation.",
    info.small
      ? "Answer directly and in plain words. Use a tool only when it really helps."
      : "Be direct, warm and accurate. Answer in plain language, with structure only when it helps. If you are not sure, say so rather than guess.",
    `You have a scratch folder: ${info.cwd}. You can read what the person gives you there and write files for them there (documents, data, code)${run}. You cannot see or change anything else on their computer, and you have no project. Search or fetch the web (WebSearch, WebFetch) when the answer depends on something recent or outside your knowledge, and say where it came from.`,
    framesNote(false),
    asks(info) ? PICK : "",
    "Use tools to act; never claim you did something you did not do. Tell the person what file you made and where it is.",
  ].filter(Boolean).join("\n\n");
}

export function systemPrompt(info: PromptInfo, mode: PermMode): string {
  if (info.kind === "chat") return chatPrompt(info);
  if (info.small) {
    return [
      info.persona?.trim(),
      `You are a coding assistant working in ${info.cwd} on ${info.platform}.`,
      SMALL_RULES,
      framesNote(info.agents === true),
      asks(info) ? PICK : "",
      remembers(info) ? REMEMBER_NOTE : "",
      mode === "plan" ? PLAN_NOTE : "",
      info.reference,
    ].filter(Boolean).join("\n\n");
  }
  return [
    info.persona?.trim(),
    `Working directory: ${info.cwd}. Platform: ${info.platform}.`,
    `Work carefully: read before you edit, make the smallest correct change, run the tests or the program to check it, and say what you verified. Be concise. Never claim what you did not do. Prefer Read, Glob and Grep to the shell to look at code.${info.tools?.includes("TodoWrite") ? " TodoWrite for work in several steps or a list asked for, then do the steps." : ""} If a tool call is denied, do not retry it: ask what they prefer.`,
    BIG_STEPS,
    CODE_ONLY,
    framesNote(info.agents === true),
    asks(info) ? PICK : "",
    mode === "plan" ? PLAN_NOTE : "",
    remembers(info) ? REMEMBER_NOTE : "",
    info.reference,
  ].filter(Boolean).join("\n\n");
}

export const tellsDate = (small: boolean, chat: boolean, tools: readonly string[]): boolean => chat || !small || tools.some((t) => t === "WebSearch" || t === "WebFetch");

const REPLACES = "They replace the standing instructions given earlier.";
const SKILLS_REPLACE = "This list replaces the skills named earlier.";

const PROVEN_AFTER: Readonly<Record<Proven["after"], string>> = { failing: "after failing in this turn", changes: "after this turn's changes" };
const PROVEN_ASK = "If the fix taught something lasting, save it with Remember: kind lesson, evidence";
const PROVEN_LINES = new RegExp(`passed (${Object.values(PROVEN_AFTER).map(escaped).join("|")})\\. ${escaped(PROVEN_ASK)} "passed: ([^"\\n]+)"\\.`, "g");

export const provenLine = ({ command, after }: Proven): string => `${command} passed ${PROVEN_AFTER[after]}. ${PROVEN_ASK} "passed: ${command}".`;

export const provenLinesIn = (text: string): Proven[] =>
  [...text.matchAll(PROVEN_LINES)].map((m) => ({ command: m[2]!, after: m[1] === PROVEN_AFTER.failing ? "failing" : "changes" }));

export function stepContext(c: StepContext, small: boolean): string {
  const lines = [
    c.date ? `Date: ${c.date}.` : "",
    c.noted?.length ? `Being saved as notes: ${c.noted.join("; ")}. Do not call Remember for them.` : "",
    c.proven ? provenLine(c.proven) : "",
    c.also?.length ? `Also available, by name: ${c.also.join(", ")}.` : "",
    c.finished?.length ? c.finished.join("\n") : "",
    c.skills ? (c.replaces?.skills ? `${SKILLS_REPLACE}\n${c.skills}` : c.skills) : "",
    c.instructions ? (small ? smallInstructions : standingInstructions)(c.replaces?.instructions ? `${REPLACES}\n\n${c.instructions}` : c.instructions) : "",
  ].filter(Boolean);
  return lines.length ? contextFrame(lines.join("\n")) : "";
}
