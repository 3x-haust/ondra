import type { Settings, Task } from "../state/types";

export interface Reach {
  device: string;
  watch: ReadonlySet<string>;
  sessions?: boolean;
  agent?: boolean;
  hub?: boolean;
  spaces?: ReadonlySet<string>;
}

type ById = (id: string) => Task | undefined;

function rootOf(t: Task, byId: ById): Task {
  let x: Task = t;
  for (let i = 0; x.parentId && i < 20; i++) x = byId(x.parentId) ?? x;
  return x;
}

export const spaceAllowed = (spaces: ReadonlySet<string> | undefined, space: string) => !spaces || spaces.has(space);

export function mayReach(r: Reach, t: Task | undefined, byId: ById): boolean {
  if (!t || t.host) return false;
  const root = rootOf(t, byId);
  if (root.host || !spaceAllowed(r.spaces, root.space) || !spaceAllowed(r.spaces, t.space)) return false;
  return (!!r.hub && !!root.agent) || (!!root.project && r.watch.has(root.project)) || (!!r.device && root.from?.device === r.device) || (!!r.sessions && !root.answer && (!root.agent || !!r.agent));
}

export const JOB_CALLS = [
  "tell",
  "stopTask",
  "resumeTask",
  "startTask",
  "mergeTask",
  "discardTask",
  "closeWorktree",
  "archiveTask",
  "removeTask",
  "renameTask",
  "duplicateTask",
  "editTurn",
  "steerQueued",
  "dropQueued",
  "editQueued",
  "moveQueued",
  "setTaskModel",
  "setTaskPermission",
  "finishTask",
  "pauseTask",
  "togglePin",
  "setPriority",
  "setWeight",
  "setTaskAccount",
  "askMerge",
  "passPrNote",
] as const;
export type JobCall = (typeof JOB_CALLS)[number];
const jobCalls = new Set<string>(JOB_CALLS);

export function checkCall(r: Reach, fn: string, args: unknown[], byId: ById): unknown[] {
  if (!jobCalls.has(fn)) throw new Error(`unknown: ${fn}`);
  const id = args[0];
  if (typeof id !== "string" || !mayReach(r, byId(id), byId)) throw new Error("그 작업은 쓸 수 없어요");
  if (fn === "tell") {
    const o = (args[2] ?? {}) as { now?: unknown; shown?: unknown; by?: unknown };
    return [id, String(args[1] ?? ""), { now: o.now === true, ...(typeof o.shown === "string" ? { shown: o.shown } : {}), ...(o.by === "main" ? { by: "main" } : {}) }];
  }
  if (fn === "askMerge") return [id];
  if (fn === "passPrNote" && (typeof args[1] !== "string" || !Array.isArray(args[2]))) throw new Error("bad request");
  return args;
}

export const jobsFrom = (tasks: readonly Task[], device: string) => tasks.filter((t) => !t.parentId && !t.archived && t.from?.device === device);

type Hosts = Pick<Settings, "hosts" | "hostProjects" | "computers">;

export function withoutHost(s: Hosts, id: string): Required<Hosts> {
  return {
    hosts: (s.hosts ?? []).filter((h) => h.id !== id),
    hostProjects: (s.hostProjects ?? []).filter((p) => p.host !== id),
    computers: Object.fromEntries(Object.entries(s.computers ?? {}).filter(([space, c]) => c.host !== id && !space.startsWith(`h:${id}:`))),
  };
}

export function linkPlan<P extends { id: string }>(
  list: readonly P[],
  linked: readonly { id: string }[],
  hidden: readonly string[] | undefined,
  spaceFor: (p: P) => string | undefined,
): { gone: string[]; add: P[] } {
  const off = new Set(hidden ?? []);
  const gone = linked.filter((l) => off.has(l.id) || !list.some((p) => p.id === l.id)).map((l) => l.id);
  const add = list.filter((p) => !off.has(p.id) && !linked.some((l) => l.id === p.id) && !!spaceFor(p));
  return { gone, add };
}

export const byeWait = (tries: number) => Math.min(30 * 60_000, 30_000 * 2 ** Math.min(tries, 6));
export const BYE_GIVE_UP = 30 * 24 * 3600_000;
