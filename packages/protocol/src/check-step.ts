import type { EngineEvent } from "./types.ts";

export const CHECK_STEP_ID = "check_";

export const isCheckStep = (e: EngineEvent): boolean => e.ev === "tool" && e.check === true;
export const startsAnswerAgain = (e: EngineEvent): boolean => e.ev === "tool" && e.status === "running" && !isCheckStep(e);
export const isModelStep = (e: EngineEvent): boolean => e.ev === "tool" && !isCheckStep(e);
