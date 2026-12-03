import { createStore, reconcile } from "solid-js/store";
import type { Block, PlanStep, Task } from "./types";
import { expand, tilde } from "../engine/rpc";
import { changesIn } from "../engine/far";

export interface FileDiff {
  path: string;
  add: number;
  del: number;
}
interface TaskDiff {
  files: FileDiff[];
  add: number;
  del: number;
}

const [git, setGit] = createStore<Record<string, { key: string; files: FileDiff[] }>>({});
const asking = new Set<string>();

const ownBranch = (t: Task) => t.worktree?.state === "open";
const keyOf = (t: Task) => `${t.worktree?.base ?? ""}:${t.entries.reduce((n, e) => n + (e.kind === "tool" && e.tool.endedAt ? 1 : 0), 0)}`;

export function rememberDiff(t: Task, files: FileDiff[]) {
  if (!ownBranch(t)) return;
  setGit(t.id, reconcile({ key: keyOf(t), files: files.map((f) => ({ path: f.path, add: f.add, del: f.del })) }));
}

function ask(t: Task, key: string) {
  const id = `${t.id}:${key}`;
  if (asking.has(id)) return;
  asking.add(id);
  void changesIn(t.host, expand(t.cwd), t.worktree!.base, true)
    .then((c) => c?.isRepo && setGit(t.id, reconcile({ key, files: c.files.map((f) => ({ path: f.path, add: f.add, del: f.del })) })))
    .catch(() => {})
    .finally(() => asking.delete(id));
}

function written(t: Task): FileDiff[] {
  const root = expand(t.worktree?.path ?? t.cwd ?? "").replace(/\/+$/, "");
  const m = new Map<string, FileDiff>();
  for (const e of t.entries) {
    if (e.kind !== "tool" || (e.tool.kind !== "edit" && e.tool.kind !== "write") || e.tool.note || e.tool.ok === false) continue;
    const full = (e.tool.detail ?? "").split("\n")[0] || e.tool.target;
    const path = root && full.startsWith(`${root}/`) ? full.slice(root.length + 1) : tilde(full);
    const f = m.get(path) ?? { path, add: 0, del: 0 };
    f.add += e.tool.add ?? 0;
    f.del += e.tool.del ?? 0;
    m.set(path, f);
  }
  return [...m.values()];
}

export function taskDiff(t: Task): TaskDiff {
  let files: FileDiff[] | undefined;
  if (ownBranch(t)) {
    const key = keyOf(t);
    const g = git[t.id];
    if (g) files = g.files;
    if (!g || g.key !== key) ask(t, key);
  }
  files ??= written(t);
  return { files, add: files.reduce((n, f) => n + f.add, 0), del: files.reduce((n, f) => n + f.del, 0) };
}

export function withDiff(b: Block, t?: Task): Block {
  if (b.type !== "files" || !t) return b;
  const d = taskDiff(t);
  return d.files.length ? { type: "files", files: d.files } : b;
}

export function planCount(plan: PlanStep[]) {
  const done = plan.filter((p) => p.state === "done").length;
  const now = plan.findIndex((p) => p.state === "now");
  return { done, total: plan.length, now, label: `${done}/${plan.length}` };
}

export const stepState = (s: PlanStep, t: Task): PlanStep["state"] => (s.state === "now" && t.status !== "running" ? "todo" : s.state);

export const discarded = (t: Task) => t.worktree?.state === "discarded" && (t.status === "done" || t.status === "paused" || t.status === "failed");

export const endTime = (t: Task) =>
  (discarded(t) ? t.discardedAt : t.worktree?.state === "merged" ? t.mergedAt : undefined) ?? t.finishedAt ?? t.createdAt;

export function pausedAt(t: Task): number | undefined {
  if (t.status !== "paused") return undefined;
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "note" && e.text === "일시정지") return e.at;
  }
  return t.legs[t.legs.length - 1]?.endedAt ?? t.finishedAt ?? t.entries[t.entries.length - 1]?.at ?? t.startedAt ?? t.createdAt;
}

export const ended = (t: Task) => t.status === "done" || t.status === "failed";

function workSpan(t: Task, at: number): { start: number; end: number } | null {
  if (!t.startedAt) return null;
  const last = t.legs[t.legs.length - 1];
  const live = t.status === "running" || t.status === "waiting";
  const end = t.finishedAt ?? (live ? at : last?.endedAt ?? t.entries[t.entries.length - 1]?.at ?? at);
  return { start: t.startedAt, end: Math.max(t.startedAt, end) };
}

export const workedMs = (t: Task, at: number) => {
  const s = workSpan(t, at);
  return s ? s.end - s.start : 0;
};

export function legTimes(t: Task, at: number): number[] {
  const s = workSpan(t, at);
  return t.legs.map((l, i) => {
    if (!s) return 0;
    const from = Math.max(l.startedAt, s.start);
    const to = Math.min(l.endedAt ?? t.legs[i + 1]?.startedAt ?? s.end, s.end);
    return Math.max(0, to - from);
  });
}
