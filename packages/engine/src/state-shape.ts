export type Check = (value: unknown) => boolean;
type Saved = Record<string, unknown>;

export const isSaved = (value: unknown): value is Saved => typeof value === "object" && value !== null && !Array.isArray(value);
export const isText: Check = (value) => typeof value === "string";
export const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
export const isFlag: Check = (value) => typeof value === "boolean";

export const oneOf = (...allowed: readonly unknown[]): Check => (value) => allowed.includes(value);
export const optional = (check: Check): Check => (value) => value === undefined || check(value);
export const listOf = (check: Check): Check => (value) => Array.isArray(value) && value.every(check);
export const mapOf = (check: Check): Check => (value) => isSaved(value) && Object.values(value).every(check);
export const shaped = (fields: Readonly<Record<string, Check>>): Check => (value) => isSaved(value) && Object.entries(fields).every(([name, check]) => check(value[name]));
