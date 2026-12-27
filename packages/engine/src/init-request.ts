import { INSTRUCTION_FILE } from "./instructions.ts";

export const INIT_REQUEST = [
  `Read this project and write ${INSTRUCTION_FILE} at its root, for any agent or person who works on it next.`,
  "Say what the project is, how to install, build, test and run it (the exact commands), how the code is laid out, and the conventions to follow.",
  "Use only what the project itself shows: its files, scripts, configuration and any instructions already written for agents. Keep it short and factual.",
  `If ${INSTRUCTION_FILE} exists, improve it and keep what people wrote there.`,
].join(" ");

export const INIT_NEEDS_A_PROJECT = `A chat has no project folder. Start a conversation in a folder to write ${INSTRUCTION_FILE}.`;
