import { createMemo, createRoot } from "solid-js";
import { askHost, hostName, tellHost, viaHost } from "../engine/hosts";
import { t } from "../i18n";
import { onPeerKind } from "./peerKinds";
import { isPartCall } from "./partCalls";
import { toast } from "./ui";
import { ALWAYS, deepThere, hostSpaceId, mirror, remoteProjectId, setMirror, splitProjectId, splitSpaceId, type ShelfName } from "./mirror";
import type { BtwEntry, ResultEntry, Routine, SideMessage } from "./types";

const extra = new Map<string, Set<ShelfName>>();
const names = (host: string) => [...new Set([...ALWAYS, ...(extra.get(host) ?? [])])];
const ask = (host: string) => tellHost(host, { t: "shelves", names: names(host) });

export function openShelves(host: string, ...more: ShelfName[]) {
  const had = extra.get(host) ?? new Set<ShelfName>();
  const fresh = more.filter((n) => !ALWAYS.includes(n) && !had.has(n));
  if (!fresh.length) return;
  extra.set(host, new Set([...had, ...fresh]));
  if (mirror.hosts[host]?.status === "ok") ask(host);
}

const scopeHere = (host: string, scope: string) => {
  if (!scope.startsWith("main:")) return scope;
  const [space, project] = scope.slice(5).split("~");
  return `main:${hostSpaceId(host, space)}${project ? `~${project.startsWith("@") ? project : remoteProjectId(host, project)}` : ""}`;
};
const placed = <T extends { space: string; project?: string }>(host: string, x: T): T => ({ ...x, space: hostSpaceId(host, x.space), ...(x.project ? { project: remoteProjectId(host, x.project) } : {}) });
const HERE: Partial<Record<ShelfName, (host: string, v: never) => unknown>> = {
  results: (host, v: ResultEntry) => placed(host, v),
  routines: (host, v: Routine) => placed(host, v),
  btws: (host, v: BtwEntry) => ({ ...v, scope: scopeHere(host, v.scope) }),
  side: (host, v: SideMessage) => ({ ...placed(host, v), ...(v.scope ? { scope: scopeHere(host, v.scope) } : {}) }),
  order: (host, v: string[]) => v.map((id) => remoteProjectId(host, id)),
};
const keyHere = (host: string, name: ShelfName, key: string) => (name === "suggest" ? scopeHere(host, `main:${key}`).slice(5) : name === "picks" ? hostSpaceId(host, key) : key);

function put(host: string, d: Record<string, unknown>) {
  const name = d.name as ShelfName;
  if (!mirror.hosts[host] || !Array.isArray(d.set)) return;
  const here = HERE[name] as ((host: string, v: unknown) => unknown) | undefined;
  const next: Record<string, unknown> = { ...(d.all ? {} : (mirror.hosts[host].shelf?.[name] ?? {})) };
  for (const [key, value] of d.set as [string, unknown][]) next[keyHere(host, name, key)] = value && here ? here(host, value) : value;
  for (const key of (d.gone as string[] | undefined) ?? []) delete next[keyHere(host, name, key)];
  if (!mirror.hosts[host].shelf) setMirror("hosts", host, "shelf", {});
  setMirror("hosts", host, "shelf", name, undefined);
  setMirror("hosts", host, "shelf", name, next);
}

onPeerKind("shelf", put);
onPeerKind("@open", ask);

export const shelf = (host: string | undefined, name: ShelfName): Record<string, unknown> | undefined => (host ? mirror.hosts[host]?.shelf?.[name] : undefined);

const lists = createRoot(() => {
  const of = <T,>(name: ShelfName) => createMemo(() => Object.values(mirror.hosts).flatMap((h) => Object.values(h.shelf?.[name] ?? {}) as T[]));
  return { results: of<ResultEntry>("results"), routines: of<Routine>("routines"), btws: of<BtwEntry>("btws"), side: of<SideMessage>("side") };
});
export const farResults = lists.results;
export const farRoutines = lists.routines;
export const farBtws = lists.btws;
export const farSide = lists.side;

export function hostHolding(name: ShelfName, key: string): string | undefined {
  for (const [host, h] of Object.entries(mirror.hosts)) if (h.shelf?.[name] && key in h.shelf[name]!) return host;
  return undefined;
}

export const hostOfSpace = (space: string | undefined) => splitSpaceId(space)?.host;
export const hostOfScope = (scope: string): string | undefined => {
  if (!scope.startsWith("task:")) return hostOfSpace(scope.slice(5).split("~")[0]);
  const id = scope.slice(5);
  return Object.keys(mirror.hosts).find((h) => mirror.hosts[h].tasks.some((x) => x.id === id));
};
export const hostOfProject = (id: string | undefined) => splitProjectId(id)?.host;

export const hasApp = (host: string) => !!mirror.hosts[host]?.info?.app;
const cannot = (host: string, fn: string): string | undefined => {
  const info = mirror.hosts[host]?.status === "ok" ? mirror.hosts[host].info : undefined;
  if (!info || (info.app && (!info.part || isPartCall(fn)))) return undefined;
  return info.app ? t("{name}이(가) 일부 워크스페이스만 보여 주고 있어요", { name: hostName(host) }) : t("{name}의 Ondra를 업데이트하면 쓸 수 있어요", { name: hostName(host) });
};
export function onHost<T = unknown>(host: string, fn: string, ...args: unknown[]): Promise<T> {
  const no = cannot(host, fn);
  if (no) return toast(no, "bad"), Promise.reject(new Error(no));
  return viaHost<T>(host, `app.${fn}`, args.map((a) => deepThere(host, a)));
}
export function askApp<T = unknown>(host: string, fn: string, args: unknown[], wait?: number): Promise<T> {
  const no = cannot(host, fn);
  if (no) return Promise.reject(new Error(no));
  return askHost<T>(host, `app.${fn}`, args.map((a) => deepThere(host, a)), wait);
}
export const sayHost = (host: string | undefined, fn: string, ...args: unknown[]): boolean => {
  if (!host) return false;
  void onHost(host, fn, ...args).catch(() => {});
  return true;
};
