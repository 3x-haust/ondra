import { mirroredDecisions } from "../state/mirror";
import { allTasks, isAgentChat, setState, state, taskById } from "../state/store";
import type { Decision, Task } from "../state/types";
import { askHost } from "./hosts";

type JobAgent = NonNullable<Task["agent"]>;
export const AGENT_JOB_KEYS = ["room", "quiet", "shots", "flat", "checklist", "thread", "threadIn", "threadClosed", "head", "folded"] as const;

const pending = new Map<string, Partial<JobAgent>>();

export function jobAgent(t: Task | undefined): Task["agent"] {
  if (!t?.agent) return t?.agent;
  const mine = t.host ? pending.get(t.id) : undefined;
  if (!mine) return t.agent;
  if (Object.entries(mine).every(([k, v]) => t.agent![k as keyof JobAgent] === v)) {
    pending.delete(t.id);
    return t.agent;
  }
  return { ...t.agent, ...mine };
}

export function setJobAgent(id: string, patch: Partial<JobAgent>) {
  const t = taskById(id);
  if (!t) return;
  if (!t.host) return void setState("tasks", (x) => x.id === id, "agent", (a) => ({ ...(a ?? {}), ...patch }));
  pending.set(id, { ...pending.get(id), ...patch });
  void askHost(t.host, "agentJob", [id, Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v ?? null]))]).catch(() => {});
}

export const agentTasks = (): Task[] => allTasks().filter((t) => !!t.agent);

export const jobDecisions = (): Decision[] => [...state.decisions, ...mirroredDecisions().filter((d) => !d.taskId.startsWith("main:") || isAgentChat(d.taskId.slice(5)))];
export const decisionById = (id: string) => jobDecisions().find((d) => d.id === id);
