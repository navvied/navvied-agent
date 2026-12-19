import type { Command } from "@navvied/protocol";
import type { Part, ToolSpec } from "./types.ts";

export interface AgentEngine {
  readonly sessionId: string;
  readonly busy: boolean;
  handle(cmd: Command, grant?: string): void;
  idle(): Promise<void>;
  close(): void;
}

export interface LentSpec extends ToolSpec { readOnly: boolean }

export interface LentResult { text: string; images: Extract<Part, { type: "image" }>[]; failed: boolean }

export interface LentTools {
  programHeard(text: string, origins: readonly string[]): void;
  programWorksFor(origins: readonly string[]): void;
  programTurnEnded(): void;
  programTools(): Promise<LentSpec[]>;
  programCall(name: string, args: Record<string, unknown>, gone: AbortSignal): Promise<LentResult>;
  handle(cmd: Command, grant?: string): void;
  close(): void;
}
