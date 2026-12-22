import { ACCOUNT_REMOVAL_NOTE, DEVICES_HEADING, NO_DEVICES, REMOVAL_NOTE, couldNotRemove, deviceName, deviceSaid, removalQuestion } from "@navvied/protocol";
import type { KnownDevice } from "./device-list.ts";
import type { IO } from "./io.ts";
import { paint } from "./render.ts";

const newestFirst = (a: KnownDevice, b: KnownDevice): number => (b.used ?? b.added ?? 0) - (a.used ?? a.added ?? 0);

export interface DeviceBook { list(): Promise<KnownDevice[]>; remove(id: string): Promise<boolean> }

export async function showDevices(io: IO, book: DeviceBook, say: (text: string) => void): Promise<void> {
  const devices = (await book.list()).sort(newestFirst);
  if (!devices.length) { say(NO_DEVICES); return; }
  const note = devices.some((d) => d.via === "account") ? [ACCOUNT_REMOVAL_NOTE] : [];
  const rows = devices.map((d) => ({ label: deviceName(d), hint: deviceSaid(d) }));
  if (!io.choose) { say([...rows.map((r) => `${r.label}  ${r.hint}`), ...note].join("\n")); return; }
  const heading = [paint(io.color, "cyan", paint(io.color, "bold", DEVICES_HEADING)), ...note.map((line) => paint(io.color, "dim", line))];
  const picked = await io.choose(DEVICES_HEADING, rows, 0, { heading });
  const device = typeof picked === "number" ? devices[picked] : undefined;
  if (!device) return;
  if (device.via === "account") { say(ACCOUNT_REMOVAL_NOTE); return; }
  const sure = await io.choose(removalQuestion(deviceName(device)), [{ label: "Remove", hint: REMOVAL_NOTE }, { label: "No" }], 1, { heading });
  if (sure === 0 && !(await book.remove(device.id))) say(couldNotRemove(deviceName(device)));
}
