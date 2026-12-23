import { JOIN_FAILED_UNKNOWN, RELAY_REPLACED_SAID, SIGNED_OUT_SAID, joinFailedSaid, linkedDeviceName } from "@navvied/protocol";
import { AccountError } from "./account-client.ts";
import { readAccount, signInReplacing, type Account } from "./account.ts";
import type { A2aRelay } from "./a2a-relay.ts";
import type { Hub } from "./commands/hub.ts";
import { relayUrlFor } from "./computer.ts";
import type { DeviceDirectory } from "./device-list.ts";
import type { DeviceStore } from "./devices.ts";
import type { IO } from "./io.ts";
import type { Decision } from "./pairing.ts";
import { RelayHost } from "./relay-host.ts";
import { whyOf } from "./why.ts";

const RELAY_ASK_WAIT_MS = 120_000;

export interface RelayPlaces { keyFile: string; accountFile: string }

export function createRelayOwner(hub: Hub, store: DeviceStore, directory: DeviceDirectory, io: IO, site: string, places: RelayPlaces, inCloud: () => boolean, a2a: () => A2aRelay | undefined, waitMs = RELAY_ASK_WAIT_MS) {
  let host: RelayHost | undefined;
  const log = (line: string): void => { io.stderr.write(`${line}\n`); };
  const joinFailed = (error: unknown): void => {
    log(joinFailedSaid(whyOf(error)));
    hub.notify("join-failed", joinFailedSaid(error instanceof AccountError ? error.message : JOIN_FAILED_UNKNOWN));
  };
  const startFailed = (error: unknown): void => { log(`navvied relay: the link to the relay could not be started: ${whyOf(error)}`); };
  const stopped = new AbortController();

  const ask = (q: { id: string; origin: string; code: string }, withdrawn: AbortSignal): Promise<Decision> =>
    hub.askAboutDevice({ origin: q.origin, code: q.code }, AbortSignal.any([withdrawn, stopped.signal, AbortSignal.timeout(waitMs)]));

  const relay = (): RelayHost =>
    (host ??= new RelayHost({
      url: io.env.NAVVIED_RELAY_URL ?? relayUrlFor(readAccount(places.accountFile)?.server ?? site), site, hub, store, keyFile: places.keyFile, send: io.fetch, ask, a2a, devices: directory,
      replaced: () => hub.notify("replaced", RELAY_REPLACED_SAID),
      signedOut: (ended) => {
        const newer = signInReplacing(places.accountFile, ended);
        if (newer) void joinOrReport(newer);
        else hub.notify("signed-out", SIGNED_OUT_SAID);
      },
      warned: (_kind, said) => { log(said); hub.notify("warning", said); },
      accountMemory: () => hub.accountMemoryChanged(),
      log,
    }));

  const join = async (account: Account): Promise<void> => {
    await relay().join(account);
    hub.noticeOver("join-failed");
  };

  const joinOrReport = async (account: Account): Promise<void> => {
    try { await join(account); }
    catch (error) { joinFailed(error); await relay().start().catch(startFailed); }
  };

  const signedIn = inCloud() ? undefined : readAccount(places.accountFile);
  if (signedIn) void joinOrReport(signedIn);
  else if (store.list().some((d) => d.kind === "relay")) void relay().start().catch(startFailed);

  return {
    join: joinOrReport,
    leave(): void {
      hub.noticeOver("join-failed");
      host?.leave();
    },
    async pair(label?: string) {
      return relay().pair(label ?? linkedDeviceName(store.list().filter((d) => d.kind === "relay").length + 1));
    },
    a2aChanged() { host?.a2aChanged(); },
    stop() {
      stopped.abort();
      host?.stop();
    },
  };
}
