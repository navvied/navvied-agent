import { computerIdOf, exportIdentity, importIdentity, newIdentity, type Identity } from "@navvied/protocol";
import { lockedChange, writeAtomically } from "@navvied/engine";
import { readFileSync } from "node:fs";

export interface ComputerIdentity extends Identity { id: string }

interface Saved { id: string; key: string }

function readSaved(path: string): Saved | undefined {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return undefined;
    throw new Error(`${path} cannot be read, so this computer's key is not available`);
  }
  try {
    const { id, key } = JSON.parse(text) as Partial<Saved>;
    if (typeof id === "string" && typeof key === "string") return { id, key };
  } catch { throw new Error(`${path} is damaged: this computer's key cannot be read`); }
  throw new Error(`${path} is damaged: this computer's key cannot be read`);
}

export const savedComputerId = (path: string): string | undefined => {
  try { return readSaved(path)?.id; } catch { return undefined; }
};

async function made(): Promise<Saved> {
  const identity = await newIdentity(true);
  return { id: await computerIdOf(identity.publicKey), key: await exportIdentity(identity) };
}

const keepFirst = (path: string, mine: Saved): Saved =>
  lockedChange(path, () => {
    const theirs = readSaved(path);
    if (theirs) return theirs;
    writeAtomically(path, `${JSON.stringify(mine)}\n`);
    return mine;
  });

export async function computerIdentity(path: string): Promise<ComputerIdentity> {
  const saved = readSaved(path) ?? keepFirst(path, await made());
  return { ...(await importIdentity(saved.key)), id: saved.id };
}
