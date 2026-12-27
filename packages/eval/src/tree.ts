import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { writeAtomically } from "../../engine/src/state-file.ts";

export interface Tree { files: Map<string, Buffer>; dirs: Set<string>; links: Set<string> }

const slashed = (path: string): string => path.replace(/\\/g, "/");
const kindAt = (path: string): ReturnType<typeof lstatSync> | undefined => { try { return lstatSync(path); } catch { return undefined; } };
const namesIn = (dir: string): string[] => { try { return readdirSync(dir); } catch { return []; } };
const contentAt = (path: string): Buffer | undefined => { try { return readFileSync(path); } catch { return undefined; } };

export function treeOf(root: string): Tree {
  const tree: Tree = { files: new Map(), dirs: new Set(), links: new Set() };
  const walk = (dir: string): void => {
    for (const name of namesIn(dir)) {
      const path = join(dir, name), at = slashed(relative(root, path)), kind = kindAt(path), content = kind?.isFile() ? contentAt(path) : undefined;
      if (kind?.isDirectory()) { tree.dirs.add(at); walk(path); } else if (content) tree.files.set(at, content); else if (kind && !kind.isFile()) tree.links.add(at);
    }
  };
  walk(root);
  return tree;
}

function realFolder(root: string, at: string): string {
  let here = root;
  for (const part of at.split("/")) {
    here = join(here, part);
    const kind = kindAt(here);
    if (kind && !kind.isDirectory()) rmSync(here, { force: true });
    if (!kind || !kind.isDirectory()) mkdirSync(here);
  }
  return here;
}

function putBack(root: string, at: string, bytes: Buffer): void {
  const parts = at.split("/"), name = parts.pop()!;
  const folder = parts.length ? realFolder(root, parts.join("/")) : root, path = join(folder, name), kind = kindAt(path);
  if (kind && !kind.isFile()) rmSync(path, { recursive: kind.isDirectory(), force: true });
  writeAtomically(path, bytes, { mode: "kept", durable: false });
}

export function restoreTree(root: string, was: Tree, keeps: (path: string) => boolean): void {
  const now = treeOf(root);
  for (const at of [...now.files.keys(), ...now.links]) if (!was.files.has(at) && !was.links.has(at) && !keeps(at)) rmSync(join(root, at), { force: true });
  for (const at of [...now.dirs].sort().reverse()) if (!was.dirs.has(at) && !readdirSync(join(root, at)).length) rmSync(join(root, at), { recursive: true, force: true });
  for (const [at, bytes] of was.files) if (!keeps(at) && !now.files.get(at)?.equals(bytes)) putBack(root, at, bytes);
}

export function changedSince(root: string, was: Tree, skip: (path: string) => boolean = () => false): string[] {
  const now = treeOf(root);
  return [...now.files].filter(([at, bytes]) => !skip(at) && !was.files.get(at)?.equals(bytes)).map(([at]) => at).sort();
}
