import { updateConfig } from "./config.ts";
import { ACCENTS, isThemeName, parseAccent, resolveTheme, setTheme, THEMES, type Theme } from "./theme.ts";

export interface LookChange { theme?: string; accent?: string }

export const lookRefusal = (change: LookChange, now: Theme): string | undefined => {
  if (change.theme !== undefined && !isThemeName(change.theme))
    return `Themes: ${Object.entries(THEMES).map(([n, t]) => `${n} (${t.hint})`).join(", ")}.\nNow using ${now.name}. Type /theme <name> to switch.`;
  if (change.accent !== undefined && change.accent !== "reset" && !parseAccent(change.accent))
    return `Accents: ${Object.keys(ACCENTS).join(", ")}, or a #rrggbb colour.\nNow using ${now.accent}. Type /accent <name>, or /accent reset to go back to the theme's own.`;
  return undefined;
};

export const saveLook = (configFile: string, env: Record<string, string | undefined>, change: LookChange): { ok: true; theme: Theme } | { ok: false; error: string } => {
  const patch: { theme?: string; accent?: string } = {};
  if (change.theme !== undefined) patch.theme = change.theme;
  if (change.accent !== undefined) patch.accent = change.accent === "reset" ? undefined : parseAccent(change.accent);
  const saved = updateConfig(configFile, patch);
  if (!saved.ok) return { ok: false, error: saved.error };
  const theme = resolveTheme(saved.value, env);
  setTheme(theme);
  return { ok: true, theme };
};
