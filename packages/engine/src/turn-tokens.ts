import type { TurnTokens } from "@navvied/protocol";
import type { TokenUsage } from "./types.ts";

export const noTokens = (): TurnTokens => ({ in: 0, out: 0, calls: 0, cacheRead: 0, cacheWrite: 0 });

export const withCall = (turn: TurnTokens, sent: number, usage: TokenUsage | undefined): TurnTokens => ({
  in: turn.in + sent,
  out: turn.out + (usage?.completion ?? 0),
  calls: turn.calls + 1,
  cacheRead: turn.cacheRead + (usage?.cacheRead ?? 0),
  cacheWrite: turn.cacheWrite + (usage?.cacheWrite ?? 0),
});
