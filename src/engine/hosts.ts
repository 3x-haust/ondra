import type { FormValues } from "./form";
import { produce } from "solid-js/store";
import { remoteCmd, remoteHostName, remoteStart } from "../lib/native";
import { askHere, chatHere, hostOfTask, hostSpaceId, mirror, readAt, remoteProjectId, seenHere, setMirror, splitProjectId, splitSpaceId, type FarAgent, type FarAsk, type FarMessage, type HostInfo, type HostMirror, type HostStatus } from "../state/mirror";
import { accountsIn, projectsIn, setState, spacesOf, state, tasksIn } from "../state/store";
import { switchSpace } from "../state/workspace";
import type { Decision, Entry, Space, Task } from "../state/types";
import { goMain, toast, view } from "../state/ui";
import { t } from "../i18n";
import { BYE_GIVE_UP, byeWait, linkPlan, withoutHost } from "./remoteRules";

const pending = new Map<number, { host: string; ok: (v: unknown) => void; no: (e: Error) => void }>();
let seq = 0;
const retry = new Map<string, { timer?: ReturnType<typeof setTimeout>; n: number }>();
const byeRetry = new Map<string, { timer?: ReturnType<typeof setTimeout>; n: number }>();

export const hostName = (id: string) => state.settings.hosts?.find((h) => h.id === id)?.name ?? state.settings.leaving?.find((h) => h.id === id)?.name ?? "Mac";
const hostOf = (id: string) => state.settings.hosts?.find((h) => h.id === id);
const leavingOf = (id: string) => state.settings.leaving?.find((h) => h.id === id);
export const wantsHelper = () => !!state.settings.hosts?.length || !!state.settings.leaving?.length;

const sendTo = (host: string, data: Record<string, unknown>) => remoteCmd({ cmd: "peer-send", peer: host, data });

function status(host: string, s: HostStatus, reason?: string) {
  const was = mirror.hosts[host]?.status;
  const since = s === "ok" ? undefined : was === "ok" ? Date.now() : mirror.hosts[host]?.since;
  if (was === "ok" && s !== "ok") setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, seen: Date.now() } : x)));
  if (!mirror.hosts[host]) setMirror("hosts", host, { status: s, reason, since, projects: [], tasks: [] });
  else setMirror("hosts", host, (h) => ({ ...h, status: s, reason, since }));
  if (s === "ok" || !mayReturn(host)) for (const done of [...(returns.get(host) ?? [])]) done(s === "ok");
}

export class HostGone extends Error {}
const RETURNS_WITHIN = 90_000;
const RETURN_TRIES = 4;
const returns = new Map<string, Set<(back: boolean) => void>>();

function mayReturn(host: string): boolean {
  const h = mirror.hosts[host];
  return !!hostOf(host) && !!h?.since && h.status !== "off" && h.status !== "denied" && h.reason !== "dropped";
}

function hostReturns(host: string): Promise<boolean> {
  if (mirror.hosts[host]?.status === "ok") return Promise.resolve(true);
  const left = mayReturn(host) ? mirror.hosts[host].since! + RETURNS_WITHIN - Date.now() : 0;
  if (left <= 0) return Promise.resolve(false);
  return new Promise((ok) => {
    const waiting = returns.get(host) ?? new Set();
    returns.set(host, waiting);
    const done = (back: boolean) => {
      clearTimeout(timer);
      waiting.delete(done);
      ok(back);
    };
    const timer = setTimeout(() => done(false), left);
    waiting.add(done);
  });
}

export function reconnect(host: string) {
  const r = retry.get(host);
  clearTimeout(r?.timer);
  retry.set(host, { n: 0 });
  if (hostOf(host)?.off) setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, off: undefined } : x)));
  void startHosts().then(() => dial(host));
}

function dropPending(host: string) {
  for (const [n, p] of pending) if (p.host === host) (pending.delete(n), p.no(new HostGone(t("{name} 연결이 끊겼어요", { name: hostName(host) }))));
}

export function disconnectHost(host: string) {
  clearTimeout(retry.get(host)?.timer);
  retry.delete(host);
  setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, off: true } : x)));
  void remoteCmd({ cmd: "hangup", peer: host }).catch(() => {});
  dropPending(host);
  status(host, "off");
}

export function viaHost<T = unknown>(host: string, fn: string, args: unknown[]): Promise<T> {
  if (mirror.hosts[host]?.status !== "ok") {
    toast(t("{name}에 연결되지 않았어요", { name: hostName(host) }), "bad");
    return Promise.reject(new Error("not connected"));
  }
  const n = ++seq;
  return new Promise<T>((ok, no) => {
    pending.set(n, { host, ok: ok as (v: unknown) => void, no });
    void sendTo(host, { t: "call", seq: n, fn, args }).catch((e) => (pending.delete(n), no(e)));
  }).catch((e) => {
    if (String(e?.message ?? e) !== "not connected") toast(String(e?.message ?? e), "bad");
    throw e;
  });
}

export function askHost<T = unknown>(host: string, fn: string, args: unknown[], wait = 30_000): Promise<T> {
  if (mirror.hosts[host]?.status !== "ok") return Promise.reject(new HostGone(t("{name}에 연결되지 않았어요", { name: hostName(host) })));
  const n = ++seq;
  return new Promise<T>((ok, no) => {
    const timer = setTimeout(() => pending.delete(n) && no(new Error(t("{name}이(가) 답하지 않아요", { name: hostName(host) }))), wait);
    const done = <A,>(f: (a: A) => void) => (a: A) => (clearTimeout(timer), f(a));
    pending.set(n, { host, ok: done(ok as (v: unknown) => void), no: done(no) });
    void sendTo(host, { t: "call", seq: n, fn, args }).catch((e) => (pending.delete(n), clearTimeout(timer), no(e)));
  });
}

export async function askThrough<T = unknown>(host: string, fn: string, args: unknown[]): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await askHost<T>(host, fn, args);
    } catch (e) {
      if (!(e instanceof HostGone) || tries >= RETURN_TRIES || !(await hostReturns(host))) throw e;
    }
  }
}

export const tellHost = (host: string, data: Record<string, unknown>) => void sendTo(host, data).catch(() => {});

const peerKinds = new Map<string, (host: string, d: Record<string, unknown>) => void>();
export const onPeerKind = (kind: string, f: (host: string, d: Record<string, unknown>) => void) => void peerKinds.set(kind, f);

export function far(id: string, fn: string, args: unknown[]): Promise<unknown> | undefined {
  for (const [host, h] of Object.entries(mirror.hosts)) if (h.tasks.some((x) => x.id === id)) return viaHost(host, fn, args).catch(() => undefined);
  return undefined;
}

export function startFar(host: string, task: Task, ask: FarAsk) {
  if (!mirror.hosts[host]) status(host, "lost");
  setMirror("hosts", host, "tasks", (l) => [...l, task]);
  void viaHost(host, "create", [ask]).catch(() => setMirror("hosts", host, "tasks", (l) => l.filter((x) => x.id !== task.id)));
}

function place(host: string, t: Task) {
  t.host = host;
  if (t.project && !t.project.startsWith("r:")) t.project = remoteProjectId(host, t.project);
  if (t.space && !splitSpaceId(t.space)) t.space = hostSpaceId(host, t.space);
}

interface Patch { id: string; head?: Omit<Task, "entries">; from?: number; entries?: Entry[]; n?: number }

function hiddenHere(host: string, t: Task, list: Task[]): boolean {
  const hidden = hostOf(host)?.hidden;
  if (!hidden?.length) return false;
  let root: Task = t;
  for (let i = 0; root.parentId && i < 20; i++) root = list.find((x) => x.id === root.parentId) ?? root;
  const pid = splitProjectId(root.project)?.id ?? root.project;
  return !!pid && hidden.includes(pid);
}

const ending = (s?: string) => s === "done" || s === "failed";

export function apply(host: string, patches: Patch[], gone: string[] = [], all = false) {
  const was = new Map((mirror.hosts[host]?.tasks ?? []).map((x) => [x.id, x.status]));
  setMirror(
    "hosts",
    host,
    "tasks",
    produce((list: Task[]) => {
      if (all) {
        const keep = new Set(patches.map((p) => p.id));
        for (let i = list.length - 1; i >= 0; i--) if (!keep.has(list[i].id)) list.splice(i, 1);
      }
      for (const p of patches) {
        let x = list.find((y) => y.id === p.id);
        if (!x) {
          if (!p.head) continue;
          x = { ...(p.head as Task), entries: [] };
          list.push(x);
          x = list[list.length - 1];
        } else if (p.head) {
          for (const k of Object.keys(x)) if (k !== "entries" && !(k in p.head)) delete (x as unknown as Record<string, unknown>)[k];
          Object.assign(x, p.head);
        }
        if (p.head) place(host, x);
        if (p.entries) {
          x.entries.splice(p.from ?? 0, x.entries.length - (p.from ?? 0), ...p.entries);
          if (p.n !== undefined && x.entries.length > p.n) x.entries.length = p.n;
        }
        if (x.unread && seenHere(x)) x.unread = false;
      }
      for (const id of gone) {
        const i = list.findIndex((y) => y.id === id);
        if (i >= 0) list.splice(i, 1);
      }
      for (let i = list.length - 1; i >= 0; i--) if (hiddenHere(host, list[i], list)) list.splice(i, 1);
    }),
  );
  for (const x of mirror.hosts[host]?.tasks ?? []) {
    const before = was.get(x.id);
    if (before && !ending(before) && ending(x.status)) for (const f of endedHooks) f(x);
  }
}

const endedHooks: ((t: Task) => void)[] = [];
export const onFarEnded = (f: (t: Task) => void) => void endedHooks.push(f);

const applyDecisions = (host: string, list: Decision[]) => mirror.hosts[host] && setMirror("hosts", host, "decisions", list);

export function markFarRead(id: string) {
  for (const [host, h] of Object.entries(mirror.hosts)) {
    const i = h.tasks.findIndex((x) => x.id === id);
    if (i < 0) continue;
    readAt.set(id, h.tasks[i].entries.length);
    if (h.tasks[i].unread) setMirror("hosts", host, "tasks", i, "unread", false);
  }
}

export async function farDecide(d: Decision, optionId: string, values?: FormValues) {
  const host = Object.keys(mirror.hosts).find((h) => [...(mirror.hosts[h].decisions ?? []), ...(mirror.hosts[h].asks ?? [])].some((x) => x.id === d.id));
  if (!host) return;
  const list = mirror.hosts[host].asks?.some((x) => x.id === d.id) ? "asks" : "decisions";
  setMirror("hosts", host, list, (l) => (l ?? []).filter((x) => x.id !== d.id));
  const ok = await viaHost(host, "decide", values ? [d.id, optionId, values] : [d.id, optionId]).then(() => true, () => false);
  if (!ok && mirror.hosts[host] && !mirror.hosts[host][list]?.some((x) => x.id === d.id)) setMirror("hosts", host, list, (l) => [...(l ?? []), d]);
}

export async function farForgetNote(host: string, id: string) {
  const note = mirror.hosts[host]?.agent?.notes.find((n) => n.id === id);
  if (!note) return;
  setMirror("hosts", host, "agent", "notes", (l) => l.filter((n) => n.id !== id));
  const ok = await viaHost(host, "agentForget", [id]).then(() => true, () => false);
  if (!ok && mirror.hosts[host]?.agent && !mirror.hosts[host].agent!.notes.some((n) => n.id === id)) setMirror("hosts", host, "agent", "notes", (l) => [...l, note]);
}

const farSaidHooks = new Set<(replyId: string) => void>();
export function onFarMainSaid(fn: (replyId: string) => void): () => void {
  farSaidHooks.add(fn);
  return () => farSaidHooks.delete(fn);
}
const farSaid = new Set<string>();
const agentsChat = (m: FarMessage) => m.project === "@agent" || !!m.project?.startsWith("@agent:");

function applyChat(host: string, d: Record<string, unknown>) {
  if (!mirror.hosts[host]) return;
  const msgs = (Array.isArray(d.msgs) ? (d.msgs as FarMessage[]) : []).map((m) => chatHere(host, m));
  const gone = new Set(Array.isArray(d.gone) ? d.gone.map(String) : []);
  const was = new Map((mirror.hosts[host].chat ?? []).map((m) => [m.id, m]));
  const said = msgs.filter((m) => m.from === "captain" && !m.pending && agentsChat(m) && !farSaid.has(m.id) && (was.has(m.id) ? !!was.get(m.id)!.pending : !d.all)).map((m) => m.id);
  setMirror("hosts", host, "chat", (was) => {
    const at = new Map((d.all ? [] : (was ?? [])).filter((m) => !gone.has(m.id)).map((m) => [m.id, m]));
    if (d.all) for (const m of was ?? []) if (m.from === "me" && Date.now() - m.at < 10_000 && !gone.has(m.id)) at.set(m.id, m);
    for (const m of msgs) at.set(m.id, m);
    return [...at.values()].sort((a, b) => a.at - b.at);
  });
  if (Array.isArray(d.asks)) setMirror("hosts", host, "asks", (d.asks as Decision[]).map((x) => askHere(host, x)));
  for (const id of said) {
    farSaid.add(id);
    if (farSaid.size > 500) farSaid.delete(farSaid.values().next().value!);
    farSaidHooks.forEach((f) => f(id));
  }
  if (!hostOf(host)?.same) setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, same: true } : x)));
}

function applyUi(host: string, d: Record<string, unknown>) {
  if (!mirror.hosts[host] || !d.set || typeof d.set !== "object") return;
  const set = d.set as Record<string, unknown>;
  setMirror("hosts", host, "ui", (was) => {
    const next = { ...(d.all ? {} : (was ?? {})) };
    for (const [k, v] of Object.entries(set)) {
      if (v === null) delete next[k];
      else next[k] = v;
    }
    return next;
  });
}

function watch(host: string) {
  const projects = (state.settings.hostProjects ?? []).filter((l) => l.host === host).map((l) => l.id);
  void sendTo(host, { t: "watch", projects, sessions: true, same: true, agent: true }).catch(() => {});
}

async function dial(host: string) {
  const h = hostOf(host);
  if (!h || h.off) return;
  status(host, "connecting");
  await remoteCmd({ cmd: "dial", peer: host, name: await remoteHostName(), them: h.name, trust: !h.oneWay, ...(h.pair ? { pair: h.pair } : {}) }).catch(() => again(host));
}

export function dialBack(id: string, name: string) {
  if (leavingOf(id)) return;
  const h = hostOf(id);
  if (!h) {
    setState("settings", "hosts", (l) => [...(l ?? []), { id, name, back: true }]);
    return void dial(id);
  }
  const s = mirror.hosts[id]?.status;
  if (h.off || s === "ok" || s === "connecting" || s === "waiting") return;
  reconnect(id);
}

export function forgotBy(id: string) {
  if (hostOf(id)) forgetHost(id);
}

const inSide = { cameIn: (_id: string) => false, removedThere: (_id: string, _name: string) => {} };
export const fromInSide = (f: typeof inSide) => void Object.assign(inSide, f);

function again(host: string) {
  const r = retry.get(host) ?? { n: 0 };
  clearTimeout(r.timer);
  const h = hostOf(host);
  if (!h || h.off) return;
  const wait = Math.min(60, 2 ** Math.min(r.n, 6));
  r.n++;
  r.timer = setTimeout(() => void dial(host), wait * 1000);
  retry.set(host, r);
}

async function sayBye(host: string) {
  const l = leavingOf(host);
  if (!l) return;
  const r = byeRetry.get(host);
  if (r) r.timer = undefined;
  if (Date.now() - l.at > BYE_GIVE_UP) return byeDone(host);
  await startHosts();
  await remoteCmd({ cmd: "dial", peer: host, name: await remoteHostName(), bye: true }).catch(() => byeLater(host));
}
function byeLater(host: string) {
  const r = byeRetry.get(host) ?? { n: 0 };
  clearTimeout(r.timer);
  if (!leavingOf(host)) return;
  r.timer = setTimeout(() => void sayBye(host), byeWait(r.n++));
  byeRetry.set(host, r);
}
function byeDone(host: string) {
  clearTimeout(byeRetry.get(host)?.timer);
  byeRetry.delete(host);
  setState("settings", "leaving", (l) => (l ?? []).filter((x) => x.id !== host));
}

function onBye(host: string, s: string, reason: unknown) {
  if (s === "bye" || (s === "denied" && (reason === "unknown" || reason === "revoked"))) return byeDone(host);
  if (s === "ok") {
    toast(t("{name}의 Ondra가 이전 버전이라, 그 기기에서도 이 기기를 제거해야 해요", { name: hostName(host) }), "info", undefined, { stay: true });
    return byeDone(host);
  }
  if (s === "denied" || s === "closed") byeLater(host);
}

function denied(host: string, reason: string) {
  dropPending(host);
  if (reason === "off") {
    status(host, "denied", reason);
    return again(host);
  }
  if (hostOf(host)?.back && (reason === "unknown" || reason === "revoked")) {
    if (inSide.cameIn(host)) {
      status(host, "connecting");
      return again(host);
    }
    return forgetHost(host);
  }
  const name = hostName(host);
  const removed = (reason === "unknown" || reason === "revoked") && !hostOf(host)?.pair;
  const why =
    reason === "refused" ? t("{name}에서 연결을 거절했어요", { name })
    : reason === "unknown" && hostOf(host)?.pair ? t("연결 링크가 만료됐거나 이미 쓰였어요")
    : reason === "unknown" || reason === "revoked" ? t("{name}에서 이 기기를 제거했어요", { name })
    : undefined;
  if (!why) return status(host, "denied", reason);
  forgetHost(host);
  toast(why, "info", undefined, { stay: true });
  if (removed) inSide.removedThere(host, name);
}

export function onPeer(ev: Record<string, unknown>) {
  const host = String(ev.peer ?? "");
  if (!host) return;
  if (!hostOf(host)) {
    if (ev.ev === "peer" && leavingOf(host) && ev.bye) onBye(host, String(ev.state), ev.reason);
    else if (ev.ev === "peer" && ev.state === "ok") void remoteCmd({ cmd: "hangup", peer: host }).catch(() => {});
    return;
  }
  if (ev.ev === "peer") {
    const s = String(ev.state);
    if (s === "ok") {
      retry.set(host, { n: 0 });
      if (hostOf(host)?.off) return void remoteCmd({ cmd: "hangup", peer: host }).catch(() => {});
      status(host, "ok");
      if (hostOf(host)?.pair || hostOf(host)?.back) setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, pair: undefined, back: undefined } : x)));
      void sendTo(host, { t: "projects" }).catch(() => {});
      watch(host);
    } else if (s === "waiting") status(host, "waiting");
    else if (s === "connecting") status(host, "connecting");
    else if (s === "denied") denied(host, String(ev.reason ?? ""));
    else if (s === "closed") {
      dropPending(host);
      peerKinds.get("@closed")?.(host, {});
      if (mirror.hosts[host]?.status === "denied" || mirror.hosts[host]?.status === "off") return;
      status(host, "lost", String(ev.reason ?? ""));
      if (ev.reason !== "dropped") again(host);
    }
    return;
  }
  const d = ev.data as Record<string, unknown> | undefined;
  if (!d) return;
  switch (d.t) {
    case "projects":
      setMirror("hosts", host, "projects", (d.list as HostMirror["projects"]) ?? []);
      linkAll(host);
      break;
    case "info":
      setMirror("hosts", host, "info", d.info as HostInfo);
      syncSpaces();
      linkAll(host);
      break;
    case "patch":
      apply(host, (d.tasks as Patch[]) ?? [], (d.gone as string[]) ?? [], !!d.all);
      break;
    case "decisions":
      applyDecisions(host, Array.isArray(d.list) ? (d.list as Decision[]) : []);
      break;
    case "chat":
      applyChat(host, d);
      break;
    case "ui":
      applyUi(host, d);
      break;
    case "agent":
      if (mirror.hosts[host] && d.agent && typeof d.agent === "object") setMirror("hosts", host, "agent", d.agent as FarAgent);
      break;
    case "settings":
      if (mirror.hosts[host] && d.settings && typeof d.settings === "object") setMirror("hosts", host, "settings", d.settings as Record<string, unknown>);
      break;
    case "ret": {
      const p = pending.get(Number(d.seq));
      if (!p) break;
      pending.delete(Number(d.seq));
      if (d.error) p.no(new Error(String(d.error)));
      else p.ok(d.value);
      break;
    }
    default:
      peerKinds.get(String(d.t))?.(host, d);
  }
}

function parseLink(text: string): { id: string; code: string; name: string } | undefined {
  const m = text.trim().match(/ondra:\/\/connect\/([0-9a-f]{64})\?([^\s]+)/i);
  if (!m) return undefined;
  const q = new URLSearchParams(m[2]);
  const code = q.get("code");
  return code ? { id: m[1].toLowerCase(), code, name: q.get("name") || "Mac" } : undefined;
}

export async function addHost(text: string, oneWay = false): Promise<boolean> {
  const l = parseLink(text);
  if (!l) return false;
  const rest = (state.settings.hosts ?? []).filter((h) => h.id !== l.id);
  setState("settings", "hosts", [...rest, { id: l.id, name: l.name, pair: l.code, ...(oneWay ? { oneWay } : {}) }]);
  if (leavingOf(l.id)) byeDone(l.id);
  retry.delete(l.id);
  await startHosts();
  await dial(l.id);
  return true;
}

function syncSpaces() {
  const hosts = new Set((state.settings.hosts ?? []).map((h) => h.id));
  const theirs = (host: string) => mirror.hosts[host]?.info?.spaces;
  const held = (id: string) => accountsIn(id).length || projectsIn(id).length || tasksIn(id).length || state.captain.some((m) => m.space === id);
  const drop = new Set(
    state.spaces
      .filter((s) => (s.host ? !hosts.has(s.host) || !!theirs(s.host)?.every((x) => hostSpaceId(s.host!, x.id) !== s.id) : s.only && !held(s.id)))
      .map((s) => s.id),
  );
  const add: Space[] = [];
  for (const host of hosts)
    for (const x of theirs(host) ?? []) {
      const id = hostSpaceId(host, x.id);
      const had = state.spaces.find((s) => s.id === id);
      if (!had) add.push({ id, label: x.label, folder: "~", rules: "", host });
      else if (had.label !== x.label) setState("spaces", (s) => s.id === id, "label", x.label);
    }
  if (state.spaces.some((s) => s.only && !drop.has(s.id))) setState("spaces", (s) => !!s.only && !drop.has(s.id), "only", undefined);
  if (!drop.size && !add.length) return;
  if (add.length) setState("spaces", (l) => [...l, ...add]);
  if (drop.has(state.space)) {
    const was = state.spaces.find((s) => s.id === state.space);
    const after = state.spaces.filter((s) => !drop.has(s.id));
    const to = after.find((s) => s.host && s.label === was?.label && (!was.host || s.host === was.host)) ?? after.find((s) => !!was?.host && s.host === was.host) ?? after.find((s) => !s.host) ?? after[0];
    if (to) switchSpace(to.id, { name: "main" });
  }
  if (drop.size) setState("spaces", (l) => l.filter((s) => !drop.has(s.id)));
}

function leaveViewOf(host: string) {
  const v = view();
  const shown = v.name === "main" ? splitProjectId(v.project)?.host : "id" in v && typeof v.id === "string" ? hostOfTask(v.id) : undefined;
  if (shown === host) goMain();
}

function forgetHost(id: string) {
  clearTimeout(retry.get(id)?.timer);
  retry.delete(id);
  dropPending(id);
  leaveViewOf(id);
  const rest = withoutHost(state.settings, id);
  setState("settings", "hosts", rest.hosts);
  setState("settings", "hostProjects", rest.hostProjects);
  setState("settings", "computers", undefined);
  setState("settings", "computers", rest.computers);
  void remoteCmd({ cmd: "hangup", peer: id }).catch(() => {});
  setMirror("hosts", produce((h) => void delete h[id]));
  syncSpaces();
}

export function removeHost(id: string, name = hostName(id)) {
  forgetHost(id);
  setState("settings", "leaving", (l) => [...(l ?? []).filter((x) => x.id !== id), { id, name, at: Date.now() }]);
  byeRetry.delete(id);
  void sayBye(id);
}

function linkAll(host: string) {
  const list = mirror.hosts[host]?.projects ?? [];
  const mine = (state.settings.hostProjects ?? []).filter((l) => l.host === host);
  const spaceFor = (p: HostMirror["projects"][number]) => {
    const tabs = spacesOf(host);
    return (p.spaceId ? tabs.find((s) => s.id === hostSpaceId(host, p.spaceId!)) : tabs.find((s) => s.label === p.space))?.id;
  };
  const { gone, add } = linkPlan(list, mine, hostOf(host)?.hidden, spaceFor);
  const moved = new Map(mine.flatMap((l) => {
    const p = list.find((x) => x.id === l.id);
    const sp = p && !gone.includes(l.id) ? spaceFor(p) : undefined;
    return sp && sp !== l.space ? [[l.id, sp] as const] : [];
  }));
  if (!gone.length && !add.length && !moved.size) return;
  const rest = (state.settings.hostProjects ?? []).filter((l) => !(l.host === host && gone.includes(l.id))).map((l) => (l.host === host && moved.has(l.id) ? { ...l, space: moved.get(l.id)! } : l));
  setState("settings", "hostProjects", [...rest, ...add.map((p) => ({ host, id: p.id, space: spaceFor(p)!, name: p.name, folder: p.folder }))]);
  watch(host);
}

export function hideHostProject(host: string, id: string) {
  const pid = remoteProjectId(host, id);
  const v = view();
  if (v.name === "main" && v.project === pid) goMain();
  setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, hidden: [...new Set([...(x.hidden ?? []), id])] } : x)));
  setState("settings", "hostProjects", (l) => (l ?? []).filter((x) => !(x.host === host && x.id === id)));
  watch(host);
  setMirror("hosts", host, "tasks", (l) => l.filter((x) => !hiddenHere(host, x, l)));
}

export function showHostProject(host: string, id: string) {
  setState("settings", "hosts", (l) => (l ?? []).map((x) => (x.id === host ? { ...x, hidden: (x.hidden ?? []).filter((h) => h !== id) } : x)));
  linkAll(host);
}

export function hiddenProjects(host: string): { id: string; name: string }[] {
  return (hostOf(host)?.hidden ?? []).map((id) => ({ id, name: mirror.hosts[host]?.projects.find((p) => p.id === id)?.name ?? id }));
}

let helper = false;
export async function startHosts() {
  if (helper) return;
  await remoteStart();
  helper = true;
}
export const helperGone = () => void (helper = false);

export async function connectHosts() {
  syncSpaces();
  if (!wantsHelper()) return;
  await startHosts();
  for (const h of state.settings.hosts ?? []) {
    if (h.off) status(h.id, "off");
    else void dial(h.id);
  }
  for (const l of state.settings.leaving ?? []) if (!byeRetry.get(l.id)?.timer) void sayBye(l.id);
}

export const hostState = (id: string) => mirror.hosts[id];
