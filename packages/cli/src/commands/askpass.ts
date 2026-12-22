import type { IO } from "../io.ts";
import { ASKPASS_URL } from "../ssh-link.ts";
import { EXIT } from "./run.ts";

const ANSWER_WAIT_MS = 10 * 60_000;

export async function askpassCommand(prompt: string | undefined, io: IO): Promise<number> {
  const url = io.env[ASKPASS_URL];
  if (!url) { io.stderr.write("error: navvied askpass is started by navvied's own connection to a server, not by hand.\n"); return EXIT.usage; }
  try {
    const answer = await fetch(url, { method: "POST", body: prompt ?? "", signal: AbortSignal.timeout(ANSWER_WAIT_MS) });
    if (!answer.ok) return EXIT.failed;
    io.stdout.write(`${await answer.text()}\n`);
    return EXIT.ok;
  } catch { return EXIT.failed; }
}
