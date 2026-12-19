import type { Command, EngineEvent } from "@navvied/protocol";
import { askEngine } from "./ask-engine.ts";
import type { TaskDesk } from "./schedule-run.ts";
import type { ScheduleStore } from "./schedules.ts";

const OF_A_DEVICE = "A task a device asked for is started only by the engine that heard the device.";

export function engineDesk(env: Record<string, string | undefined>, store: ScheduleStore): TaskDesk {
  const asked = async (command: Command): Promise<true | string> => {
    try {
      return await askEngine(env, command, (e) => (e.ev === "schedule.answer" ? e.msg ?? true : undefined));
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  return {
    store,
    ask: async (job, origins) => (origins?.length ? OF_A_DEVICE : asked({ cmd: "schedule.run", id: job.id })),
    askToStop: (id) => asked({ cmd: "schedule.cancel", id }),
  };
}
