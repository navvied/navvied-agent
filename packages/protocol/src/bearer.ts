export const bearerOf = (authorization: string | null | undefined): string => (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
