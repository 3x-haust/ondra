import { deviceSpace, ownDevices } from "../state/devices";
import { isPartCall, type PartCall } from "../state/partCalls";
import { projectById, state } from "../state/store";
import type { ResultEntry, Task } from "../state/types";
import { sessionsIn } from "./importer";
import { placeOf } from "./memory";
import { routineById } from "./routines";
import { expand } from "./rpc";

export interface Part {
  spaces: ReadonlySet<string>;
  sees: (t: Task) => boolean;
}
type Where = string | undefined;
type Rule = (part: Part, ...args: never[]) => Where[] | boolean;

const first: Rule = (_p, space: string) => [space];
const free: Rule = () => true;
const projectAt = (id: unknown): Where => (typeof id === "string" ? projectById(id)?.space : undefined);
const jobOk = (p: Part, id: unknown) => {
  const x = state.tasks.find((y) => y.id === id);
  return !!x && p.sees(x);
};
const job: Rule = (p, id: string) => jobOk(p, id);
const memory: Rule = (_p, id: string) => {
  const m = state.memory.find((x) => x.id === id);
  return [m && placeOf(m)];
};
const routine: Rule = (_p, id: string) => [routineById(id)?.space];
const scope: Rule = (p, at: string) => (typeof at !== "string" ? false : at.startsWith("task:") ? jobOk(p, at.slice(5)) : [at.slice(5).split("~")[0]]);
const deviceOk = (p: Part, id: unknown) => {
  const d = ownDevices().find((x) => x.id === id);
  return !!d && deviceShown(p.spaces, d);
};
export const deviceShown = (spaces: ReadonlySet<string> | undefined, d: Parameters<typeof deviceSpace>[0]) => {
  const at = deviceSpace(d);
  return !spaces || !at || spaces.has(at);
};

const RULES: Record<PartCall, Rule> = {
  dirs: free,
  makeDir: free,
  addProject: first,
  renameProject: (_p, id: string) => [projectAt(id)],
  removeProject: (_p, id: string) => [projectAt(id)],
  orderProjects: (_p, space: string, ids: string[]) => Array.isArray(ids) && [space, ...ids.map(projectAt)],
  fileJob: (p, id: string, project: string) => jobOk(p, id) && [projectAt(project)],
  pickAccount: first,
  pickModel: first,
  removeResults: (_p, ids: string[]) => Array.isArray(ids) && ids.map((id) => state.results?.find((r) => r.id === id)?.space),
  restoreResults: (_p, list: ResultEntry[]) => Array.isArray(list) && list.map((r) => r?.space),
  pinResult: (_p, id: string) => [state.results?.find((r) => r.id === id)?.space],
  addMemory: (_p, _words: string, at: string, o?: { space?: string; project?: string }) =>
    at === "space" ? [o?.space] : at === "project" ? [o?.space, state.projects?.find((x) => !x.host && x.space === o?.space && expand(x.folder) === expand(String(o?.project ?? "")))?.space] : false,
  removeMemory: memory,
  updateMemory: memory,
  setMemory: memory,
  retireMemory: memory,
  restoreMemory: memory,
  tidyMemory: first,
  absorbNotes: first,
  memoryFiles: first,
  saveRoutine: routine,
  removeRoutine: routine,
  runRoutine: routine,
  snoozeAlarm: routine,
  askBtw: scope,
  sendSide: scope,
  stopSide: scope,
  clearSide: scope,
  continueInSide: scope,
  suggest: (_p, space: string, project?: string) => [space, ...(project ? [projectAt(project)] : [])],
  sessions: (_p, space: string, project?: string) => [space, ...(project ? [projectAt(project)] : [])],
  continueSession: (_p, space: string, path: string) =>
    [undefined, ...(state.projects ?? []).filter((x) => !x.host && x.space === space).map((x) => x.id)].some((id) => sessionsIn(space, id, 1000).some((s) => s.path === path)) && [space],
  context: (p, agent: string) => (typeof agent !== "string" ? false : agent.startsWith("t:") ? jobOk(p, agent.slice(2)) : [agent.replace(/^captain:/, "").split("~")[0]]),
  ciChecks: job,
  ciRun: job,
  ciRuns: job,
  notes: (_p, id: string) => [projectAt(id)],
  prList: first,
  prView: first,
  prReview: first,
  prReply: first,
  prMerge: first,
  runView: first,
  runLog: first,
  portOpen: free,
  browserPort: job,
  browserHold: (p, id: string, on: boolean) => on !== true || jobOk(p, id),
  browserShare: job,
  devices: free,
  device: (p, op: string, id: string, space?: string | null) => deviceOk(p, id) && (op !== "space" || space == null || [space]),
  deviceRecording: free,
  deviceStream: (p, _id: number, device: string) => deviceOk(p, device),
  deviceStreamStop: free,
  deviceStreamPoke: free,
  deviceReveal: free,
  androidSdk: free,
};

export function partMay(part: Part, fn: string, args: unknown[]): boolean {
  if (!isPartCall(fn)) return false;
  const at = (RULES[fn] as (p: Part, ...a: unknown[]) => Where[] | boolean)(part, ...args);
  return at === true || (Array.isArray(at) && at.length > 0 && at.every((s) => !!s && part.spaces.has(s)));
}
