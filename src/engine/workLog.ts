// Work done for the Discord agent, in the open: while a job it started runs, what the job says
// between its steps goes to the channel it works in, a few seconds' worth at a time, the way
// someone building in public mutters as they go. Its own words and the pictures it puts in them,
// and its checklist (the job's own plan, as the app shows it) each time a step is done or the
// plan changes: no stock lines about its steps (it says what it ran, found and opened itself). Where and
// whether is the agent's own call (Task.agent: room, quiet, shots); this only carries it. Jobs
// from the app never get here (no Task.agent).
import { discordApi, discordSend, discordSendFile, discordTyping } from "../lib/native";
import { localLinks, openRow } from "./discordFiles";
import { redact } from "../lib/log";
import { expand } from "./rpc";
import { taskById } from "../state/store";
import { agentTasks, jobAgent } from "./agentJobs";
import type { Entry, PlanStep, Task } from "../state/types";
import { forThem, tongueOf } from "./tongue";
import { planCount } from "../state/progress";

type Watch = { seen: Set<string>; typingAt: number; busy?: boolean; pictures?: string[]; saidAt?: number; askedAt?: number; plan?: string };
const watching = new Map<string, Watch>();
/** jobs already let go: an ended job is relayed to its end once, never picked up again */
const done = new Set<string>();
let since: number | undefined;

/** Working this long with nothing said there, it looks stopped from the channel: the job is
 *  reminded, once a while, to say in its own words where it is (nothing is said for it). */
export const QUIET_FOR = 2 * 60_000;
const QUIET_NOTE = (min: number) =>
  `(Ondra) Your work shows on Discord only through your own words, and people there have heard nothing from you for ${min} minutes, so it looks like you stopped. In a line or two, in their language, say what you have actually checked or found so far, or where you are stuck; then go on.`;

/** "… is typing" lasts about 10 s: kept up while it works (not while its turn is over and it only waits) */
export const TYPING_EVERY = 8000;
const MAX_LINE = 1800;

/** where a job of the agent speaks on Discord: its own thread (opened in the place it works), else that place (the room it was given, else where it was asked) */
export function jobChannel(a: Task["agent"]): string | undefined {
  const place = a?.room || a?.channel;
  return a?.thread && a.threadIn === place ? a.thread : place;
}
const roomOf = (t: Task) => jobChannel(jobAgent(t));
const out = (s: string) => redact(s).trim();
const ended = (t: Task) => t.status === "done" || t.status === "failed" || t.status === "paused";

/** Called every few seconds: what each of the agent's jobs did since, as one message per job. */
export async function workTick(now = Date.now()) {
  since ??= now;
  // (its jobs on connected devices too: the device holding Discord speaks for them)
  const jobs = agentTasks().filter((t) => !t.parentId && !jobAgent(t)!.quiet && roomOf(t));
  for (const t of jobs) {
    if (done.has(t.id)) continue;
    let w = watching.get(t.id);
    if (!w) {
      // ended before it was ever watched (before a restart, or quiet then): nothing to say
      if (ended(t)) {
        done.add(t.id);
        continue;
      }
      w = { seen: new Set(), typingAt: -Infinity, saidAt: now, plan: planKey(t.plan) };
      // what happened before Ondra was watching (a restart mid-job) isn't replayed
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
  // a job gone from the list (deleted) stops being watched
  for (const id of watching.keys()) if (!taskById(id)) watching.delete(id);
}

async function relay(t: Task, w: Watch, now: number) {
  const room = roomOf(t)!;
  const lines: string[] = [];
  for (const e of t.entries) {
    const line = lineOf(t, e, w);
    if (line) lines.push(line);
  }
  // pictures and files of a job on another device are on that device: its words only
  const shots = jobAgent(t)?.shots !== false && !t.host ? (w.pictures ?? []) : [];
  w.pictures = [];
  // two jobs in one channel: each batch says whose it is, in small print
  const shared = [...watching.keys()].some((id) => id !== t.id && (() => { const o = taskById(id); return !!o && roomOf(o) === room && !ended(o); })());
  // its checklist, when a step got done or the plan changed (where the step it's on moved, no)
  const key = planKey(t.plan);
  if (key !== w.plan && !ended(t)) {
    w.plan = key;
    if (t.plan?.length) lines.push(checklist(t));
  }
  const body = lines.join("\n").slice(0, MAX_LINE * 2);
  const text = body && shared ? `-# ${t.title}\n${body}` : body;
  // links to this Mac's files go up with it, folders get a button that opens them there (discordFiles.ts)
  const local = text && !t.host ? await localLinks(text) : { text, files: [] as string[], open: [] };
  if (local.text) await discordSend(room, local.text).catch(() => {});
  if (local.open.length) await discordApi("POST", `/channels/${room}/messages`, { content: "-# 📂", components: openRow(local.open) }).catch(() => {});
  for (const p of [...shots.slice(0, 4), ...local.files]) await discordSendFile(room, p).catch(() => {});
  if (text || shots.length) w.saidAt = now;
  // its end, where it was asked too, is the agent's own end line (discord.ts mainSaid)
  if (ended(t)) return;
  // working, but silent there for a while: it is reminded to say where it is, in its own words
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

/** Its words, once: what it says before its next step (its last words, the report, are the agent's own end line). */
function lineOf(t: Task, e: Entry, w: Watch): string | undefined {
  if (e.kind !== "text" || w.seen.has(e.id)) return;
  if (!t.entries.slice(t.entries.indexOf(e) + 1).some((x) => x.kind === "tool")) {
    if (ended(t)) stripPictures(e.text, w), w.seen.add(e.id);
    return;
  }
  w.seen.add(e.id);
  const s = out(stripPictures(e.text, w));
  // what it muttered in English in Korean work isn't carried (the engine's reminder to keep to
  // the user's language comes only after the line is out)
  const said = s ? forThem(s, t.title) : "";
  return said ? said.slice(0, MAX_LINE) : undefined;
}

const MARK = { done: "✅", now: "▶️", todo: "⬜", skip: "➖" } as const;
/** what of a plan is worth showing again: its steps and which are done or skipped */
const planKey = (plan?: PlanStep[]): string => (plan ?? []).map((s) => `${s.text}|${s.state === "done" || s.state === "skip" ? s.state : ""}|${planKey(s.sub)}`).join("\n");

/** The job's checklist as Discord shows it: "-# 할 일 2/5", then a line a step. */
export function checklist(t: Pick<Task, "plan" | "title" | "ask">): string {
  const plan = t.plan ?? [];
  // the count the app shows (steps done of all); the smaller steps are listed under theirs
  const { label } = planCount(plan);
  const cut = (s: string) => (s.length > 120 ? `${s.slice(0, 120)}…` : s);
  const line = (s: PlanStep, pad = "") => `${pad}${MARK[s.state]} ${s.state === "skip" ? `~~${cut(s.text)}~~` : cut(s.text)}`;
  const head = tongueOf(t.title, t.ask) === "Korean" ? `-# 할 일 ${label}` : `-# To-do ${label}`;
  const rows = plan.flatMap((s) => [line(s), ...(s.sub ?? []).map((x) => line(x, "　"))]);
  return [head, ...rows.slice(0, 20), ...(rows.length > 20 ? [`… +${rows.length - 20}`] : [])].join("\n");
}

/** markdown pictures in its words (![](~/…/shot.png)) go up as pictures, not as their path */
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
