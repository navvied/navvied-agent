import { totalmem } from "node:os";

const SHARE_FOR_SESSIONS = 0.5;
const RESERVED_FOR_ONE_SESSION = 512 * 1024 ** 2;

export const memoryForPrograms = (computer: number, allowed: number | undefined): number => (allowed ? Math.min(computer, allowed) : computer);

export const sessionRoom = (memory: number): number => Math.max(1, Math.floor((memory * SHARE_FOR_SESSIONS) / RESERVED_FOR_ONE_SESSION));

export const roomHere = (): number => sessionRoom(memoryForPrograms(totalmem(), process.constrainedMemory()));
