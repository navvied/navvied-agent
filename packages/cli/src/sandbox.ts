import { isFlag, lockedChange, optional, readState, shaped, writeAtomically } from "@navvied/engine";
import { DEFAULT_SANDBOX, sandboxAbility, type SandboxSetting } from "@navvied/engine";
import type { SandboxInfo } from "@navvied/protocol";
import type { ConfigFile } from "./config.ts";

const holdsChoice = shaped({ on: optional(isFlag), network: optional(isFlag) });

export class SandboxState {
  constructor(private readonly file: string) {}
  get(): Partial<SandboxSetting> {
    const { on, network } = readState<Partial<SandboxSetting>>(this.file, holdsChoice) ?? {};
    return { ...(on !== undefined ? { on } : {}), ...(network !== undefined ? { network } : {}) };
  }
  set(change: Partial<SandboxSetting>): void {
    lockedChange(this.file, () => writeAtomically(this.file, JSON.stringify({ version: 1, ...this.get(), ...change })));
  }
}

export function sandboxSetting(state: SandboxState, config: ConfigFile["sandbox"]): SandboxSetting {
  const base: Partial<SandboxSetting> = config === "off" ? { on: false } : config === "on" ? { on: true } : config && typeof config === "object" && config.network !== undefined ? { network: config.network } : {};
  return { ...DEFAULT_SANDBOX, ...base, ...state.get() };
}

export function sandboxInfo(setting: SandboxSetting, platform: NodeJS.Platform = process.platform): SandboxInfo {
  const a = sandboxAbility(platform);
  return { on: setting.on, network: setting.network, how: a.how, ...(a.why ? { why: a.why } : {}) };
}
