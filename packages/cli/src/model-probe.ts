import { connectionDropped, EmptyAnswer, MODEL_WORDS, ProviderError, type Provider } from "@navvied/engine";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "./args.ts";
import { createEngine } from "./create.ts";
import type { IO } from "./io.ts";
import { plainModelError } from "./presenter.ts";

export const PROBE_MS = 20_000;
const PROBE_SYSTEM = "Answer with the single word OK.";
const PROBE_ASKED = "OK?";

export type Probe = { ok: true } | { ok: false; said: string };

const THE_MODEL = "The model";
const UNREACHED = "Could not reach the model. Check that it is running, and your internet connection.";
const tooSlow = (ms: number): string => `The model did not answer within ${Math.round(ms / 1000)} seconds. Check that it is running, then try again.`;

export async function probeService(provider: Provider, ms = PROBE_MS): Promise<Probe> {
  try {
    await provider.complete(PROBE_SYSTEM, PROBE_ASKED, AbortSignal.timeout(ms));
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return { ok: false, said: tooSlow(ms) };
    if (connectionDropped(error)) return { ok: false, said: UNREACHED };
    if (error instanceof EmptyAnswer) return { ok: false, said: MODEL_WORDS.sentNothing(THE_MODEL) };
    return { ok: false, said: plainModelError(error instanceof Error ? error.message : String(error), error instanceof ProviderError ? error.status : undefined) };
  }
}

export async function probeProgram(options: Options, io: IO, ms = PROBE_MS): Promise<Probe> {
  const work = mkdtempSync(join(tmpdir(), "navvied-doctor-"));
  const errors: { msg: string; status?: number }[] = [];
  let ended = (): void => {};
  const finished = new Promise<boolean>((done) => { ended = () => done(true); });
  const made = createEngine({ ...options, cwd: work, kind: "agent" }, io, (e) => {
    if (e.ev === "error") errors.push(e);
    if (e.ev === "done") ended();
  }, { inbound: true });
  if (!made.ok) { rmSync(work, { recursive: true, force: true }); return { ok: false, said: made.error }; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), ms); });
  try {
    made.value.engine.handle({ cmd: "prompt", text: PROBE_ASKED, qid: crypto.randomUUID(), mode: "plan" });
    const answered = await Promise.race([finished, late]);
    if (!answered) return { ok: false, said: tooSlow(ms) };
    return errors.length ? { ok: false, said: plainModelError(errors[0]!.msg, errors[0]!.status) } : { ok: true };
  } finally {
    clearTimeout(timer);
    await made.value.shutdown();
    rmSync(work, { recursive: true, force: true });
  }
}
