import { statSync } from "node:fs";
import { NOT_TRUSTED_SAID, TRUSTED_SAID } from "@navvied/protocol/trust-words";
import { resolve } from "node:path";
import type { Options } from "../args.ts";
import type { IO } from "../io.ts";
import { TOOL_SHELL, TRUSTED_BY_YOU_ONLY, projectTrustFor } from "../project-trust.ts";
import { EXIT } from "./run.ts";

const isFolder = (path: string): boolean => { try { return statSync(path).isDirectory(); } catch { return false; } };

export async function trustCommand(folder: string | undefined, options: Options, io: IO): Promise<number> {
  if (io.env[TOOL_SHELL]) { io.stderr.write(`error: ${TRUSTED_BY_YOU_ONLY}\n`); return EXIT.failed; }
  const at = resolve(options.cwd ?? process.cwd(), folder?.trim() || ".");
  if (!isFolder(at)) { io.stderr.write(`error: "${at}" is not a directory\n`); return EXIT.usage; }
  const trust = options.off !== true;
  projectTrustFor(io.env).trustFolder(at, trust);
  io.stdout.write(`${trust ? TRUSTED_SAID : NOT_TRUSTED_SAID}\n`);
  return EXIT.ok;
}
