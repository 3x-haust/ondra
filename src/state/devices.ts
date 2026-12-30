import { untrack } from "solid-js";
import { createStore, reconcile, unwrap } from "solid-js/store";
import { devicesList, type Device } from "../lib/native";
import { setState, state, taskById } from "./store";
import type { Entry, SpaceId, Task } from "./types";
import { hostSpaceId, splitSpaceId } from "./mirror";

const [store, setStore] = createStore<{ list: Device[] }>({ list: [] });
const all = () => store.list;
export const ownDevices = () => all();

export interface FarDevices { list: Device[]; spaces: Record<string, string>; used: Record<string, string> }
const [far, setFar] = createStore<Record<string, FarDevices>>({});
let lookFar: (host: string) => Promise<void> = async () => {};
export const onLookFar = (f: (host: string) => Promise<void>) => void (lookFar = f);
export const rawDevice = (d: Device) => splitSpaceId(d.id)?.id ?? d.id;
const hereIds = (host: string, m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([id, v]) => [hostSpaceId(host, id), v]));
export function putFarDevices(host: string, r: FarDevices) {
  const next = {
    list: r.list.map((d) => ({ ...d, id: hostSpaceId(host, d.id), host })),
    spaces: Object.fromEntries(Object.entries(hereIds(host, r.spaces)).map(([id, s]) => [id, hostSpaceId(host, s)])),
    used: hereIds(host, r.used),
  };
  if (far[host]) setFar(host, reconcile(next, { key: "id" }));
  else setFar(host, next);
}

function madeBy(d: Device): Task | undefined {
  for (const m of `${d.name} ${d.id}`.matchAll(/\bt[a-z0-9]{10,14}\b/g)) {
    const t = taskById(m[0]);
    if (t) return t;
  }
  return undefined;
}
const jobsOwn = (d: Device) => /^ondra-/.test(d.name) || /^ondra-/.test(d.id);

export function deviceSpace(d: Device): SpaceId | undefined {
  if (d.host) return far[d.host]?.spaces[d.id];
  const job = madeBy(d);
  if (job) return job.space;
  return state.spaces.find((s) => s.devices?.includes(d.id))?.id;
}

const listIn = (space: SpaceId) => {
  const host = splitSpaceId(space)?.host;
  return host ? (far[host]?.list ?? []) : all();
};
export const devicesIn = (space: SpaceId) => listIn(space).filter((d) => (deviceSpace(d) ?? space) === space);
export const devices = () => devicesIn(state.space);
export const bootedDevices = () => devices().filter((d) => d.booted);

export function setDeviceSpace(d: Device, space: SpaceId | undefined) {
  setState("spaces", (list) => list.map((s) => ({ ...s, devices: [...(s.devices ?? []).filter((x) => x !== d.id), ...(s.id === space ? [d.id] : [])] })));
}

export function allowedDevices(space: SpaceId, jobId?: string): string[] {
  const out = new Set<string>();
  for (const d of devicesIn(space)) {
    const job = madeBy(d);
    if (job && jobsOwn(d) && job.id !== jobId) continue;
    for (const k of [d.id, d.name, d.serial]) if (k) out.add(k);
  }
  return [...out];
}

function claim() {
  for (const d of all()) {
    if (deviceSpace(d)) continue;
    const job = lastUser(d, state.tasks);
    if (job) setDeviceSpace(d, job.space);
  }
}

const farHere = () => splitSpaceId(state.space)?.host;
export function lookDevices(): Promise<void> {
  const host = farHere();
  return host ? lookFar(host) : refreshDevices();
}

let timer: ReturnType<typeof setInterval> | undefined;
let farAt = 0;
let busy: Promise<void> | null = null;
let last = 0;
export function refreshDevices(): Promise<void> {
  last = Date.now();
  busy ??= devicesList()
    .then((next) => {
      if (!next) return;
      setStore("list", reconcile(next, { key: "id" }));
      claim();
    })
    .catch(() => {})
    .finally(() => (busy = null));
  return busy;
}

export function watchDevices(hubOpen: () => boolean) {
  if (timer) return;
  const every = () => (hubOpen() ? 4_000 : all().some((d) => d.booted) ? 15_000 : 45_000);
  void refreshDevices();
  timer = setInterval(() => {
    if (document.hidden) return;
    if (Date.now() - last >= every()) void refreshDevices();
    const host = farHere();
    if (host && hubOpen() && Date.now() - farAt >= 4_000) (farAt = Date.now()), void lookFar(host);
  }, 2_000);
  document.addEventListener("visibilitychange", () => !document.hidden && void refreshDevices());
}

const says = (e: Entry, keys: string[]) =>
  e.kind === "tool" && (e.tool.kind === "bash" || e.tool.kind === "desktop" || e.tool.kind === "test" || e.tool.kind === "other") && keys.some((k) => (e.tool.detail ?? "").includes(k) || (e.tool.target ?? "").includes(k));
const seen = new WeakMap<Entry[], Map<string, { first?: string; last?: string; hit: boolean }>>();
function mentions(t: Task, keys: string[]): boolean {
  const es = t.entries;
  const n = es.length;
  const first = es[0]?.id;
  const last = es[n - 1]?.id;
  return untrack(() => {
    const raw = unwrap(es);
    let byKey = seen.get(raw);
    if (!byKey) seen.set(raw, (byKey = new Map()));
    const key = keys.join("\n");
    const was = byKey.get(key);
    if (was && was.first === first && was.last === last) return was.hit;
    let from = 0;
    if (was && was.first === first && !was.hit) {
      for (let i = n - 1; i >= 0; i--) if (es[i].id === was.last) (from = i + 1), (i = -1);
    } else if (was?.hit && was.first === first) from = n;
    let hit = !!(was?.hit && was.first === first);
    for (let i = from; i < n && !hit; i++) hit = says(es[i], keys);
    byKey.set(key, { first, last, hit });
    return hit;
  });
}

function lastUser(d: Device, tasks: Task[]): Task | undefined {
  const keys = [d.id, d.serial, d.name].filter((k): k is string => !!k && k.length > 3);
  const hits = tasks.filter((t) => mentions(t, keys));
  return hits.find((t) => t.status === "running") ?? hits.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0))[0];
}

export function runningUser(d: Device): Task | undefined {
  const made = madeBy(d);
  const job = made && jobsOwn(d) ? (taskById(made.parentId ?? "") ?? made) : lastUser(d, state.tasks);
  return job?.status === "running" ? job : undefined;
}

export function usedBy(d: Device): Task | undefined {
  if (d.host) {
    const job = taskById(far[d.host]?.used[d.id] ?? "");
    return job?.space === state.space ? job : undefined;
  }
  const made = madeBy(d);
  if (made && made.space !== state.space) return undefined;
  if (made && jobsOwn(d)) return taskById(made.parentId ?? "") ?? made;
  return lastUser(d, state.tasks.filter((t) => t.space === state.space));
}
