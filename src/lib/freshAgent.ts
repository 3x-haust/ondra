import type { AgentSettings } from "../state/types";

export const AGENT_NAME = "메타몽";
export const freshAgent = (): AgentSettings => ({ on: false, name: AGENT_NAME });
