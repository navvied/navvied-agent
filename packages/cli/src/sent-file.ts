import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { safeName } from "@navvied/engine";

const OWN_NAME_BYTES = 4;

export function keepSentFile(folder: string, name: string, data: Buffer): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `${randomBytes(OWN_NAME_BYTES).toString("hex")}-${safeName(name)}`);
  writeFileSync(path, data, { mode: 0o600, flag: "wx" });
  return path;
}
