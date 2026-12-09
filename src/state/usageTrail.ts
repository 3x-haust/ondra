import { createStore, reconcile } from "solid-js/store";
import type { Limit } from "../lib/native";
import { service, servicesOf } from "./autoPick";
import type { Account, Task } from "./types";

export const FULL = 95;
const H = 3_600_000;
const KEY = "ondra.usageTrail";
const NEW_WINDOW = 30 * 60_000;

export type Point = [at: number, used: number];
export interface Trail {
  since: number;
  resetsAt?: number;
  points: Point[];
}
export type Trails = Record<string, Trail>;

export const bucketOf = (min: number) => (min <= 300 ? 300 : min >= 10_000 && min <= 10_100 ? 10_080 : Math.round(min / 60) * 60);
export const trailKey = (l: Pick<Limit, "provider" | "window">) => `${service(l.provider)}|${bucketOf(l.window)}`;

export function addTo(prev: Trail | undefined, l: Limit, at: number): Trail {
  const used = Math.round(l.used);
  const t = prev ?? { since: at, points: [] };
  const last = t.points[t.points.length - 1];
  const turned = !!(l.resetsAt && t.resetsAt && l.resetsAt - t.resetsAt > NEW_WINDOW);
  const points = !last || last[1] !== used || turned ? [...t.points, [at, used] as Point] : t.points;
  const cut = at - 2 * bucketOf(l.window) * 60_000;
  let old = -1;
  points.forEach((p, i) => p[0] < cut && (old = i));
  return { since: Math.max(t.since, old >= 0 ? points[old][0] : t.since), ...(l.resetsAt ? { resetsAt: l.resetsAt } : {}), points: old > 0 ? points.slice(old) : points };
}

export function addAll(prev: Trails | undefined, limits: Limit[], at: number): Trails {
  const out = { ...prev };
  for (const l of limits) if (l.window > 0) out[trailKey(l)] = addTo(out[trailKey(l)], l, at);
  return out;
}

export interface Snapshot {
  at: number;
  service: string;
  limits: { window: number; used: number }[];
}
export function fromSnapshots(snaps: Snapshot[]): Trails {
  let out: Trails = {};
  for (const s of [...snaps].sort((a, b) => a.at - b.at)) {
    const provider = s.service;
    out = addAll(out, s.limits.map((l) => ({ provider, window: l.window, used: l.used })), s.at);
  }
  return out;
}

const load = (): Record<string, Trails> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const [trails, setTrails] = createStore<Record<string, Trails>>(typeof localStorage === "undefined" ? {} : load());
export { trails };
const save = () => {
  try {
    localStorage.setItem(KEY, JSON.stringify(trails));
  } catch {
  }
};

export function recordLimits(accountId: string, limits: Limit[], at = Date.now()) {
  setTrails(accountId, reconcile(addAll(trails[accountId], limits, at)));
  save();
}

export function snapshotsOf(a: Pick<Account, "id" | "providers">, tasks: Pick<Task, "accountId" | "entries">[]): Snapshot[] {
  const only = servicesOf(a);
  if (only.length !== 1) return [];
  return tasks
    .filter((x) => x.accountId === a.id)
    .flatMap((x) => x.entries.flatMap((e) => (e.kind === "turn" && e.usage?.limits?.length ? [{ at: e.at, service: only[0], limits: e.usage.limits }] : [])));
}

export function tidyTrails(accounts: Pick<Account, "id" | "providers">[], tasks: Pick<Task, "accountId" | "entries">[]) {
  const keep: Record<string, Trails> = {};
  for (const a of accounts) {
    const own = trails[a.id];
    keep[a.id] = own && Object.keys(own).length ? own : fromSnapshots(snapshotsOf(a, tasks));
  }
  setTrails(reconcile(keep));
  save();
}

export interface PoolAccount {
  id: string;
  used: number;
  resetsAt?: number;
  trail?: Trail;
}
export interface Pool {
  service: string;
  accounts: PoolAccount[];
  cap: number;
  left: number;
  nextReset?: number;
}

export interface Member {
  id: string;
  email?: string;
  windows: Limit[];
  trails?: Trails;
}
export function poolsOf(members: Member[], bucket: number): Pool[] {
  const by = new Map<string, PoolAccount[]>();
  const seen = new Set<string>();
  for (const m of members)
    for (const l of m.windows) {
      if (l.window <= 0 || bucketOf(l.window) !== bucket) continue;
      const s = service(l.provider);
      const who = `${s}|${m.email || m.id}`;
      if (seen.has(who)) continue;
      seen.add(who);
      by.set(s, [...(by.get(s) ?? []), { id: m.id, used: l.used, ...(l.resetsAt ? { resetsAt: l.resetsAt } : {}), ...(m.trails?.[trailKey(l)] ? { trail: m.trails[trailKey(l)] } : {}) }]);
    }
  return [...by].map(([s, accounts]) => {
    const resets = accounts.flatMap((a) => (a.resetsAt ? [a.resetsAt] : []));
    return {
      service: s,
      accounts,
      cap: 100 * accounts.length,
      left: accounts.reduce((n, a) => n + 100 - Math.min(100, a.used), 0),
      ...(resets.length ? { nextReset: Math.min(...resets) } : {}),
    };
  });
}

const usedAt = (t: Trail, at: number) => {
  let v: number | undefined;
  for (const p of t.points) if (p[0] <= at) v = p[1];
  return v;
};

export function burnOf(pool: Pool, at: number, span = 3 * H): number | undefined {
  let spent = 0;
  let cover = 0;
  for (const a of pool.accounts) {
    if (!a.trail) continue;
    const from = Math.max(at - span, a.trail.since);
    cover = Math.max(cover, at - from);
    let prev = usedAt(a.trail, from);
    for (const p of a.trail.points) {
      if (p[0] <= from || p[0] > at) continue;
      if (prev !== undefined && p[1] > prev) spent += p[1] - prev;
      prev = p[1];
    }
  }
  return cover >= 20 * 60_000 ? (spent / cover) * H : undefined;
}

export interface Projection {
  points: Point[];
  marks: Point[];
  empty?: number;
}
export function project(pool: Pool, burn: number, at: number, windowMin: number): Projection {
  const len = windowMin * 60_000;
  const step = len / 168;
  const accs = pool.accounts.map((a) => ({ used: Math.min(100, a.used), reset: a.resetsAt && a.resetsAt > at ? a.resetsAt : undefined }));
  const left = () => accs.reduce((n, a) => n + 100 - a.used, 0);
  const points: Point[] = [[at, left()]];
  const marks: Point[] = [];
  let empty = accs.every((a) => a.used >= FULL) ? at : undefined;
  for (let t = at + step; t <= at + len + 1; t += step) {
    let drain = (burn * step) / H;
    while (drain > 1e-9) {
      const open = accs.filter((a) => a.used < FULL).sort((a, b) => a.used - b.used)[0];
      if (!open) break;
      const take = Math.min(drain, FULL - open.used);
      open.used += take;
      drain -= take;
    }
    for (const a of [...accs].filter((x) => x.reset && x.reset <= t).sort((x, y) => x.reset! - y.reset!)) {
      const r = a.reset!;
      points.push([r, left()]);
      if (a.used > 0.5) marks.push([r, a.used]);
      a.used = 0;
      a.reset = r + len;
      points.push([r, left()]);
    }
    points.push([t, left()]);
    if (empty === undefined && accs.every((a) => a.used >= FULL)) empty = t;
  }
  return { points, marks, ...(empty !== undefined ? { empty } : {}) };
}

export function recorded(pool: Pool, from: number, at: number): Point[] {
  const own = pool.accounts.filter((a) => a.trail);
  const times = [...new Set(own.flatMap((a) => a.trail!.points.map((p) => p[0])).filter((x) => x >= from && x < at))].sort((a, b) => a - b);
  const startAt = Math.max(from, Math.min(...own.map((a) => a.trail!.since), at));
  const leftAt = (x: number) => pool.accounts.reduce((n, a) => n + 100 - Math.min(100, (a.trail ? usedAt(a.trail, x) ?? a.trail.points[0]?.[1] : undefined) ?? a.used), 0);
  const out: Point[] = [];
  for (const x of [startAt, ...times.filter((x) => x > startAt)]) {
    if (out.length) out.push([x, out[out.length - 1][1]]);
    out.push([x, leftAt(x)]);
  }
  if (out.length) out.push([at, out[out.length - 1][1]], [at, pool.left]);
  return out;
}
