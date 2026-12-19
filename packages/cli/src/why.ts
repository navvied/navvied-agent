export const whyOf = (error: unknown): string => (error instanceof Error ? error.message : "unknown error");
