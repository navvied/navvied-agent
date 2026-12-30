import { tmpdir } from "node:os";

const FOLDER_NAMED_TIMES = 2;
export const NAMES_ROOM = FOLDER_NAMED_TIMES * tmpdir().length + process.platform.length;
export const NOT_SMALL_CHARS = 13_263;
export const NOT_SMALL_TOOLS = 26;
