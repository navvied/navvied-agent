import { expect } from "bun:test";

export interface Told { saved?: string; refused?: string; words?: string }

export const TELLING_WRITER = `const told: string[] = [];
const tell = (change: string, save: () => string | undefined): void => {
  const refused = save();
  told.push(JSON.stringify(refused === undefined ? { saved: change } : { refused: change, words: refused }));
};
process.on("exit", () => { process.stdout.write(told.join("\\n")); });
`;

export async function writersTold(script: string, argsOf: (writer: number) => string[], writers: number): Promise<Told[]> {
  const runs = Array.from({ length: writers }, (_, w) => Bun.spawn([process.execPath, script, ...argsOf(w)], { stdout: "pipe", stderr: "pipe", env: process.env }));
  return (await Promise.all(runs.map(async (run) => {
    const [out, err, code] = await Promise.all([new Response(run.stdout).text(), new Response(run.stderr).text(), run.exited]);
    expect(code, err).toBe(0);
    return out.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Told);
  }))).flat();
}

export function expectSavingContract(told: Told[], kept: string[], asked: number, refusedWith: string): void {
  const saved = told.flatMap((t) => (t.saved ? [t.saved] : [])), refused = told.filter((t) => t.refused);
  expect(saved.length + refused.length).toBe(asked);
  expect([...kept].sort()).toEqual([...saved].sort());
  expect(refused.filter((t) => t.words !== refusedWith)).toEqual([]);
}
