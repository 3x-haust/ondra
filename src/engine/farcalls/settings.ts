import type { AppCall } from "../farApp";
import { runNow, stopRun } from "../farRuns";

export const settingCalls: Record<string, AppCall> = {
  run: (_p, id: string) => runNow(String(id)),
  runStop: (_p, id: string) => stopRun(String(id)),
};
