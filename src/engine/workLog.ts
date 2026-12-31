import { discordApi, discordSend, discordTyping } from "../lib/native";
import { farLinks, grabAll, grabFrom, localLinks, openRow, sendAttachment } from "./discordFiles";
import { redact } from "../lib/log";
import { expand } from "./rpc";
import { taskById } from "../state/store";
import { agentTasks, jobAgent } from "./agentJobs";
import type { Entry, PlanStep, Task } from "../state/types";
import { forThem, tongueOf } from "./tongue";
import { planCount } from "../state/progress";

type Watch = { seen: Set<string>; typingAt: number; busy?: boolean; pictures?: string[]; saidAt?: number; askedAt?: number; plan?: string };
const watching = new Map<string, Watch>();
const done = new Set<string>();
let since: number | undefined;

export const QUIET_FOR = 2 * 60_000;
const QUIET_NOTE = (min: number) =>
  `(Ondra) Your work shows on Discord only through your own words, and people there have heard nothing from you for ${min} minutes, so it looks like you stopped. In a line or two, in their language, say what you have actually checked or found so far, or where you are stuck; then go on.`;

export const TYPING_EVERY = 8000;
const MAX_LINE = 1800;

export function webhookRoot(t: Task | undefined): Task | undefined {
  while (t?.parentId) t = taskById(t.parentId);
  return t?.webhook && t.routine && t.agent?.channel ? t : undefined;
}

export function jobChannel(t: Task | undefined): string | undefined {
  const root = webhookRoot(t);
  if (root) {
    const a = jobAgent(root)!;
    return a.thread && a.thread !== a.channel && a.threadIn === a.channel && !a.head ? a.thread : undefined;
  }
  const a = jobAgent(t) ?? (t?.parentId ? jobAgent(taskById(t.parentId)) : undefined);
  const place = a?.room || a?.channel;
  return a?.thread && a.threadIn === place ? a.thread : place;
}

export function startThreadLog(t: Task) {
  watching.set(t.id, { seen: new Set(t.entries.map((e) => e.id)), typingAt: -Infinity, saidAt: Date.now(), plan: planKey(t.plan) });
}
const out = (s: string) => redact(s).trim();
const ended = (t: Task) => t.status === "done" || t.status === "failed" || t.status === "paused";

export async function workTick(now = Date.now()) {
  since ??= now;
  const jobs = agentTasks().filter((t) => !t.parentId && !jobAgent(t)!.quiet && jobChannel(t));
  for (const t of jobs) {
    if (done.has(t.id)) continue;
    let w = watching.get(t.id);
    if (!w) {
      if (ended(t)) {
        done.add(t.id);
        continue;
      }
      w = { seen: new Set(), typingAt: -Infinity, saidAt: now, plan: planKey(t.plan) };
      for (const e of t.entries) if (e.at < since) w.seen.add(e.id);
      watching.set(t.id, w);
    }
    if (w.busy) continue;
    w.busy = true;
    try {
      await relay(t, w, now);
    } finally {
      w.busy = false;
    }
    if (ended(t)) watching.delete(t.id), done.add(t.id);
  }
  for (const id of watching.keys()) if (!taskById(id)) watching.delete(id);
}

async function relay(t: Task, w: Watch, now: number) {
  const room = jobChannel(t);
  if (!room) return;
  const lines: string[] = [];
  for (const e of t.entries) {
    const line = lineOf(t, e, w);
    if (line) lines.push(line);
  }
  const grab = t.host ? grabFrom(t.host) : undefined;
  const pics = jobAgent(t)?.shots !== false ? (w.pictures ?? []) : [];
  const shots = grab ? await grabAll(pics, grab) : pics;
  w.pictures = [];
  const shared = [...watching.keys()].some((id) => id !== t.id && (() => { const o = taskById(id); return !!o && jobChannel(o) === room && !ended(o); })());
  const key = planKey(t.plan);
  if (key !== w.plan && !ended(t)) {
    w.plan = key;
    if (t.plan?.length && jobAgent(t)?.checklist !== false) lines.push(checklist(t));
  }
  const body = lines.join("\n").slice(0, MAX_LINE * 2);
  const text = body && shared ? `-# ${t.title}\n${body}` : body;
  const local = !text ? { text, files: [] as string[], open: [] } : grab ? await farLinks(text, grab) : await localLinks(text);
  if (shots.length < pics.length) local.text = [local.text, "첨부할 파일을 다른 기기에서 가져오지 못했어요."].filter(Boolean).join("\n");
  if (local.text) await discordSend(room, local.text).catch(() => {});
  if (local.open.length) await discordApi("POST", `/channels/${room}/messages`, { content: "-# 📂", components: openRow(local.open) }).catch(() => {});
  for (const p of [...shots, ...local.files]) await sendAttachment(room, p);
  if (text || shots.length) w.saidAt = now;
  if (ended(t)) return;
  const quiet = now - Math.max(w.saidAt ?? now, w.askedAt ?? 0);
  if (t.status === "running" && quiet >= QUIET_FOR && !t.host) {
    const { whisper } = await import("./tasks");
    if (whisper(t.id, QUIET_NOTE(Math.round((now - (w.saidAt ?? now)) / 60_000)))) w.askedAt = now;
  }
  if (t.status === "running" && !t.idle && now - w.typingAt >= TYPING_EVERY) {
    w.typingAt = now;
    await discordTyping(room).catch(() => {});
  }
}

function lineOf(t: Task, e: Entry, w: Watch): string | undefined {
  if (e.kind !== "text" || w.seen.has(e.id)) return;
  if (!t.entries.slice(t.entries.indexOf(e) + 1).some((x) => x.kind === "tool")) {
    if (ended(t)) stripPictures(e.text, w), w.seen.add(e.id);
    return;
  }
  w.seen.add(e.id);
  const s = out(stripPictures(e.text, w));
  const said = s ? forThem(s, t.title) : "";
  return said ? said.slice(0, MAX_LINE) : undefined;
}

const MARK = { done: "✅", now: "▶️", todo: "⬜", skip: "➖" } as const;
const planKey = (plan?: PlanStep[]): string => (plan ?? []).map((s) => `${s.text}|${s.state === "done" || s.state === "skip" ? s.state : ""}|${planKey(s.sub)}`).join("\n");

export function checklist(t: Pick<Task, "plan" | "title" | "ask">): string {
  const plan = t.plan ?? [];
  const { label } = planCount(plan);
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 120)}…` : s);
  const line = (s: PlanStep, pad = "") => `${pad}${MARK[s.state]} ${s.state === "skip" ? `~~${cut(s.text)}~~` : cut(s.text)}`;
  const head = tongueOf(t.title, t.ask) === "Korean" ? `-# 할 일 ${label}` : `-# To-do ${label}`;
  const rows = plan.flatMap((s) => [line(s), ...(s.sub ?? []).map((x) => line(x, "　"))]);
  return [head, ...rows.slice(0, 20), ...(rows.length > 20 ? [`… +${rows.length - 20}`] : [])].join("\n");
}

function stripPictures(text: string, w: Watch): string {
  return text.replace(/!\[[^\]]*\]\(([^)]+)\)/g, (_, p: string) => {
    (w.pictures ??= []).push(expand(p));
    return "";
  });
}

export function resetWorkLog() {
  watching.clear();
  done.clear();
  since = undefined;
}
