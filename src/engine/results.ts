import { setState, state } from "../state/store";
import { farResults, hostHolding, hostOfSpace, sayHost } from "../state/shelf";
import type { Block, CaptainMessage, ResultEntry, SpaceId, Task } from "../state/types";

const MAX = 500;

function sinceAsked(t: Task): number {
  const answered = (e: Task["entries"][number]) => e.kind === "user" && /^"[^\n]*" → /.test(e.text);
  for (let i = t.entries.length - 1; i >= 0; i--) if (t.entries[i].kind === "user" && !answered(t.entries[i])) return i + 1;
  return 0;
}

export function jobReport(t: Task): { said: string; blocks: Block[] } {
  const since = t.entries.slice(sinceAsked(t));
  const lastTool = since.map((e) => e.kind).lastIndexOf("tool");
  const closing = since.slice(lastTool + 1).some((e) => e.kind === "text" && e.text.replace(/```blocks[\s\S]*?```/g, "").trim());
  const words = closing ? since.slice(lastTool + 1) : since.filter((e) => e.kind === "text").slice(-1);
  const said = words
    .filter((e) => e.kind === "text")
    .map((e) => (e as { text: string }).text.replace(/```blocks[\s\S]*?```/g, "").trim())
    .filter(Boolean)
    .join("\n\n");
  const blocks = since.flatMap((e) => (e.kind === "block" ? [e.block] : []));
  return { said, blocks };
}

export function jobShot(t: Task): string | undefined {
  const { blocks } = jobReport(t);
  for (const b of [...blocks].reverse()) {
    const x = b as unknown as { type: string; path?: string; afterImage?: string; items?: { kind: string; ref: string; ok?: boolean }[] };
    if (x.type === "shot" && x.path) return x.path;
    if (x.type === "beforeAfter" && x.afterImage) return x.afterImage;
    if (x.type === "evidence") {
      const s = (x.items ?? []).find((i) => i.kind === "shot" && i.ref && i.ok !== false);
      if (s) return s.ref;
    }
  }
  return undefined;
}

const jobEntryId = (t: Task) => `res-${t.id}-${t.finishedAt ?? 0}`;

export function keepJobResult(t: Task, msg?: string, batch: Task[] = [t]) {
  if (batch.length > 1) return keepGroupResult(t, batch, msg);
  if (t.status !== "done" || t.parentId || t.answer || t.agent) return;
  const id = jobEntryId(t);
  if ((state.results ?? []).some((r) => r.id === id)) return;
  const { said, blocks } = jobReport(t);
  if (!t.summary?.trim() && !said && !blocks.length) return;
  const e: ResultEntry = { id, taskId: t.id, space: t.space, project: t.project, title: t.title, reply: t.summary?.trim() || undefined, answers: said || blocks.length ? [{ text: said, blocks }] : [], at: t.finishedAt ?? Date.now(), msg };
  setState("results", (l) => [...(l ?? []), e].slice(-MAX));
}

function keepGroupResult(t: Task, batch: Task[], msg?: string) {
  if (t.parentId || t.answer || t.agent) return;
  const id = jobEntryId(t);
  if ((state.results ?? []).some((r) => r.id === id)) return;
  const done = batch.filter((x) => x.status === "done");
  const answers = done.flatMap((x) => {
    const { said, blocks } = jobReport(x);
    const text = said || x.summary?.trim() || "";
    return text || blocks.length ? [{ text: `### ${x.title}\n\n${text}`.trim(), blocks }] : [];
  });
  if (!answers.length) return;
  const root = (t.group && state.tasks.find((x) => x.id === t.group)) || batch[0];
  const reply = done.map((x) => x.summary?.trim()).filter(Boolean).join(" · ") || undefined;
  const e: ResultEntry = { id, taskId: root.id, space: t.space, project: t.project, title: root.title, reply, answers, at: t.finishedAt ?? Date.now(), msg };
  setState("results", (l) => [...(l ?? []), e].slice(-MAX));
}

export function keepDigest(taskId: string, d: { line: string; text: string }) {
  const t = state.tasks.find((x) => x.id === taskId);
  if (!t || !(state.results ?? []).some((r) => r.id === jobEntryId(t) && r.taskId === t.id)) return;
  setState("results", (r) => r.id === jobEntryId(t), (r) => ({ ...r, reply: d.line, answers: d.text ? [{ text: d.text, blocks: [] }, ...r.answers] : r.answers }));
}

export const resultOfTask = (taskId: string) => [...(state.results ?? [])].reverse().find((r) => r.taskId === taskId);

const answersOf = (m: CaptainMessage) => (m.routes ?? []).flatMap((r) => (r.kind === "answer" && (r.text.trim() || r.blocks.length) ? [{ text: r.text, blocks: r.blocks }] : []));

function entryOf(m: CaptainMessage): ResultEntry | undefined {
  const t = m.after ? state.tasks.find((x) => x.id === m.after) : undefined;
  if (!t || t.status !== "done" || t.parentId || m.pending || m.error) return undefined;
  const answers = answersOf(m);
  if (!m.reply?.trim() && !answers.length) return undefined;
  return { id: m.id, taskId: t.id, space: m.space, project: m.project, title: t.title, reply: m.reply, answers, at: m.at };
}

export function keepResult(id: string) {
  const m = state.captain.find((x) => x.id === id);
  const t = m?.after ? state.tasks.find((x) => x.id === m.after) : undefined;
  if (!m || !t) return;
  const own = (state.results ?? []).find((r) => r.id === jobEntryId(t));
  if (own) {
    const answers = answersOf(m);
    const line = m.reply?.trim();
    if (!answers.length && !line) return;
    setState("results", (r) => r.id === own.id, (r) => ({ ...r, msg: m.id, answers: [...r.answers, ...(line ? [{ text: line, blocks: [] }] : []), ...answers] }));
    return;
  }
  const e = entryOf(m);
  if (!e) return;
  setState("results", (l) => [...(l ?? []).filter((r) => r.id !== e.id), e].slice(-MAX));
}

export function backfillResults() {
  if (state.results) return;
  const list = state.captain.flatMap((m) => (m.after ? [entryOf(m)] : [])).filter((e): e is ResultEntry => !!e);
  setState("results", list.slice(-MAX));
}

export const resultsIn = (space: SpaceId) => (hostOfSpace(space) ? farResults() : (state.results ?? [])).filter((r) => r.space === space).slice().sort((a, b) => b.at - a.at);

export const resultText = (r: ResultEntry) =>
  [r.title, r.reply ?? "", ...r.answers.map((a) => [a.text, ...a.blocks.map((b) => JSON.stringify(b))].join(" "))].join(" ");

export function removeResults(ids: string[]): ResultEntry[] {
  const drop = new Set(ids);
  const away = farResults().filter((r) => drop.has(r.id));
  for (const host of new Set(away.map((r) => hostOfSpace(r.space)))) sayHost(host, "removeResults", away.filter((r) => hostOfSpace(r.space) === host).map((r) => r.id));
  const gone = (state.results ?? []).filter((r) => drop.has(r.id));
  if (gone.length) setState("results", (l) => (l ?? []).filter((r) => !drop.has(r.id)));
  return [...gone, ...away];
}

export function restoreResults(list: ResultEntry[]) {
  const away = list.filter((r) => hostOfSpace(r.space));
  for (const host of new Set(away.map((r) => hostOfSpace(r.space)))) sayHost(host, "restoreResults", away.filter((r) => hostOfSpace(r.space) === host));
  list = list.filter((r) => !hostOfSpace(r.space));
  if (!list.length) return;
  const have = new Set((state.results ?? []).map((r) => r.id));
  setState("results", (l) => [...(l ?? []), ...list.filter((r) => !have.has(r.id))].sort((a, b) => a.at - b.at).slice(-MAX));
}

export function pinResult(id: string, on: boolean) {
  if (sayHost(hostHolding("results", id), "pinResult", id, on)) return;
  setState("results", (r) => r.id === id, "pinned", on || undefined);
}

export const resultPreview = (r: ResultEntry) =>
  [r.reply ?? "", ...r.answers.map((a) => a.text)]
    .map((t) => t.replace(/^\s*(?:[-•*]|\d+\.)\s+/gm, ""))
    .join(" ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[*_`#>|~]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

export const resultCopy = (r: ResultEntry) => [r.title, r.reply ?? "", ...r.answers.map((a) => a.text)].filter((s) => s.trim()).join("\n\n");
