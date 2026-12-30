import { tmpdir } from "node:os";

const FOLDER_NAMED_TIMES = 2;
export const PATH_ROOM = FOLDER_NAMED_TIMES * tmpdir().length;
export const NOT_SMALL_CHARS = 13_268;
export const NOT_SMALL_TOOLS = 26;
