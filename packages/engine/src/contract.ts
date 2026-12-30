import type { Command, PromptSender } from "@navvied/protocol";
import type { Part, ToolSpec } from "./types.ts";

export interface Background { helpers: number; commands: number }

export const NO_BACKGROUND: Background = { helpers: 0, commands: 0 };

export interface AgentEngine {
  readonly sessionId: string;
  readonly busy: boolean;
  readonly background: Background;
  readonly apart?: readonly string[];
  handle(cmd: Command, grant?: string): void;
  idle(): Promise<void>;
  close(): void;
  shutdown(): Promise<void>;
  holdCommands?(): Promise<() => void>;
}

export interface LentSpec extends ToolSpec { readOnly: boolean }

export interface LentResult { text: string; images: Extract<Part, { type: "image" }>[]; failed: boolean }

export interface LentTools {
  readonly background: Background;
  readonly apart?: readonly string[];
  programHeard(text: string, origins: readonly string[], sender?: PromptSender): void;
  programWorksFor(origins: readonly string[]): void;
  programUsed(name: string, args: Record<string, unknown>): void;
  programTurnEnded(finished?: boolean): Promise<void>;
  programTools(): Promise<LentSpec[]>;
  programCall(name: string, args: Record<string, unknown>, gone: AbortSignal): Promise<LentResult>;
  handle(cmd: Command, grant?: string): void;
  close(): void;
}
