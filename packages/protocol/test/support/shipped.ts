import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const transpiler = new Bun.Transpiler({ loader: "ts" });

export function shippedFrom(entry: string): string[] {
  const seen = new Set<string>();
  const walk = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith(".ts")) return;
    for (const { path } of transpiler.scanImports(readFileSync(file, "utf8").replace(/^#!.*/, ""))) if (path.startsWith(".")) walk(resolve(dirname(file), path));
  };
  walk(resolve(entry));
  return [...seen];
}

export const shippedEval = (packages: string): string[] => shippedFrom(join(packages, "cli", "src", "main.ts")).filter((file) => file.startsWith(join(packages, "eval") + "/") || file.startsWith(join(packages, "eval") + "\\"));
