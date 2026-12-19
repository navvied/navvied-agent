import { AccountError, awaitDevice, fetchModels, signOut, type DeviceRequest } from "./account-client.ts";
import { whyOf } from "./why.ts";
import { clearAccount, forgetHostedModels, writeAccount, writeHostedModels, type Account, type HostedModels } from "./account.ts";

export interface AccountPaths {
  account: string;
  models: string;
  onSignedIn?(account: Account): Promise<void>;
  onSignOut?(account: Account): Promise<void>;
  log?(line: string): void;
}

export const pause = (ms: number, signal: AbortSignal): Promise<void> => new Promise((done) => { const t = setTimeout(done, ms); signal.addEventListener("abort", () => { clearTimeout(t); done(); }, { once: true }); });

export type Approval = { state: "approved"; account: Account; listing: HostedModels } | { state: "denied" | "expired" | "stopped" } | AccountError;

const RECONNECT_AFTER_MS = [1_000, 2_000, 5_000, 10_000];
const MOST_LOST_CONNECTIONS = 8;

export async function awaitApproval(send: typeof fetch, server: string, request: DeviceRequest, paths: AccountPaths, signal: AbortSignal, wait: typeof pause = pause): Promise<Approval> {
  const waiting = AbortSignal.any([signal, AbortSignal.timeout(request.expiresIn * 1000)]);
  const over = (): Approval => ({ state: signal.aborted ? "stopped" : "expired" });
  try {
    for (let lost = 0; !waiting.aborted;) {
      const told = await awaitDevice(send, server, request.deviceCode, waiting);
      if (waiting.aborted) break;
      if (told.state === "lost") {
        if (++lost > MOST_LOST_CONNECTIONS) return new AccountError("The connection to the server kept closing. Try again in a moment.");
        await wait(RECONNECT_AFTER_MS[Math.min(lost, RECONNECT_AFTER_MS.length) - 1]!, waiting);
        continue;
      }
      if (told.state !== "approved") return { state: told.state };
      const listing = await fetchModels(send, told.account);
      writeAccount(paths.account, told.account);
      writeHostedModels(paths.models, listing);
      await paths.onSignedIn?.(told.account);
      return { state: "approved", account: told.account, listing };
    }
    return over();
  } catch (e) {
    if (waiting.aborted) return over();
    return e instanceof AccountError ? e : new AccountError("Something went wrong. Try again in a moment.");
  }
}

export async function leaveAccount(send: typeof fetch, account: Account, paths: AccountPaths): Promise<void> {
  await paths.onSignOut?.(account);
  await signOut(send, account).catch((error: unknown) => (paths.log ?? ((line) => { process.stderr.write(`${line}\n`); }))(`navvied: the server was not told of the sign-out: ${whyOf(error)}`));
  clearAccount(paths.account);
  forgetHostedModels(paths.models);
}
