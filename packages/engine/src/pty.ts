import { bunSpawn, type ChildEnv } from "./process-start.ts";
import { OutputText } from "./output-text.ts";
import { askFamilyToQuit, killFamily, type Process } from "./process-table.ts";
import { Screen } from "./screen.ts";
import { handFds, handStdio, type Hand } from "./sandbox/handshake.ts";

export interface Pty { pid: number; screen: Screen; write(text: string): boolean; quit(): Process[]; kill(known?: readonly Process[]): void }

export const COLS = 100, ROWS = 30;

export function spawnPty(argv: string[], o: { cwd: string; env: ChildEnv; onData: (text: string) => void; onExit: (code: number | null) => void; hand?: Hand }): Pty | undefined {
  if (typeof Bun === "undefined") return undefined;
  const output = new OutputText(), screen = new Screen(COLS, ROWS);
  const show = (text: string): string => { const replies = screen.write(text); o.onData(text); return replies; };
  try {
    const child = bunSpawn(argv, {
      cwd: o.cwd,
      env: o.env,
      ...(o.hand ? { stdio: handStdio([undefined, undefined, undefined], o.hand) as never } : {}),
      terminal: {
        cols: COLS,
        rows: ROWS,
        data: (terminal, data) => { const replies = show(output.push(data)); if (replies) terminal.write(replies); },
      },
    });
    handFds((child as unknown as { stdio: unknown[] }).stdio, o.hand);
    void child.exited.then((code) => { show(output.end()); o.onExit(code); });
    return {
      pid: child.pid,
      screen,
      write: (text) => { try { child.terminal?.write(text); return true; } catch { return false; } },
      quit: () => askFamilyToQuit(child),
      kill: (known) => killFamily(child, known),
    };
  } catch { return undefined; }
}
