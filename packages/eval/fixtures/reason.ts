export const REASON_CHARS = 600;

export const oneLine = (text: string): string => text.split("\n").map((l) => l.trim()).filter(Boolean).join(" | ").slice(-REASON_CHARS);
