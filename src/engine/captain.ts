import { chatPermission } from "../state/permission";
import { easier, levelOf, runMode, withoutPersist } from "./mode";
import { splitMode } from "../../extensions/lib/modes";
import { createSignal } from "solid-js";
import { hostedToolEvents } from "./hostedSearch";
import { liveKeys } from "./live";
import { readFields } from "./form";
import { clearExtensionUi, extensionUi } from "./extensionUi";
import { readClarity, readRound, roundDecision } from "./round";
import { addRoutine, removeRoutine, routineById, saidNothing, saveRoutine, webhookRoutes } from "./routines";
import { describeWhen, parseWhen } from "./routineTime";
import { t as tr } from "../i18n";
import { logError, logInfo, logWarn } from "../lib/log";
import { track } from "../lib/telemetry";
import { isNetError, waitOnline } from "./net";
import { jobReport, keepJobResult, keepResult } from "./results";
import { dropOffers } from "./offers";
import { noteCall } from "../state/ctx";
import { prepareQuery } from "./vectors";
import { AGENT_CHAT, groupGoing, groupOf, groupRoot, isAgentChat, updateAccount, updateTask, accountById, addProject, allDecisions, trimChats, projectById, projectFor, projectsIn, projectsShown, repoHome, setState, spaceById, state, taskById, tasksIn, tasksShown, uid, ownSpaces, allTasks } from "../state/store";
import { placeFor } from "./agentPlaces";
import { jobAgent } from "./agentJobs";
import { chatChannel } from "./agentFarAccount";
import { viaOf } from "./messengers/common";
import { jobChannel, webhookRoot } from "./workLog";
import type { Block, CaptainMessage, Decision, Memory, Priority, Route, Space, SpaceId, Task, Project } from "../state/types";
import { setLive, toast } from "../state/ui";
import { mcpArgs, mcpSig } from "./services";
import { agentKill, agentSpawn, agentStopCommand, bridgeEnv, ensureDir, fsFiles, fsRead, fsRepos, sessionsPrune, spaceEnv, workerExtensions } from "../lib/native";
import { draftAnswer, liftBlocks, prose, readFences } from "./fences";
import { shellArg } from "./commandKind";
import { readNotes } from "./notes";
import { addMemory, chatMemories, isLive, KINDS, memoryLines, namedSpaces, recall } from "./memory";
import { skillScope } from "./skillPick";
import { guardEnv, guardLines, setGuard, settleChecks, unheld } from "./ruleGuards";
import { loadLocalChecks, localChecks } from "./localChecks";
import { offers } from "./modelList";
import { effortFor, failedModelIn, modelFor, nextModel } from "./models";
import { digestJob } from "./digest";
import { CAPTAIN_SYSTEM, forHost, instructions, notTheUser, projectRules, spaceRules } from "./prompts";
import { engine, expand, explain, isAlive, isModelError, isRefusal, isSignedOut, listen, markAlive, markDead, request, stderrOf } from "./rpc";
import { canUseTools, isDirect } from "./connections";
import { accountEnv, agentAccount, agentPick, accountFull, chooseAccount, collectStats, hitLimit, markLimited, NO_ACCOUNT, spaceAccount, spareAccount, createTask, finished, forkAt, handOn, onJobEnded, rawStats, stopTask, turnUsage, WORKER_TOOLS } from "./tasks";
import { autoOf, fitsPick, isAutoPick, servicesOf } from "../state/autoPick";
import { refreshLimits } from "../state/limits";
import { onFarEnded } from "./hosts";
import { mirror, splitSpaceId } from "../state/mirror";
import { clearFar, editFar, farMessage, farOf, retryFar, sayFar, stopFar } from "../state/shared";
import { lastSaid, placeOf, relay, userParked } from "./jobs";
import { isUseCall } from "./describe";
import { absoluteFolder, folderKey, instructionFolders, leaf, slashes } from "./captainPaths";

export const chatKey = (space: SpaceId, project?: string) => (project ? `${space}~${project}` : space);
const base = (key: string) => key.replace(/^sim\d*:/, "");
const isSim = (key: string) => /^sim\d*:/.test(key);
const sp = (key: string) => base(key).split("~")[0] as SpaceId;
const pj = (key: string) => base(key).split("~")[1] as string | undefined;
export { AGENT_CHAT, isAgentChat };
const pid = (key: string) => (isAgentChat(key) ? undefined : pj(key));
const permissionOf = (key: string) => (isAgentChat(key) ? undefined : chatPermission(sp(key), pj(key)));
const agentRun = (t: Task): { project: string } | undefined => (t.routine && routineById(t.routine)?.agent && !(routineById(t.routine)?.quiet && saidNothing(t)) ? { project: AGENT_CHAT } : undefined);
type InOpen = { room?: string; quiet?: boolean; shots?: boolean; flat?: boolean; checklist?: boolean };
const roomOfRoute = (r: any) => (typeof r?.room === "string" ? chatChannel(r.room.trim().replace(/^<#|>$/g, "")) : undefined);
const inOpen = (r: any): InOpen => ({
  ...(roomOfRoute(r) ? { room: roomOfRoute(r) } : {}),
  ...(r?.quiet === true ? { quiet: true } : {}),
  ...(r?.shots === false ? { shots: false } : {}),
  ...(r?.thread === false ? { flat: true } : {}),
  ...(r?.checklist === false ? { checklist: false } : {}),
});
export const openHow = (r: any, channel?: string): InOpen => {
  const said = inOpen(r);
  if (viaOf(said.room ?? channel) !== "telegram") return said;
  return {
    ...said,
    ...(r?.quiet === false ? {} : { quiet: true }),
    ...(r?.shots === true ? {} : { shots: false }),
    ...(r?.thread === true ? {} : { flat: true }),
    ...(r?.checklist === true ? {} : { checklist: false }),
  };
};
const farAgentJobs = () => allTasks().filter((t) => !!t.host && !!t.agent);
const resultChannel = (id: string) => jobChannel(taskById(id));
const agentChannel = (key: string) => {
  const reply = answering.get(key);
  const at = reply ? state.captain.findIndex((m) => m.id === reply && inChat(m, key)) : -1;
  const after = state.captain[at]?.after;
  if (after) return resultChannel(after);
  for (let i = (at < 0 ? state.captain.length : at) - 1; i >= 0; i--) {
    const m = state.captain[i];
    if (inChat(m, key) && m.from === "me") return m.discord?.channel;
  }
};
const inRoom = (t: Task, channel: string | undefined) => {
  const a = jobAgent(t);
  if (webhookRoot(t)) return !!channel && jobChannel(t) === channel;
  return !!a && (!channel || (a.room || a.channel) === channel || jobChannel(t) === channel);
};
const projectOf = (key: string): (Pick<Project, "id" | "space" | "name" | "folder"> & { host?: string; hostName?: string }) | undefined =>
  pid(key) ? (worlds.get(key)?.projects ?? projectsShown(sp(key))).find((p) => p.id === pid(key) && p.space === sp(key)) : undefined;
const localFolder = (key: string) => {
  const p = projectOf(key);
  return isSim(key) || p?.host ? undefined : p?.folder;
};
export const inChat = (m: CaptainMessage, key: string) => m.space === sp(key) && (m.project ?? undefined) === pj(key);
const sessionDir = (key: string) => `${engine.info.dataDir}/sessions/captain-${key.replace(/[~:]/g, "-")}`;
const agentOf = (space: string) => `captain:${space}`;
const queues = new Map<string, { text: string; note?: string; replyId: string; cwd?: string; isolate?: boolean; event?: Event; again?: boolean }[]>();
type Event = "fork" | "project";
const followUps = new Map<string, number>();
const busy = new Set<string>();
const texts = new Map<string, string>();
const errors = new Map<string, string>();
const settled = new Map<string, () => void>();
const accountOf = new Map<string, string>();
const statsOf = new Map<string, any>();
const genOf = new Map<string, { ms: number; at?: number }>();
type SentHeader = { forks?: string; memory?: string; rules?: string; projects?: string; repos?: string; routines?: string; spaces?: string; model?: string; notes?: string; guards?: string; recap: boolean };
const notesOf = new Map<string, string>();
const sentOf = new Map<string, SentHeader>();
const reposOf = new Map<SpaceId, { at: number; list: string[] }>();
async function refreshRepos(space: SpaceId) {
  const had = reposOf.get(space);
  if (had && Date.now() - had.at < 5 * 60_000) return;
  const root = spaceById(space).folder;
  const home = folderKey(expand("~"));
  const list = root && folderKey(expand(root)) !== home ? await fsRepos(expand(root)).catch(() => had?.list ?? []) : [];
  reposOf.set(space, { at: Date.now(), list });
}
const isolateOf = new Map<string, boolean | undefined>();
const attached = new Set<string>();
const IDLE_CLEAR_MS = 60 * 60_000;
const MAX_SESSION_TOKENS = 24_000;
const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();
const clearWanted = new Set<string>();

const SENT_KEY = (space: string) => `ondra.mainSent.${space}`;
function keepSent(space: string, s: SentHeader | undefined) {
  if (isSim(space)) return;
  try {
    if (s && !s.recap) localStorage.setItem(SENT_KEY(space), JSON.stringify(s));
    else localStorage.removeItem(SENT_KEY(space));
  } catch {
  }
}
function keptSent(space: string): SentHeader | undefined {
  try {
    const raw = localStorage.getItem(SENT_KEY(space));
    return raw ? { ...(JSON.parse(raw) as SentHeader), recap: false } : undefined;
  } catch {
    return undefined;
  }
}

const [thoughtsAll, setThoughtsAll] = createSignal<Record<string, string>>({});
export const mainThought = (key: string) => {
  if (farOf(sp(key))) return [...(farChat(key) ?? [])].reverse().find((m) => m.pending)?.thought ?? "";
  return thoughtsAll()[key] ?? "";
};
const thoughtBy = new Map<string, string>();
export const thoughtOf = (key: string, replyId: string) => (!farOf(sp(key)) && thoughtBy.get(key) === replyId ? (thoughtsAll()[key] ?? "") : "");
const farChat = (key: string) => {
  const host = farOf(sp(key));
  return host ? mirror.hosts[host]?.chat?.filter((m) => inChat(m, key)) : undefined;
};
export const STEP_MARK = "\u0000step:";
const [draftsAll, setDraftsAll] = createSignal<Record<string, { id: string; text: string }>>({});
const answering = new Map<string, string>();
export const mainAnswering = (space: string, replyId: string) => answering.set(space, replyId);
export const mainDraft = (key: string, replyId: string) => (farOf(sp(key)) ? (farChat(key)?.find((m) => m.id === replyId)?.draft ?? "") : draftsAll()[key]?.id === replyId ? draftsAll()[key].text : "");
function setDraft(key: string, text: string) {
  const id = answering.get(key) ?? "";
  const was = draftsAll()[key];
  if (was?.id !== id || was.text !== text) setDraftsAll((all) => ({ ...all, [key]: { id, text } }));
}
function keepPartial(key: string, replyId: string) {
  const text = ((draftsAll()[key]?.id === replyId ? draftsAll()[key].text : "") || prose(texts.get(key) ?? "")).trim();
  if (text) setState("captain", (m) => m.id === replyId, "partial", text);
}
function addThought(key: string, delta: string) {
  if (!delta) return;
  setThoughtsAll((all) => ({ ...all, [key]: ((all[key] ?? "") + delta).slice(-40_000) }));
}

export function throwThought(text: string, spaceId: SpaceId, opts: { cwd?: string; isolate?: boolean; project?: string; note?: string; discord?: CaptainMessage["discord"]; ids?: { me?: string; reply?: string }; account?: string; endNote?: string } = {}): string {
  const t = text.trim();
  if (!t) return "";
  track("message_sent", { where: "main" });
  const project = opts.project || undefined;
  const host = farOf(spaceId);
  if (host) return sayFar(host, t, spaceId, project, isAgentChat(chatKey(spaceId, project)) ? { note: opts.note, discord: opts.discord, endNote: opts.endNote, ...(opts.account ? { account: opts.account } : {}) } : undefined);
  const space = chatKey(spaceId, project);
  const me: CaptainMessage = { id: opts.ids?.me ?? uid("c"), at: Date.now(), space: spaceId, project, from: "me", text: t, ...(opts.discord ? { discord: opts.discord } : {}) };
  const reply: CaptainMessage = { id: opts.ids?.reply ?? uid("c"), at: Date.now(), space: spaceId, project, from: "captain", pending: true };
  setState("captain", (list) => trimChats([...list, me, reply]));
  followUps.set(space, 0);
  queues.set(space, [...(queues.get(space) ?? []), { text: t, note: opts.note, replyId: reply.id, cwd: opts.cwd, isolate: opts.isolate }]);
  void pump(space);
  return reply.id;
}

export { userParked } from "./jobs";

export function endChat(t: Task): { project?: string; space?: SpaceId } | undefined {
  if (webhookRoot(t)) return !t.parentId && jobChannel(t) ? { project: AGENT_CHAT } : undefined;
  const owners = state.captain.filter((m) => (m.routes ?? []).some((r) => r.kind === "new" && r.taskId === t.id));
  const own = owners.filter((m) => m.space === t.space);
  const m = t.agent ? (own.find((x) => x.project === AGENT_CHAT) ?? owners.find((x) => x.project === AGENT_CHAT)) : (own.find((x) => x.project && x.project !== AGENT_CHAT) ?? own[0] ?? owners[0]);
  if (!m) return t.agent ? agentRun(t) : undefined;
  return { project: m.project, ...(m.space !== t.space ? { space: m.space } : {}) };
}

function endedBatch(t: Task): Task[] {
  const jobs = groupOf(t);
  if (jobs.length < 2) return [t];
  const ids = new Set(jobs.map((x) => x.id));
  const heard = Math.max(0, ...state.captain.filter((m) => m.after && ids.has(m.after)).map((m) => m.at));
  const batch = jobs.filter((x) => (x.status === "done" || x.status === "failed") && (x.finishedAt ?? 0) > heard);
  return batch.includes(t) ? batch : [...batch, t];
}

function jobEnded(t: Task) {
  if (t.parentId || t.answer) return;
  if (t.self) return void setTimeout(() => void settleChecks(), 1500);
  void digestJob(t);
  const from = endChat(t);
  if (!from) return;
  const webhook = webhookRoot(t);
  if (!webhook && groupGoing(t)) return;
  const destination = jobChannel(t);
  const batch = webhook ? [t] : endedBatch(t).filter((x) => !webhookRoot(x) && jobChannel(x) === destination);
  if (!t.agent) keepJobResult(t, undefined, batch);
  const home = from.space ?? t.space;
  if (farOf(home)) return;
  const space = chatKey(home, from.project);
  const handed = from.project ? requestsOf(space).find((q) => batch.some((x) => q.jobs.has(x.id)))?.ask : undefined;
  if (!webhook) {
    const n = (followUps.get(space) ?? 0) + 1;
    if (n > 6) return;
    followUps.set(space, n);
  }
  const asked = userFollowUps(home, batch.map((x) => x.id), destination);
  const chat = state.captain.filter((m) => m.space === home && (m.project ?? undefined) === from.project);
  const sentBack = chat.slice(chat.map((m) => m.from).lastIndexOf("me") + 1).some((m) => m.after && (m.routes ?? []).some((r) => r.kind === "append" && r.taskId === t.id));
  const room = Math.floor(3500 / batch.length);
  const part = (x: Task) => {
    const { said, blocks } = reportOf(x);
    const evidence = jobReport(x).blocks.flatMap((b) => (b.type === "evidence" ? b.items.map((i) => `${i.kind}: ${i.ref}`) : [])).slice(-8);
    const own = toFork(x);
    return [
      `Fork ${x.id} "${x.title}" ${x.status === "done" ? "finished" : "failed"}.`,
      x.status === "done" ? `Summary: ${x.summary ?? ""}` : `Error: ${x.error ?? ""}`,
      x.unverified?.length ? `Not verified: ${x.unverified.join("; ")}` : "",
      evidence.length ? `Evidence: ${evidence.join(" | ")}` : "",
      said ? `What it reported:\n${said.slice(-room)}` : "",
      blocks.length ? `Its result blocks:\n${blocks.slice(batch.length > 1 ? -4 : -10).join("\n")}` : "",
      own.length ? `The user's own words to this fork (its question cards and its thread, in order; the latest decides what they want now):\n${own.map((q) => `- ${q}`).join("\n")}\nWhat it was asked there and its result covers is done: start new work for one of them only when you checked it is still missing now (its PR, the code on main), never from a screenshot or a line from before the fork finished.` : "",
      userParked(x) ? "The user ended or stopped this work themselves. Its row shows what came out; say in one line what is left, if anything, then stop: no new fork to carry it on and no append to it until the user asks." : "",
      ...[...endNotes].map((fn) => fn(x)),
    ].filter(Boolean).join("\n");
  };
  const root = groupRoot(t);
  const text = [
    handed?.via === "main" ? `Main handed this project the user's request: "${handed.text}". Finish it here; when nothing is left, the jobs' results go back to main on their own.` : "",
    batch.length > 1 ? `The jobs of "${root.title}" have all ended (${batch.length}). Report them to the user as one result, not job by job.` : "",
    ...batch.map(part),
    asked.length ? `User follow-ups since then (answer every question in them, the 왜 first):\n${asked.map((q) => `- ${q}`).join("\n")}` : "",
    sentBack ? "You already sent this fork back once since the user last spoke. Stop here: no append to it until the user asks; say in one line what is still open, if anything." : "",
    ((next) => (next.length ? `Already handed this result automatically (they build on it): ${next.map((x) => `${x.id} "${x.title}"`).join(", ")}. Don't append it to them again.` : ""))(
      state.tasks.filter((x) => x.after?.includes(t.id)),
    ),
  ].filter(Boolean).join(batch.length > 1 ? "\n\n" : "\n");
  const reply: CaptainMessage = { id: uid("c"), at: Date.now(), space: home, project: from.project, from: "captain", pending: true, after: t.id };
  setState("captain", (list) => trimChats([...list, reply]));
  queues.set(space, [...(queues.get(space) ?? []), { text, replyId: reply.id, event: "fork" }]);
  void pump(space);
}

export function toFork(t: Pick<Task, "entries" | "ask">): string[] {
  return t.entries
    .slice(1)
    .flatMap((e) => (e.kind === "user" && !e.by ? [e.text.trim()] : []))
    .filter((m) => m && m !== t.ask.trim() && !notTheUser(m))
    .slice(-5)
    .map((m) => (m.length > 300 ? `${m.slice(0, 300)}…` : m));
}

function reportOf(t: Task): { said: string; blocks: string[] } {
  const { said, blocks } = jobReport(t);
  return { said, blocks: blocks.map(blockLine).filter(Boolean).slice(-10) };
}

function userFollowUps(spaceId: SpaceId, jobIds: string[], channel?: string): string[] {
  const out: string[] = [];
  for (const chatMsgs of [...new Set(state.captain.filter((m) => m.space === spaceId).map((m) => m.project ?? ""))].map((p) => state.captain.filter((m) => m.space === spaceId && (m.project ?? "") === p))) {
    chatMsgs.forEach((m, i) => {
      if (m.from !== "captain" || m.after || !(m.routes ?? []).some((r) => r.kind === "append" && jobIds.includes(r.taskId))) return;
      const me = chatMsgs.slice(0, i).reverse().find((x) => x.from === "me");
      if (channel && me?.discord?.channel !== channel) return;
      if (me?.text && !out.includes(me.text.trim())) out.push(me.text.trim().slice(0, 400));
    });
  }
  return out.slice(-5);
}

function projectForFolder(space: SpaceId, dir?: string) {
  if (!dir || !absoluteFolder(expand(dir), engine.info.home)) return undefined;
  const base = slashes(expand(spaceById(space).folder || "")).replace(/\/+$/, "");
  const full = slashes(repoHome(expand(dir)));
  if (!base || folderKey(base) === folderKey(expand("~")) || !folderKey(full).startsWith(`${folderKey(base)}/`) || full.split("/").includes("..")) return undefined;
  const top = `${base}/${full.slice(base.length + 1).split("/")[0]}`;
  if (/^\./.test(top.split("/").pop() ?? "")) return undefined;
  const have = projectsIn(space).find((p) => folderKey(expand(p.folder)) === folderKey(top));
  return have ?? projectById(addProject(space, top), space);
}

function blockLine(b: Block): string {
  const x = b as unknown as { type: string; say?: string; [k: string]: any };
  const label = x.label ?? x.title ?? "";
  const say = x.say ? ` — ${x.say}` : "";
  const line = (() => {
    switch (x.type) {
      case "checklist":
        return `[${label || "checklist"}] ${(x.items ?? []).map((i: any) => `${i.done ? "✓" : "○"} ${i.label ?? i.text ?? ""}`).join(" · ")}`;
      case "evidence":
        return `[evidence] ${(x.items ?? []).map((i: any) => `${i.kind}: ${i.ref}${i.ok === false ? " (failed)" : ""}`).join(" · ")}`;
      case "link":
        return `[link] ${x.title ?? ""} ${x.ref ?? x.url ?? ""}`.trim();
      case "table":
        return `[table${label ? ` ${label}` : ""}] ${JSON.stringify({ columns: x.columns, rows: (x.rows ?? []).slice(0, 10) })}`;
      case "metric":
        return `[${label}] ${x.value}${x.delta ? ` (${x.delta})` : ""}`;
      case "compare":
        return `[${label}] ${x.before} → ${x.after}${x.unit ? ` ${x.unit}` : ""}`;
      case "tests":
        return `[tests] ${(x.suites ?? []).map((s: any) => `${s.name}: ${s.pass} pass${s.fail ? `, ${s.fail} fail` : ""}`).join(" · ")}${(x.failures ?? []).length ? ` · failures: ${(x.failures ?? []).map((f: any) => f.name).join(", ")}` : ""}`;
      case "options":
        return `[options${label ? ` ${label}` : ""}] ${(x.options ?? []).map((o: any) => `${o.chosen ? "★ " : ""}${o.name}${o.note ? ` (${o.note})` : ""}`).join(" · ")}${x.why ? ` — ${x.why}` : ""}`;
      case "timeline":
        return `[${label || "timeline"}] ${(x.items ?? []).map((i: any) => `${i.state === "done" ? "✓" : i.state === "now" ? "▶" : "○"} ${i.label}`).join(" · ")}`;
      case "text":
        return `[text] ${x.text ?? ""}`;
      case "shot":
        return `[picture] ${x.path ?? ""}${x.caption ? ` ${x.caption}` : ""}`;
      case "page":
        return `[page${label ? ` ${label}` : ""}] ${x.path ?? ""}`;
      default:
        return x.say ? `[${x.type}${label ? ` ${label}` : ""}]` : "";
    }
  })();
  return line ? `${line}${say}`.slice(0, 900) : "";
}

export function requestsOf(space: string): { ask: CaptainMessage; msgs: CaptainMessage[]; jobs: Set<string> }[] {
  const reqs: { ask: CaptainMessage; msgs: CaptainMessage[]; jobs: Set<string> }[] = [];
  const owner = new Map<string, number>();
  for (const m of state.captain.filter((x) => inChat(x, space))) {
    if (m.from === "me") {
      reqs.push({ ask: m, msgs: [], jobs: new Set() });
      continue;
    }
    const at = m.after && owner.has(m.after) ? owner.get(m.after)! : reqs.length - 1;
    if (at < 0) continue;
    reqs[at].msgs.push(m);
    for (const r of m.routes ?? []) if (r.kind === "new") {
      reqs[at].jobs.add(r.taskId);
      owner.set(r.taskId, at);
    }
  }
  return reqs;
}

function handDown(spaceId: SpaceId, projectId: string, request: string, taskIds: string[]) {
  const ask: CaptainMessage = { id: uid("c"), at: Date.now(), space: spaceId, project: projectId, from: "me", via: "main", text: request };
  const reply: CaptainMessage = { id: uid("c"), at: Date.now(), space: spaceId, project: projectId, from: "captain", relay: true, routes: taskIds.map((taskId) => ({ kind: "new" as const, taskId })) };
  setState("captain", (list) => trimChats([...list, ask, reply]));
}

const handsTo = (m: CaptainMessage, id: string) => (m.routes ?? []).some((r) => (r.kind === "new" || r.kind === "append") && r.taskId === id);

function reportUp(space: string) {
  const projectId = pid(space);
  if (!projectId) return;
  const reqs = requestsOf(space);
  const latest = reqs[reqs.length - 1];
  for (const q of reqs) {
    const last = q.ask;
    if (last.via !== "main" || last.reported || Date.now() - last.at > 86_400_000) continue;
    if (!q.msgs.length || q.msgs.some((m) => m.pending)) continue;
    const jobs = [...q.jobs].map((id) => taskById(id)).filter((t): t is Task => !!t);
    if (jobs.some((t) => t.status !== "done" && t.status !== "failed")) continue;
    if (allDecisions().some((d) => (q === latest && d.taskId === `main:${space}`) || jobs.some((t) => t.id === d.taskId))) continue;
    setState("captain", (m) => m.id === last.id, "reported", true);
    const answers = q.msgs.flatMap((m) => (m.routes ?? []).flatMap((r) => (r.kind === "answer" && r.text.trim() ? [r.text.trim()] : []))).slice(-2).join("\n\n").slice(-3000);
    const reported = jobs
      .map((t) => {
        const { said, blocks } = reportOf(t);
        const body = [said.slice(-2500), ...blocks].filter(Boolean).join("\n");
        return body ? `${t.title}:\n${body}` : "";
      })
      .filter(Boolean)
      .join("\n\n");
    const asked = userFollowUps(sp(space), jobs.map((t) => t.id));
    const proj = projectById(projectId);
    const rowInMain = (id: string) => state.captain.some((m) => m.space === sp(space) && !m.project && handsTo(m, id));
    const text = [
      `Project "${proj?.name ?? projectId}" finished the request you handed it: "${last.text}".`,
      jobs.length ? `Jobs: ${jobs.map((t) => `${t.id} "${t.title}" ${t.status}${t.status === "failed" ? ` — ${t.error ?? ""}` : t.summary ? ` — ${t.summary}` : ""}${rowInMain(t.id) ? "" : " (no row in your chat)"}`).join(" | ")}` : "",
      answers ? `What the project reported:\n${answers}` : "",
      reported ? `What the jobs reported:\n${reported}` : "",
      asked.length ? `User follow-ups since then (answer every question in them, the 왜 first):\n${asked.map((x) => `- ${x}`).join("\n")}` : "",
    ].filter(Boolean).join("\n");
    const main = chatKey(sp(space));
    const reply: CaptainMessage = { id: uid("c"), at: Date.now(), space: sp(space), from: "captain", pending: true, up: projectId };
    setState("captain", (list) => trimChats([...list, reply]));
    queues.set(main, [...(queues.get(main) ?? []), { text, replyId: reply.id, event: "project" }]);
    void pump(main);
  }
}

let sweeping: ReturnType<typeof setInterval> | undefined;
export function startRelaySweep() {
  if (sweeping) return;
  const sweep = () => {
    for (const p of state.projects ?? []) {
      const key = chatKey(p.space, p.id);
      if (!busy.has(key)) reportUp(key);
    }
  };
  setTimeout(sweep, 15_000);
  sweeping = setInterval(sweep, 60_000);
}

const endNotes = new Set<(t: Task) => string | undefined>();
export function onJobEndNote(fn: (t: Task) => string | undefined): () => void {
  endNotes.add(fn);
  return () => endNotes.delete(fn);
}

const saidHooks = new Set<(replyId: string) => void>();
export function onMainSaid(fn: (replyId: string) => void): () => void {
  saidHooks.add(fn);
  return () => saidHooks.delete(fn);
}

async function pump(space: string) {
  if (busy.has(space)) return;
  busy.add(space);
  try {
    for (let next = queues.get(space)?.shift(); next; next = queues.get(space)?.shift()) {
      try {
        isolateOf.set(space, next.isolate);
        answering.set(space, next.replyId ?? "");
        if (isAgentChat(space)) await freshSession(space);
        const { reply, routes } = await routeWithRetry(space, next.text, next.cwd, next.event, next.note, next.again);
        setState("captain", (m) => m.id === next.replyId, (m) => ({ pending: false, partial: undefined, routes, reply, took: Date.now() - m.at, at: Date.now() }));
        setDraft(space, "");
        if (!isAgentChat(space)) keepResult(next.replyId);
        if (next.replyId) for (const fn of saidHooks) fn(next.replyId);
        if (pid(space)) reportUp(space);
      } catch (e) {
        logError("main", `${space} answer failed: ${e instanceof Error ? e.message : String(e)}`);
        keepPartial(space, next.replyId);
        setState("captain", (m) => m.id === next.replyId, { pending: false, error: e instanceof Error ? e.message : String(e) });
        setDraft(space, "");
        if (next.replyId) for (const fn of saidHooks) fn(next.replyId);
        if (pid(space)) reportUp(space);
      }
    }
  } finally {
    busy.delete(space);
    if (clearWanted.delete(space)) void clearSession(space);
  }
}

async function routeWithRetry(space: string, text: string, cwd?: string, event?: Event, note?: string, again?: boolean): Promise<{ reply: string; routes: Route[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await route(space, text, cwd, event, note, again);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt === 0 && msg === SILENT_ERROR) {
        logInfo("main", `${space} sending again after the silent engine`);
        continue;
      }
      if (attempt < 8 && isNetError(msg)) {
        keepPartial(space, answering.get(space) ?? "");
        again = !event;
        await waitOnline(attempt + 1);
        continue;
      }
      const held = accountOf.get(space);
      const calmer = held && attempt < 3 ? easier(mainEffort(held), msg) : undefined;
      if (held && calmer) {
        const model = mainModel(held);
        if (model) updateAccount(held, (a) => void (a.efforts = { ...(a.efforts ?? {}), [model]: splitMode(effortFor(held, model)).effort || calmer }));
        toast(tr("빠른 속도를 쓸 수 없어서 보통 속도로 바꿨어요"));
        agentKill(agentOf(space));
        markDead(agentOf(space));
        continue;
      }
      if (attempt < 3 && isModelError(msg) && mainModel(accountOf.get(space)) === modelFor(accountOf.get(space) ?? "")) {
        const acc = accountOf.get(space)!;
        const next = await nextModel(acc, failedModelIn(msg) ?? modelFor(acc));
        if (next) {
          agentKill(agentOf(space));
          markDead(agentOf(space));
          continue;
        }
      }
      if (attempt === 0 && isRefusal(msg) && (await freshSession(space))) {
        note = note?.replace(/<recent-talk>[\s\S]*?<\/recent-talk>/g, "(left out)");
        continue;
      }
      const acc = accountOf.get(space);
      if (acc && isSignedOut(msg)) {
        updateAccount(acc, (a) => (a.signedOut = Date.now()));
        if (attempt < 3 && autoMain(space) && spareAccount(sp(space), acc, mainPick(space))) {
          await moveMain(space);
          continue;
        }
      }
      if (acc && hitLimit(msg, acc)) {
        markLimited(acc);
        if (attempt < 3 && autoMain(space) && spareAccount(sp(space), acc, mainPick(space))) {
          await moveMain(space);
          continue;
        }
      }
      throw new Error(explain(msg));
    }
  }
}

const warmedAt = new Map<string, number>();
export async function warmMain(spaceId: SpaceId, project?: string, force = false): Promise<{ warmed: boolean; cacheWrite?: number; skipped?: string; error?: string }> {
  if (farOf(spaceId)) return { warmed: false, skipped: "another device" };
  const space = chatKey(spaceId, project);
  if (busy.has(space)) return { warmed: false, skipped: "busy" };
  if (!force && Date.now() - (warmedAt.get(space) ?? 0) < 3 * 60_000) return { warmed: false, skipped: "recent" };
  for (let i = 0; i < 40 && !(engine.checked && engine.ready); i++) await new Promise((r) => setTimeout(r, 250));
  warmedAt.set(space, Date.now());
  try {
    await ensureCaptain(space);
    if (busy.has(space)) return { warmed: false, skipped: "busy" };
    const r = await request(agentOf(space), { type: "warm" }, 60_000);
    if (!r?.warmed) warmedAt.delete(space);
    return r;
  } catch (e) {
    warmedAt.delete(space);
    return { warmed: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const sigOf = new Map<string, string>();
export async function mainTools(): Promise<string[]> {
  const all = await workerExtensions();
  const lazy = all.find((e) => leaf(e) === "lazy-core.ts");
  const names = new Set(["hooks.ts", "web.ts", "skills.ts", "memory.ts", "jobs.ts", "secrets.ts", "ondra.ts", "discord.ts", "use.ts", "codemode.ts", "mode.ts"]);
  const direct = all.filter((e) => names.has(leaf(e))).flatMap((e) => ["--extension", e]);
  if (!lazy) return ["--exclude-tools", "edit,write,memory_save,memory_forget", ...direct];
  return ["--no-builtin-tools", "--exclude-tools", "memory_save,memory_forget", "--extension", lazy, ...direct, ...WORKER_TOOLS, ...(direct.some((e) => leaf(e) === "codemode.ts") ? ["--tools", "+codemode"] : [])];
}
async function instructionSig(dir: string): Promise<string> {
  const dirs = instructionFolders(dir);
  dirs.push(`${engine.info.home}/.pi/agent`);
  const parts = await Promise.all(
    dirs.flatMap((d) => ["AGENTS.md", "CLAUDE.md"].map((f) => fsRead(`${d}/${f}`).then((r) => (r.text ? `${d}/${f}:${r.text}` : "")).catch(() => ""))),
  );
  return parts.filter(Boolean).join("\n");
}
const folderOf = (space: string) => expand(localFolder(space) || spaceById(sp(space)).folder || "~");

const promptSig = () => {
  let h = 0;
  for (let i = 0; i < CAPTAIN_SYSTEM.length; i++) h = (h * 31 + CAPTAIN_SYSTEM.charCodeAt(i)) | 0;
  return h.toString(36);
};
const mainEffort = (accountId: string | undefined) => {
  const model = mainModel(accountId);
  const own = accountId && withoutPersist(effortFor(accountId, model));
  return accountId ? runMode(accountId, model, own || "low") : "low";
};
export function mainModel(accountId: string | undefined): string | undefined {
  const acc = state.accounts.find((a) => a.id === accountId);
  return (!isDirect(acc) && state.settings.captainModel) || (accountId ? modelFor(accountId) : undefined);
}
export async function mainToolArgs(accountId: string | undefined): Promise<string[]> {
  return canUseTools(accountId, mainModel(accountId)) ? mainTools() : ["--no-tools"];
}
const mainPick = (space: string) => (isAgentChat(space) ? agentPick(sp(space), agentChannel(space)) : undefined) ?? state.accountPick?.[sp(space)] ?? "auto";
const wantedAccount = (space: string): string | undefined => {
  const pick = mainPick(space);
  if (!isAutoPick(pick) && accountById(pick)?.space === sp(space)) return pick;
  const cur = accountOf.get(space);
  const a = cur ? accountById(cur) : undefined;
  const wanted = state.modelPick?.[sp(space)];
  if (cur && wanted && !offers(cur, wanted)) {
    const to = chooseAccount(sp(space), projectOf(space)?.name ?? "", pick);
    if (to && offers(to, wanted)) return to;
  }
  if (!autoOf(pick) || (a && fitsPick(servicesOf(a), pick))) return cur;
  return chooseAccount(sp(space), projectOf(space)?.name ?? "", pick) || cur;
};
const startSig = async (dir: string, skills: string, space: string) => {
  const id = wantedAccount(space);
  return `${id}\n${mainModel(id)}\n${mainEffort(id)}\n${await instructionSig(dir)}\n${(await mainToolArgs(id)).join(" ")}\n${promptSig()}\n${skills}\n${await mcpSig(sp(space))}`;
};
export async function restartIfStale(space: string): Promise<boolean> {
  if (busy.has(space)) return false;
  return restartStale(space, (await skillScope(sp(space))).signature);
}
async function restartStale(space: string, skills: string): Promise<boolean> {
  const agent = agentOf(space);
  if (!isAlive(agent) || !attached.has(space) || !sigOf.has(space)) return false;
  if ((await startSig(folderOf(space), skills, space)) === sigOf.get(space)) return false;
  clearExtensionUi(`main:${space}`);
  const gone = new Promise<void>((done) => {
    listen(agent, { event() {}, exit: () => done() });
    setTimeout(done, 3000);
  });
  await agentKill(agent);
  await gone;
  markDead(agent);
  attached.delete(space);
  errors.delete(space);
  sigOf.delete(space);
  return true;
}

const MAIN_CMD_MS = 30_000;
const MAIN_CALLS = 10;
type Turn = { text: string; calls: number; misses: number; nudged: boolean; cmds: Map<string, { command: string; at: number; stopped?: boolean }> };
const turnOf = new Map<string, Turn>();
const steerMain = (space: string, message: string) => void request(agentOf(space), { type: "steer", message }).catch(() => {});
const scripts = new Set<string>();
function guardTurn(space: string, ev: any) {
  const t = turnOf.get(space);
  if (!t) return;
  const id = String(ev.toolCallId ?? "");
  const tool = String(ev.toolName ?? "");
  if (ev.parentToolCallId && scripts.has(String(ev.parentToolCallId))) {
    if (ev.type === "tool_execution_start" && tool === "bash" && typeof ev.args?.command === "string") t.cmds.set(id, { command: ev.args.command, at: Date.now() });
    else if (ev.type !== "tool_execution_start") t.cmds.delete(id);
    return;
  }
  if (tool === "codemode") {
    if (ev.type === "tool_execution_start") scripts.add(id);
    else scripts.delete(id);
  }
  if (ev.type === "tool_execution_start") {
    t.calls++;
    if (tool === "bash" && typeof ev.args?.command === "string") t.cmds.set(id, { command: ev.args.command, at: Date.now() });
  } else {
    t.cmds.delete(id);
    if (ev.isError && tool !== "bash") t.misses++;
  }
  if (t.nudged || (t.calls < MAIN_CALLS && t.misses < 2)) return;
  t.nudged = true;
  steerMain(
    space,
    `(Ondra) ${t.calls} tool calls on this message so far. The message you are answering: «${t.text.slice(0, 300)}». Send your route block now: answer what you know, and hand anything that needs more work to a fork (kind "new").`,
  );
}
const MAIN_SILENT_MS = 4 * 60_000;
export const SILENT_ERROR = "메인이 4분 넘게 아무 응답이 없어서 멈췄어요. 다시 보내 주세요.";
const heardAt = new Map<string, number>();
function watchCommands(space: string) {
  const t = turnOf.get(space);
  if (!t) return;
  const now = Date.now();
  if (!t.cmds.size && now - (heardAt.get(space) ?? now) > MAIN_SILENT_MS) {
    turnOf.delete(space);
    const agent = agentOf(space);
    agentKill(agent);
    markDead(agent);
    errors.set(space, SILENT_ERROR);
    logWarn("main", `${space} engine silent for 4 minutes: restarted`);
    settled.get(space)?.();
    return;
  }
  for (const [id, c] of t.cmds) {
    if (c.stopped || now - c.at < MAIN_CMD_MS) continue;
    c.stopped = true;
    const others = [...t.cmds].filter(([k]) => k !== id).map(([, x]) => x.command);
    const arg = shellArg(c.command, others);
    if (!arg) continue;
    void agentStopCommand(agentOf(space), "bash", arg)
      .catch(() => 0)
      .then((n) => {
        if (!n || turnOf.get(space) !== t) return;
        const cmd = c.command.replace(/\s+/g, " ").trim();
        steerMain(space, `(Ondra) Stopped \`${cmd.length > 120 ? `${cmd.slice(0, 120)}…` : cmd}\` after ${MAIN_CMD_MS / 1000}s. You answer and hand work on: anything that runs long is a fork (kind "new"). The message: «${t.text.slice(0, 300)}».`);
      });
  }
}

const stepsOf = new Map<string, string>();
const hostedOpenBy = new Map<string, Set<string>>();
const hostedOpen = (space: string) => hostedOpenBy.get(space) ?? (hostedOpenBy.set(space, new Set()), hostedOpenBy.get(space)!);
function noteStep(space: string, ev: any) {
  const id = `${space}:${ev.toolCallId ?? ""}`;
  if (ev.type === "tool_execution_start") {
    const done = mainStep(String(ev.toolName ?? ""), ev.args ?? {}, true);
    if (done) stepsOf.set(id, done);
  }
  const step = ev.type === "tool_execution_start" ? mainStep(String(ev.toolName ?? ""), ev.args ?? {}, false) : stepsOf.get(id);
  if (ev.type === "tool_execution_end") stepsOf.delete(id);
  if (!step) return;
  const m = [...state.captain].reverse().find((x) => inChat(x, space) && x.pending);
  if (!m) return;
  if (ev.type === "tool_execution_start") setState("captain", (x) => x.id === m.id, "step", step);
  else {
    setState("captain", (x) => x.id === m.id, (x) => ({ step: undefined, steps: x.steps?.includes(step) ? x.steps : [...(x.steps ?? []), step].slice(-30) }));
    addThought(space, `\n\n${STEP_MARK}${step}\n\n`);
  }
}
const stepName = (s: unknown, n = 24) => {
  const x = String(s ?? "").replace(/\s+/g, " ").trim();
  return x.length > n ? `${x.slice(0, n - 1)}…` : x;
};
export function mainStep(tool: string, args: any, done: boolean): string | undefined {
  if (tool === "jobs_search") {
    const q = stepName(args?.query);
    return q ? (done ? `작업 찾음 · ${q}` : `작업 찾는 중 · ${q}`) : done ? "작업 목록 봄" : "작업 목록 보는 중";
  }
  if (tool === "job_read") {
    const name = stepName(taskById(String(args?.id ?? ""))?.title ?? args?.id, 30);
    return done ? `작업 살펴봄 · ${name}` : `작업 살펴보는 중 · ${name}`;
  }
  const pick = (busy: string, did: string, what: string) => (what ? `${done ? did : busy} · ${what}` : undefined);
  if (tool === "memory_search") return pick("기억 찾는 중", "기억 찾음", stepName(args?.query, 30));
  if (tool === "web_search" || tool === "web_lookup") return pick("웹에서 찾는 중", "웹에서 찾음", stepName(args?.query, 30));
  if (tool === "web_fetch") {
    let site = String(args?.url ?? "");
    try { site = new URL(site).hostname.replace(/^www\./, ""); } catch {  }
    return pick("페이지 읽는 중", "페이지 읽음", stepName(site, 30));
  }
  if (tool === "skill") return pick("스킬 읽는 중", "스킬 읽음", stepName(args?.query, 30));
  if (tool === "read") return pick("파일 읽는 중", "파일 읽음", stepName(String(args?.path ?? "").split("/").pop(), 30));
  if (tool === "grep" || tool === "find" || tool === "ls") return pick("파일 찾는 중", "파일 찾음", stepName(args?.pattern ?? args?.path, 30));
  if (tool === "bash") return pick("명령 실행 중", "명령 실행함", stepName(args?.command, 30));
  if (tool === "codemode") return done ? "여러 단계 한 번에 함" : "여러 단계 한 번에 하는 중";
  return undefined;
}

const autoMain = (space: string) => isAutoPick(mainPick(space));
const freshNext = new Set<string>();
async function moveMain(space: string) {
  clearExtensionUi(`main:${space}`);
  const agent = agentOf(space);
  const gone = new Promise<void>((done) => {
    listen(agent, { event() {}, exit: () => done() });
    setTimeout(done, 3000);
  });
  await agentKill(agent);
  await gone;
  markDead(agent);
  attached.delete(space);
  errors.delete(space);
  sigOf.delete(space);
  freshNext.add(space);
}

async function ensureCaptain(space: string) {
  const agent = agentOf(space);
  const cur = accountOf.get(space);
  if (cur && isAlive(agent) && attached.has(space) && autoMain(space) && accountFull(cur) && spareAccount(sp(space), cur, mainPick(space))) await moveMain(space);
  const skills = await skillScope(sp(space));
  if (isAlive(agent) && attached.has(space) && !(await restartStale(space, skills.signature))) return;
  if (!engine.checked || !engine.ready) throw new Error("엔진을 찾을 수 없습니다. 앱을 다시 설치하세요.");
  const acc = spaceAccount(sp(space), projectOf(space)?.name ?? "", isAgentChat(space) ? agentAccount(sp(space), agentChannel(space)) : undefined) ?? (worlds.has(space) ? state.accounts[0] : undefined);
  const far = splitSpaceId(sp(space))?.host;
  if (!acc && far) throw new Error(tr("{name}의 메인에 보낼 수 없어요 · 그 기기의 Ondra를 업데이트해 주세요", { name: state.settings.hosts?.find((h) => h.id === far)?.name ?? tr("기기") }));
  if (!acc) throw new Error(NO_ACCOUNT);
  accountOf.set(space, acc.id);
  const ui = extensionUi(`main:${space}`, agent, () => attached.has(space));
  listen(agent, {
    event(ev) {
      ui.event(ev);
      if (ev.type === "message_start" && ev.message?.role === "assistant") {
        texts.set(space, "");
        const g = genOf.get(space) ?? { ms: 0 };
        g.at = Date.now();
        genOf.set(space, g);
      }
      if (ev.type === "message_end" && ev.message?.role === "assistant") {
        const parts = Array.isArray(ev.message.content) ? ev.message.content : [];
        const full = parts.filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? "")).join("");
        if (full) texts.set(space, full);
        noteCall(agent, ev.message.usage);
        const g = genOf.get(space);
        if (g?.at) {
          g.ms += Date.now() - g.at;
          g.at = undefined;
        }
      }
      if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "thinking_delta") addThought(space, String(ev.assistantMessageEvent.delta ?? ""));
      if (ev.type === "message_start" && ev.message?.role === "assistant" && (thoughtsAll()[space] ?? "").trim()) addThought(space, "\n\n");
      if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "text_delta") {
        const t = (texts.get(space) ?? "") + ev.assistantMessageEvent.delta;
        texts.set(space, t);
        setLive(agent, prose(t));
        setDraft(space, draftAnswer(t));
      }
      if (ev.type === "message_end" && ev.message?.role === "assistant" && ev.message?.stopReason === "error")
        errors.set(space, String(ev.message.errorMessage ?? "모델 오류"));
      else if (ev.type === "message_end" && ev.message?.role === "assistant") errors.delete(space);
      heardAt.set(space, Date.now());
      if ((ev.type === "tool_execution_start" || ev.type === "tool_execution_end") && !isUseCall(ev)) (noteStep(space, ev), guardTurn(space, ev));
      for (const x of hostedToolEvents(ev, hostedOpen(space))) noteStep(space, x);
      if (ev.type === "agent_settled") settled.get(space)?.();
    },
    exit() {
      ui.close();
      attached.delete(space);
      markDead(agent);
      const tail = stderrOf(agent).split("\n").filter(Boolean).pop();
      errors.set(space, tail ?? "요청 처리 세션이 종료됐습니다");
      settled.get(space)?.();
    },
  });
  const space0 = spaceById(sp(space));
  const model = mainModel(acc.id);
  const lastAt = Math.max(0, ...state.captain.filter((m) => inChat(m, space) && m.from === "captain" && !m.pending && !m.error && !m.relay).map((m) => m.at));
  const fresh = freshNext.delete(space);
  const resume = !fresh && !isSim(space) && !isAgentChat(space) && Date.now() - lastAt < IDLE_CLEAR_MS;
  const args = [
    "--session-dir",
    sessionDir(space),
    ...(resume ? ["--continue"] : []),
    ...(await mainToolArgs(acc.id)),
    ...(!isSim(space) && canUseTools(acc.id, model) ? await mcpArgs(sp(space)) : []),
    "--shared-prompt-cache",
    "--no-skills",
    "--thinking",
    levelOf(mainEffort(acc.id)),
    ...[simSystem.get(space) ?? forHost(CAPTAIN_SYSTEM), instructions()].filter(Boolean).flatMap((p) => ["--append-system-prompt", p]),
    ...(model ? ["--model", model] : []),
  ];
  const cwd = expand(localFolder(space) || space0.folder || "~");
  const signature = await startSig(cwd, skills.signature, space);
  const door = isSim(space) ? [] : [...(await bridgeEnv()), ["APP_WORKER_ID", agent] as [string, string]];
  const flows: [string, string][] = engine.info.dataDir ? [["ONDRA_FLOWS_DIR", `${engine.info.dataDir}/computer/${space0.id.replace(/[^A-Za-z0-9_-]/g, "") || "home"}`]] : [];
  await agentSpawn(agent, cwd, args, [...(await accountEnv(acc.id)), ...(await spaceEnv(space0)), ["ONDRA_MAIN", "1"], ["ONDRA_MODE", mainEffort(acc.id)], ["ONDRA_SKILL_PATHS", JSON.stringify(skills.paths)], ...flows, ...door, ...guardEnv(space0.id, projectOf(space)?.folder)]);
  logInfo("main", `${space} engine started (${model || "account model"})`);
  sigOf.set(space, signature);
  markAlive(agent);
  attached.add(space);
  statsOf.delete(space);
  if (resume) {
    statsOf.set(space, await rawStats(agent).catch(() => undefined));
    sentOf.set(space, keptSent(space) ?? { recap: false });
    armIdleClear(space);
  } else {
    sentOf.set(space, { recap: true });
    keepSent(space, undefined);
    if (!isSim(space)) void sessionsPrune(sessionDir(space)).catch(() => {});
  }
}

async function freshSession(space: string): Promise<boolean> {
  clearExtensionUi(`main:${space}`);
  const agent = agentOf(space);
  sentOf.set(space, { recap: false });
  if (!isAlive(agent)) return false;
  try {
    await request(agent, { type: "new_session" }, 8000);
    statsOf.delete(space);
    sentOf.set(space, { recap: false });
    keepSent(space, undefined);
    return true;
  } catch {
    return false;
  }
}

async function clearSession(space: string) {
  const agent = agentOf(space);
  if (!isAlive(agent)) return;
  if (busy.has(space)) {
    clearWanted.add(space);
    return;
  }
  try {
    clearExtensionUi(`main:${space}`);
    await request(agent, { type: "new_session" }, 8000);
    statsOf.delete(space);
    sentOf.set(space, { recap: true });
    keepSent(space, undefined);
    void sessionsPrune(sessionDir(space)).catch(() => {});
  } catch {
  }
}

export async function resetMain(spaceId: SpaceId, project?: string) {
  const host = farOf(spaceId);
  if (host) return void (await clearFar(host, spaceId, project));
  const space = chatKey(spaceId, project);
  const agent = agentOf(space);
  clearExtensionUi(`main:${space}`);
  if (isAlive(agent)) {
    const gone = new Promise<void>((done) => {
      listen(agent, { event() {}, exit: () => done() });
      setTimeout(done, 3000);
    });
    await agentKill(agent);
    await gone;
  }
  markDead(agent);
  attached.delete(space);
  busy.delete(space);
  queues.delete(space);
  followUps.delete(space);
  statsOf.delete(space);
  sentOf.delete(space);
  keepSent(space, undefined);
  warmedAt.delete(space);
  clearTimeout(idleTimers.get(space));
  setState("captain", (l) => l.filter((m) => !inChat(m, space)));
  setState("chatCleared", (c) => ({ ...(c ?? {}), [space]: Date.now() }));
  await ensureCaptain(space);
  await request(agent, { type: "new_session" }, 8000);
  sentOf.set(space, { recap: false });
  await sessionsPrune(sessionDir(space)).catch(() => {});
  await warmMain(spaceId, project);
}

function armIdleClear(space: string) {
  clearTimeout(idleTimers.get(space));
  idleTimers.set(space, setTimeout(() => void clearSession(space), IDLE_CLEAR_MS));
}

function forksBlock(now: string, before?: string): string {
  if (now === before) return "# Forks: unchanged since the last message";
  if (!before) return `# Forks (running work, as of now)\n${now}`;
  const key = (l: string) => (l.startsWith("- ") ? l.slice(2).split(" | ")[0] : l.split(":")[0]);
  const was = new Map(before.split("\n").map((l) => [key(l), l]));
  const is = new Map(now.split("\n").map((l) => [key(l), l]));
  const changed = [...is].filter(([k, l]) => was.get(k) !== l).map(([, l]) => l);
  const gone = [...was.keys()].filter((k) => !is.has(k) && k !== "(none)");
  return [
    "# Forks: changes since the last message (the rest are as before)",
    ...changed,
    ...(gone.length ? [`no longer listed: ${gone.join(", ")}`] : []),
  ].join("\n");
}


export const FORK_ENDED = [
  "The chat already shows this fork as one row that updates by itself: its title, its own one-line summary and its screenshot, and a click opens its full result. Don't retell it: no report of what came out, what changed or how it was checked, no screenshots or blocks.",
  'When it finished as asked and nothing needs the user, add nothing: {"reply":"","routes":[]}.',
  "Otherwise add only what needs them: one short line as an \"answer\" (no blocks; a 왜 answer may take two sentences), or a route:",
  "- it failed, or stopped short of what the user asked: its row already shows the error, so say plainly what is left or what the user can do about it. Keep the fork's own words on what isn't done or wasn't checked (\"CI 결과는 기다리지 않았어요\" stays that, never \"아직 안 나왔어요\").",
  "- the user's follow-ups ask something its summary doesn't answer: answer every such question, the 왜 first.",
  "- the user's own words to the fork decide over its summary and over your reading of the request: an answer that ends it, settles for what came out or puts it off (\"종료\", \"여기까지\", \"보류\", \"그만\", \"나중에\") means nothing carries it on. Say in one line what is left, if anything, and route nothing.",
  "- what the user asked for still isn't done and the next step is clear (the next step of what they asked, a part the fork left out): route it now instead of offering it. Its row shows it, so \"reply\" stays empty or one short line.",
  "- a real choice only the user can make (intent, taste, scope, cost, anything leaving this machine): one \"ask\", your recommendation first.",
  "\"Not verified\" items stay in its result, not chased: send the fork back only for a check the user's request itself depends on (their feature really runs) that it can do here, and never for checks, evals or polish the user didn't ask for, or to re-confirm what it already reported. Don't redo finished work.",
].join("\n");

export const AGENT_ENDED = [
  "The user asked for this work on Discord, where nothing shows this fork: your line is all they hear of it. Always say how it went, never nothing: what came out, or what failed and what is left, in a line or two as a chat message (the voice note above says how), the way you'd tell a friend you finished.",
  FORK_ENDED.split("\n").slice(2).join("\n"),
].join("\n");

export const FORK_REPORT = [
  "The chat shows this fork as a row and, right under it, the fork's own closing answer as it wrote it (its words, blocks and screenshots). Don't retell or summarise it: no second report of what came out, what changed or how it was checked.",
  'When it finished as asked and nothing needs the user, add nothing: {"reply":"","routes":[]}.',
  FORK_ENDED.split("\n").slice(2).join("\n"),
].join("\n");

export const PROJECT_ENDED = [
  "The chat already shows each of these jobs as one row that updates by itself (title, the job's own one-line summary, its screenshot; a click opens the full result), here and in the project's chat. Don't retell what came out and never point the user to the project's chat. A job marked \"no row in your chat\" (a next step the project started) is the exception: give its result in one line.",
  'When the request is done as asked and nothing needs the user, add nothing: {"reply":"","routes":[]}.',
  "Otherwise add only what needs them, in one short line (no blocks): a failure or what is still open (keep the jobs' own words on what isn't done or wasn't checked: \"CI 결과는 기다리지 않았어요\" stays that, never \"아직 안 나왔어요\"), an answer to every question in the user's follow-ups the summaries don't answer (the 왜 first), or a choice only the user can make (one \"ask\", your recommendation first).",
  "Don't redo it. Route a next step only if what the user asked still needs one.",
].join("\n");

export function nowLine(now = Date.now()): string {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function context(space: string, text: string, cwd?: string, event?: Event, note?: string): string {
  const sent = sentOf.get(space) ?? { recap: true };
  const w = worlds.get(space);
  const channel = isAgentChat(space) ? agentChannel(space) : undefined;
  const mine = (w ? w.tasks : [...tasksShown(sp(space)), ...(isAgentChat(space) ? farAgentJobs() : [])]).filter((t) => (isAgentChat(space) ? inRoom(t, channel) : !t.agent && (!pid(space) || t.project === pid(space))));
  const tasks = mine.filter((t) => !t.parentId && !t.answer && !t.self && (t.status !== "done" || (t.finishedAt ?? 0) > Date.now() - 86_400_000));
  const topics = [...new Set(mine.map((t) => t.topic))];
  const forks = [
    tasks.length
      ? tasks
          .map((t) => {
            const l = lastSaid(t, w?.decisions ?? allDecisions());
            const said = l.tag === "now" ? l.text : `${l.tag}: ${l.text}`;
            return `- ${t.id} | ${t.status} | ${t.topic} | ${t.title} | ${placeOf(t)} | ${String(said ?? "").replace(/\s+/g, " ").slice(0, 200)}`;
          })
          .join("\n")
      : "(none)",
    `Topics: ${topics.join(", ") || "(none)"}`,
  ].join("\n");
  const space0 = spaceById(sp(space));
  const proj = projectOf(space);
  const far = proj?.host ? `Its folder is on ${proj.hostName ?? "another device"}, another device: its jobs run there, and you can't read its files from here (a job there can).` : "";
  const rules = [spaceRules(space0), proj ? [projectRules(proj), far].filter(Boolean).join("\n") : ""].filter(Boolean).join("\n\n");
  const projs = w ? w.projects : projectsShown(sp(space));
  const projects = projs.map((p) => `- ${p.name}: ${p.folder}${"hostName" in p && p.hostName ? ` (on ${p.hostName}, another device: its jobs run there)` : ""}`).join("\n") || "(none)";
  const taken = new Set(projs.map((p) => expand(p.folder).replace(/\/+$/, "")));
  const repos = ((w?.repos ?? reposOf.get(sp(space))?.list) ?? []).filter((r) => !taken.has(r)).map((r) => `- ${r}`).join("\n");
  const folder = proj?.folder;
  const others = chatMemories(sp(space), folder, w?.memory);
  const related = recall(unheld(others), text, { max: 6, budget: 1200, folder: (m) => !!folder && m.scope === "project" });
  const out: string[] = [];
  if (rules !== sent.rules) out.push(`# This chat${sent.rules ? " (updated)" : ""}\n${rules}`, "");
  if (projects !== sent.projects) out.push(`# Projects in this space${sent.projects ? " (updated)" : ""} (name: folder)\n${projects}`, "");
  if (repos && repos !== sent.repos) out.push(`# Repos in this space without a project${sent.repos ? " (updated)" : ""}\n${repos}`, "");
  const routines = (state.routines ?? [])
    .filter((r) => r.space === sp(space) && !r.draft && (!channel || r.agent?.channel === channel))
    .map((r) => `- ${r.id} | ${r.title} | ${r.alarm ? "alarm, " : ""}${describeWhen(r.when)} | ${r.enabled ? "on" : "off"}`)
    .join("\n");
  if (routines !== (sent.routines ?? "")) out.push(`# Routines in this space${sent.routines ? " (updated)" : ""} (id | title | when | on/off)\n${routines || "(none)"}`, "");
  const guards = w || isAgentChat(space) ? "" : guardLines();
  if (guards !== (sent.guards ?? "")) out.push(`# What code holds for the user${sent.guards ? " (updated)" : ""} (id | rule | how | where | on/off)\n${guards || "(none)"}`, "");
  out.push(forksBlock(forks, sent.forks));
  if (related.length) out.push("", "# Memory that may matter for this message", ...memoryLines(related));
  const others0 = ownSpaces().filter((s) => s.id !== sp(space));
  const deviceName = (h: string) => state.settings.hosts?.find((x) => x.id === h)?.name ?? "another device";
  const theirs0 = state.spaces.filter((s) => s.host && !state.settings.hosts?.find((x) => x.id === s.host)?.off && s.id !== sp(space));
  const spacesLine = [
    ...others0.map((s) => `- ${s.id}: ${s.label} (${s.folder})`),
    ...theirs0.map((s) => `- ${s.id}: ${s.label} on ${deviceName(s.host!)} (another device: work there runs on it)`),
  ].join("\n");
  if (spacesLine && spacesLine !== sent.spaces) out.push("", "# Other spaces (separate: open one only when the user asks, with \"reach\"; hand work to one with \"space\" on a new route)", spacesLine);
  for (const id of event ? [] : namedSpaces(text, sp(space), ownSpaces())) {
    const s = spaceById(id);
    const theirs = state.memory.filter((m) => isLive(m) && m.scope === "space" && m.space === id);
    const found = recall(theirs, text, { max: 4, budget: 700 });
    const jobs = tasksIn(id).filter((t) => !t.parentId && !t.answer && (!channel || inRoom(t, channel))).slice(-8).map((t) => `- ${t.title} [${t.status}]${t.project ? ` · ${projectById(t.project)?.name ?? ""}` : ""}`);
    const projs = projectsIn(id).map((p) => `- ${p.name}: ${p.folder}`);
    out.push("", `# The user pointed at the ${s.label} space (reach "${id}")`);
    if (found.length) out.push("Its memory that may matter:", ...memoryLines(found));
    if (projs.length) out.push("Its projects:", ...projs);
    if (jobs.length) out.push("Its recent jobs:", ...jobs);
  }
  if (sent.recap) {
    const chat = (w ? w.chat : state.captain).filter((m) => inChat(m, space));
    const at = chat.findIndex((m) => m.id === answering.get(space));
    let room: string | undefined;
    const recent = (channel && at >= 0 ? chat.slice(0, at) : chat)
      .filter((m) => {
        if (m.from === "me") room = m.discord?.channel;
        return !m.pending && (!channel || (m.after ? resultChannel(m.after) : room) === channel);
      })
      .slice(-17, -1)
      .map((m) => (m.from === "me" ? `user${m.discord ? ` (in <#${m.discord.channel}>)` : ""}: ${m.text}` : `you: ${[m.reply, ...(m.routes ?? []).map((r) => (r.kind === "answer" ? r.text : r.kind === "new" ? `[fork ${r.taskId}]` : r.kind === "append" ? `[→ ${r.taskId}]` : r.kind === "stop" ? `[stopped ${r.taskId}]` : r.kind === "ask" ? `[asked: ${r.question ?? "a question"}]` : r.kind === "remember" ? "[remembered]" : r.kind === "routine" ? (routineById(r.routineId)?.alarm ? `[alarm set: ${routineById(r.routineId)?.title ?? ""}]` : `[routine proposed: ${routineById(r.routineId)?.title ?? ""}${routineById(r.routineId)?.draft === false ? " (saved)" : ""}]`) : r.kind === "alarm" ? `[alarm rang: ${r.text}]` : r.kind === "guard" ? `[${r.how === "guard" ? "guard" : "check"} ${r.name ?? ""} for "${r.rule.slice(0, 120)}": ${r.state === "ask" ? "waiting for the user to turn it on" : r.state}]` : ""))].filter(Boolean).join(" ") || (m.after ? `[fork ${m.after} ended]` : m.up ? `[project ${m.up} reported]` : "")}`));
    if (recent.length) out.push("", "# Recent conversation (oldest first; the session was cleared, this is the text of it)", recent.map((r) => `- ${r!.slice(0, 400)}`).join("\n"));
  }
  const accId = accountOf.get(space);
  const runOn = mainModel(accId);
  const acct = accId ? accountById(accId) : undefined;
  const model = runOn
    ? `You run on the model ${runOn.split("/").slice(1).join("/") || runOn} (${runOn}), through ${acct?.label || "this account"}. Asked which model you are, say this.`
    : "";
  if (model && model !== sent.model) out.push("", `# You${sent.model ? " (changed)" : ""}`, model);
  const notes = pid(space) ? (notesOf.get(space) ?? "") : "";
  if (notes && notes !== sent.notes) out.push("", `# Project notes${sent.notes ? " (updated)" : ""} (left by this project's jobs: where it stands, what is left)`, notes.slice(0, 8000));
  if (cwd) out.push("", `# Folder the user selected for this request\n${cwd}`);
  if (event === "project") out.push("", "# A project you handed work to has finished (not a user message)", text, "", PROJECT_ENDED);
  else if (event) out.push("", "# A fork you started has ended (not a user message)", text, "", pid(space) ? FORK_REPORT : isAgentChat(space) ? AGENT_ENDED : FORK_ENDED);
  else out.push("", `# Now\n${nowLine()}`, "", "# Message", note ? `${text}\n\n${note}` : text);
  sentOf.set(space, { forks, memory: "", rules, projects, repos, routines: (state.routines ?? []).filter((r) => r.space === sp(space) && !r.draft).map((r) => `- ${r.id} | ${r.title} | ${r.alarm ? "alarm, " : ""}${describeWhen(r.when)} | ${r.enabled ? "on" : "off"}`).join("\n"), spaces: spacesLine, model: model || sent.model, notes: notes || sent.notes, guards, recap: false });
  keepSent(space, sentOf.get(space));
  return out.join("\n");
}

const againText = (text: string) =>
  `(Ondra) Your turn on this message stopped on an error before you finished, and the user pressed retry. Carry on from where you stopped: what you already read or did is above, so don't do it again. If nothing of it is above, start on it now. The message: «${text}»`;

async function route(space: string, text: string, cwd?: string, event?: Event, note?: string, again?: boolean): Promise<{ reply: string; routes: Route[] }> {
  clearTimeout(idleTimers.get(space));
  if (!isSim(space)) await loadLocalChecks().catch(() => []);
  await ensureCaptain(space);
  const agent = agentOf(space);
  texts.set(space, "");
  const id = answering.get(space) ?? "";
  if (!again || thoughtBy.get(space) !== id) setThoughtsAll((all) => ({ ...all, [space]: "" }));
  thoughtBy.set(space, id);
  setDraft(space, "");
  errors.delete(space);
  const done = new Promise<void>((resolve) => settled.set(space, resolve));
  genOf.set(space, { ms: 0 });
  const t0 = Date.now();
  let watch: ReturnType<typeof setInterval> | undefined;
  try {
    await Promise.all([prepareQuery(text), refreshRepos(sp(space)), pid(space) ? readNotes(pid(space)!).then((n) => void notesOf.set(space, n)) : undefined]);
    turnOf.set(space, { text: event ? "a job's end (see above)" : text, calls: 0, misses: 0, nudged: false, cmds: new Map() });
    heardAt.set(space, Date.now());
    watch = setInterval(() => watchCommands(space), 5_000);
    await request(agent, { type: "prompt", message: context(space, again ? againText(text) : text, cwd, event, note) });
    await done;
  } finally {
    clearInterval(watch);
    turnOf.delete(space);
    setLive(agent, "");
  }
  const raw = texts.get(space) ?? "";
  const err = errors.get(space);
  if (err && (!raw.trim() || (!isSim(space) && !readFences(raw, "route").items.length))) throw new Error(err);
  if (!isSim(space)) void tidy(space, Date.now() - t0);

  const objs = readFences(raw, "route").items;
  const top = liftBlocks(String(objs.find((x: any) => typeof x?.reply === "string")?.reply ?? ""));
  const reply = dropOffers(top.text);
  const parsed = [...(top.blocks.length ? [{ kind: "answer", text: "", blocks: top.blocks }] : []), ...objs]
    .flatMap((x: any) => (Array.isArray(x?.routes) ? x.routes : x?.kind || x?.type ? [x] : []))
    .map((r: any) => (r && !r.kind && typeof r.type === "string" ? { ...r, kind: r.type } : r))
    .map((r: any) => (r?.kind === "answer" && typeof r.text === "string" ? { ...r, text: dropOffers(r.text) } : r));
  if (isSim(space)) return { reply, routes: parsed as Route[] };
  const routes = await applyRoutes(space, parsed, text, cwd, !event);
  const said = parsed.filter((r: any) => r?.kind === "answer" && typeof r.text === "string").map((r: any) => r.text as string);
  if (reply && said.some((a: string) => sameSaid(reply, a))) return { reply: "", routes };
  if (!routes.length) {
    const loose = parsed.map((r: any) => (typeof r?.text === "string" ? r.text : "")).filter(Boolean).join("\n\n");
    const p = strayProse(prose(raw), reply) || loose;
    if (p) return { reply, routes: [{ kind: "answer", ...liftBlocks(p) }] };
    if (reply) return { reply, routes: [] };
    if (event || isAgentChat(space)) return { reply: "", routes: [] };
    throw new Error("응답이 비어 있어요");
  }
  return { reply, routes };
}

export function sameSaid(a: string, b: string): boolean {
  const flat = (s: string) => s.replace(/[\s.,!?~"'`*_:;·…()\-]/g, "").toLowerCase();
  const x = flat(a);
  const y = flat(b);
  if (!x || !y) return false;
  if (x.includes(y) || y.includes(x)) return true;
  const grams = (s: string) => {
    const g = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) g.set(s.slice(i, i + 2), (g.get(s.slice(i, i + 2)) ?? 0) + 1);
    return g;
  };
  const gx = grams(x);
  const gy = grams(y);
  let both = 0;
  for (const [k, n] of gx) both += Math.min(n, gy.get(k) ?? 0);
  return (2 * both) / (x.length - 1 + (y.length - 1)) >= 0.6;
}

export function strayProse(text: string, reply: string): string {
  const t = text.trim();
  if (!t) return "";
  const flat = (s: string) => s.replace(/[\s"'`*_\-:>]/g, "");
  if (reply && flat(t).includes(flat(reply))) return "";
  if (/^\s*[-*]?\s*(kind|text|reply|routes)\s*:/im.test(t) && /^\s*[-*]?\s*kind\s*:/im.test(t)) return "";
  return t;
}

async function tidy(space: string, ms?: number) {
  const agent = agentOf(space);
  try {
    const s = await request(agent, { type: "get_session_stats" }, 8000);
    const acc = accountOf.get(space)!;
    const before = statsOf.get(space) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    statsOf.set(space, await collectStats(agent, acc, before));
    await refreshLimits(acc, true);
    const used = turnUsage(before, statsOf.get(space), acc, genOf.get(space)?.ms, ms);
    if (used) {
      const last = [...state.captain].reverse().find((m) => inChat(m, space) && m.from === "captain");
      if (last && !last.usage) setState("captain", (m) => m.id === last.id, "usage", used);
    }
    const tokens = s?.contextUsage?.tokens ?? 0;
    if (tokens > MAX_SESSION_TOKENS) queueMicrotask(() => void clearSession(space));
    else armIdleClear(space);
  } catch {
  }
}

const clampPriority = (p: unknown): Priority => (p === 0 || p === 1 || p === 2 || p === 3 ? p : 2);

function spokenPart(text: string): string {
  const i = text.startsWith("첨부한 파일:\n") ? 0 : text.indexOf("\n\n첨부한 파일:\n");
  return (i >= 0 ? text.slice(0, i) : text).replace(/(?:[A-Za-z]:[\\/]|\\\\)[^\s"'`]+|(?:~|\/)[^\s"'`]*\/[^\s"'`]*/g, " ");
}

export function elsewhere(to: unknown, space: string): Space | undefined {
  if (typeof to !== "string" || !to.trim()) return undefined;
  const here = sp(space);
  const off = (s: Space) => !!s.host && !!state.settings.hosts?.find((x) => x.id === s.host)?.off;
  const pick = state.spaces.filter((s) => s.id !== here && !off(s));
  return pick.find((s) => s.id === to.trim()) ?? pick.find((s) => s.label === to.trim());
}

function existingProject(space: SpaceId, r: any, original: string) {
  const list = projectsShown(space);
  if (!list.length) return undefined;
  const named = typeof r.project === "string" ? r.project : typeof r.project?.name === "string" && !r.project.folder ? r.project.name : "";
  const low = (x: string) => x.toLowerCase().replace(/\s+/g, "");
  const words = low(spokenPart(original));
  const onlyInPaths = (p: Project) => !words.includes(low(p.name)) && low(original).includes(low(p.name));
  if (named) {
    const hit = list.find((p) => low(p.name) === low(named) || p.id === named || low(leaf(p.folder)) === low(named));
    if (hit && !onlyInPaths(hit)) return hit;
    if (hit) return undefined;
  }
  if (typeof r.cwd === "string" && r.cwd) {
    const id = projectFor(space, r.cwd);
    return id ? list.find((p) => p.id === id) : undefined;
  }
  const said = low(`${spokenPart(original)} ${r.title ?? ""}`);
  const hits = list.filter((p) => {
    const base = leaf(p.folder).toLowerCase();
    return said.includes(low(p.name)) || (base.length > 3 && said.includes(base));
  });
  return hits.length === 1 ? hits[0] : undefined;
}

export async function applyRoutes(space: string, raw: any[], original: string, cwd?: string, fromUser = true): Promise<Route[]> {
  const out: Route[] = [];
  const work = raw.filter((r) => r?.kind === "new" || r?.kind === "answer").length;
  const byKey = new Map<string, string>();
  const handed = new Map<string, string[]>();
  const channel = isAgentChat(space) ? agentChannel(space) : undefined;
  const job = (id: unknown) => {
    const t = id == null ? undefined : taskById(String(id));
    if (channel && t && !inRoom(t, channel)) return undefined;
    return t?.space === sp(space) || (isAgentChat(space) && !!t?.host && !!t.agent) ? t : undefined;
  };
  const placed = isAgentChat(space) ? placeFor(state.settings.agent ?? { on: false, name: "" }, channel) : undefined;
  const piece = (id: unknown) => {
    const m = typeof id === "string" ? state.memory.find((x) => x.id === id) : undefined;
    return m && (m.space ? m.space === sp(space) : m.scope === "global") ? m.id : undefined;
  };
  for (const item of raw) {
    const target = channel && item?.kind === "append" ? taskById(String(item.taskId ?? item.workerId)) : undefined;
    const separate = target?.agent && !inRoom(target, channel);
    if (separate && (!fromUser || !String(item.message ?? "").trim())) continue;
    const raw1 = separate ? { kind: "new", task: original.trim() || String(item.message), quiet: true, shots: false, thread: false, checklist: false } : item;
    const from1 = raw1?.kind === "new" ? job(raw1.from) : undefined;
    const r = placed?.kind === "device" && raw1?.kind === "new" && !raw1.space && (!from1 || from1.host) ? { ...raw1, space: placed.space } : raw1;
    if (!fromUser && (r?.kind === "append" || r?.kind === "new") && userParked(job(r.kind === "new" ? r.from : (r.taskId ?? r.workerId)))) continue;
    if (r?.kind === "answer") {
      const lifted = liftBlocks(String(r.text ?? ""));
      const text = lifted.text;
      const blocks = [...(Array.isArray(r.blocks) ? (r.blocks as Block[]) : []), ...(lifted.blocks as Block[])];
      const live = liveKeys(blocks);
      if (live.size)
        setState("captain", (m) => inChat(m, space) && !!m.routes?.some((x) => x.kind === "answer" && x.blocks.some((b) => b.live && live.has(b.live))), "routes", (rs) =>
          (rs ?? []).map((x) => (x.kind === "answer" ? { ...x, blocks: x.blocks.filter((b) => !(b.live && live.has(b.live))) } : x)),
        );
      if (text.trim() || blocks.length) out.push({ kind: "answer", text, blocks });
    } else if (r?.kind === "ask" && readRound(r)) {
      const round = readRound(r)!;
      const d = roundDecision({ id: uid("d"), taskId: `main:${space}`, at: Date.now(), context: Array.isArray(r.context) ? (r.context as Block[]) : [] }, round.qs, [], round.clarity);
      setState("decisions", (list) => [...list.filter((x) => x.taskId !== d.taskId), d]);
      out.push({ kind: "ask", decisionId: d.id, question: d.question });
    } else if (r?.kind === "ask" && typeof r.question === "string" && (Array.isArray(r.options) || readFields(r.fields))) {
      const fields = readFields(r.fields);
      const options = (Array.isArray(r.options) && r.options.length ? (r.options as unknown[]) : ["보내기"])
        .slice(0, 4)
        .map((o: any, i) => (typeof o === "string" ? { id: `o${i}`, label: o } : { id: `o${i}`, label: String(o?.label ?? ""), note: o?.note ? String(o.note) : undefined }))
        .filter((o) => o.label.trim())
        .map((o, i) => ({ ...o, primary: i === 0 }));
      if (options.length) {
        const clarity = readClarity(r.clarity);
        const d: Decision = { id: uid("d"), taskId: `main:${space}`, at: Date.now(), question: r.question.trim(), options, context: Array.isArray(r.context) ? (r.context as Block[]) : [], kind: "ask", ...(clarity ? { clarity } : {}), ...(fields ? { form: fields } : {}) };
        setState("decisions", (list) => [...list.filter((x) => x.taskId !== d.taskId), d]);
        out.push({ kind: "ask", decisionId: d.id, question: d.question });
      }
    } else if (r?.kind === "stop" && job(r.taskId)) {
      stopTask(r.taskId);
      out.push({ kind: "stop", taskId: r.taskId });
    } else if (r?.kind === "append" && job(r.taskId ?? r.workerId)) {
      const target = job(r.taskId ?? r.workerId)!;
      const open = isAgentChat(space) && target.agent && !webhookRoot(target) ? inOpen(r) : {};
      if (Object.keys(open).length) updateTask(target.id, (x) => x.agent && Object.assign(x.agent, open));
      const message = String(r.message ?? "").trim();
      if (!message) {
        out.push({ kind: "append", taskId: target.id, message });
        continue;
      }
      const sent = relay(target, message, {
        by: "main",
        now: true,
        display: raw.filter((x) => x?.kind !== "remember" && x?.kind !== "routine" && x?.kind !== "alarm").length === 1 && fromUser ? original : undefined,
        isolate: isolateOf.get(space),
        permission: permissionOf(space),
      });
      out.push(sent.outcome === "continued" ? { kind: "new", taskId: sent.taskId } : { kind: "append", taskId: target.id, message });
    } else if (r?.kind === "new" && (r.task || r.title) && (fromUser || isAgentChat(space)) && elsewhere(r.space, space)) {
      const to = elsewhere(r.space, space)!;
      const proj = typeof r.project === "string" ? projectsShown(to.id).find((p) => p.name.toLowerCase() === String(r.project).toLowerCase()) : undefined;
      const id = createTask({
        space: to.id,
        title: String(r.title ?? "작업"),
        topic: proj?.name ?? String(r.topic ?? "기타"),
        ask: String(r.task ?? r.title),
        cwd: proj?.folder ?? (to.host ? "~" : to.folder),
        project: proj?.id,
        priority: clampPriority(r.priority),
        weight: r.weight === "heavy" ? "heavy" : "light",
        size: r.size === "small" || r.size === "large" ? r.size : undefined,
        permission: permissionOf(space),
        display: work === 1 ? original : undefined,
        ...(isAgentChat(space) ? { agent: { channel, ...openHow(r, channel) } } : {}),
      });
      if (r.key) byKey.set(String(r.key), id);
      out.push({ kind: "new", taskId: id });
    } else if (r?.kind === "new" && (r.task || r.title)) {
      const before = job(r.from)?.project ? projectById(job(r.from)!.project!, sp(space)) : undefined;
      const making = !!r.project && typeof r.project === "object" && typeof r.project.folder === "string";
      let proj = projectOf(space) ?? before ?? (making ? undefined : existingProject(sp(space), r, original));
      let fresh = false;
      if (!proj && absoluteFolder(r.project?.folder, engine.info.home)) {
        const repo = repoHome(r.project.folder);
        const name = repo === r.project.folder ? String(r.project.name ?? "") : leaf(repo);
        fresh = !(await fsFiles(repo).then((f) => f.length > 0).catch(() => false));
        const folder = await ensureDir(repo).catch(() => "");
        if (folder) proj = projectById(addProject(sp(space), folder, name || undefined), sp(space));
      }
      if (!proj && !projectOf(space)) proj = projectForFolder(sp(space), typeof r.cwd === "string" && r.cwd ? r.cwd : cwd);
      const named = typeof r.cwd === "string" && (absoluteFolder(r.cwd, proj?.host ? proj.folder : engine.info.home) || r.cwd.startsWith("~")) ? r.cwd : undefined;
      const dir = named ?? (proj && !projectOf(space) ? proj.folder : cwd || proj?.folder);
      const from = job(r.from) && !job(r.from)!.parentId ? job(r.from) : undefined;
      const still = from && !finished(from) ? from.id : undefined;
      const after = [
        ...new Set([
          ...(Array.isArray(r.after) ? r.after : []).map((k: unknown) => byKey.get(String(k)) ?? job(k)?.id ?? "").filter(Boolean),
          ...(still ? [still] : []),
        ]),
      ];
      const reacting = fromUser ? undefined : state.captain.find((m) => m.id === answering.get(space))?.after;
      const part = [r.under != null ? (byKey.get(String(r.under)) ?? job(r.under)?.id) : undefined, after[0], reacting].map((x) => job(x)).find((x) => x && !x.parentId && !x.answer);
      const id = createTask({
        space: sp(space),
        title: String(r.title ?? "작업"),
        branch: typeof r.branch === "string" ? r.branch : undefined,
        topic: proj?.name ?? String(r.topic ?? "기타"),
        ask: String(r.task ?? r.title),
        cwd: dir,
        project: proj?.id,
        priority: clampPriority(r.priority),
        weight: r.weight === "heavy" ? "heavy" : "light",
        size: r.size === "small" || r.size === "large" ? r.size : undefined,
        permission: permissionOf(space),
        fresh: fresh && !!proj,
        display: work === 1 ? original : undefined,
        isolate: isolateOf.get(space),
        reach: [...new Set([...(Array.isArray(r.reach) ? r.reach.map(String) : []), ...(fromUser ? namedSpaces(original, sp(space), ownSpaces()) : [])])]
          .map((x) => ownSpaces().find((s) => s.id === x || s.label === x)?.id)
          .filter((x): x is SpaceId => !!x && x !== sp(space)),
        after,
        follows: from?.id,
        ...(part ? { group: groupRoot(part).id } : {}),
        ...(isAgentChat(space) ? { agent: { channel, ...openHow(r, channel) } } : {}),
      });
      if (still) handOn(still, id);
      if (r.key) byKey.set(String(r.key), id);
      out.push({ kind: "new", taskId: id });
      if (proj && !projectOf(space) && !isAgentChat(space)) handed.set(proj.id, [...(handed.get(proj.id) ?? []), id]);
    } else if (r?.kind === "remember" && r.text && state.settings.learn) {
      const scope = r.scope === "global" || r.scope === "project" ? r.scope : "space";
      const folder = scope === "project" ? (absoluteFolder(r.project, engine.info.home) ? r.project : projectOf(space)?.folder) : undefined;
      const id = addMemory(String(r.text), folder || scope !== "project" ? scope : "space", {
        space: sp(space),
        project: folder,
        kind: KINDS.some((k) => k.id === r.type) ? r.type : undefined,
        importance: r.pin === false ? undefined : 4,
        by: "user",
        replaces: piece(r.replaces),
      });
      if (id) out.push({ kind: "remember", memoryId: id });
      void import("./tidy").then((m) => m.ruleSaid(id));
    } else if (r?.kind === "guard" && typeof r.id === "string" && typeof r.on === "boolean") {
      if (!fromUser || isAgentChat(space)) continue;
      const c = localChecks().find((x) => x.name === r.id);
      if (!c) {
        out.push({ kind: "answer", text: tr("그 막음을 찾지 못했어요"), blocks: [] });
        continue;
      }
      await setGuard(c.name, r.on);
      out.push({ kind: "guard", name: c.name, how: c.guard ? "guard" : "check", rule: c.rule, blocks: c.blocks, passes: c.passes, state: r.on ? "on" : "off" });
    } else if (r?.kind === "routine" && typeof r.id === "string" && !r.task && !r.prompt) {
      const had = routineById(r.id);
      if (!had || had.space !== sp(space)) {
        out.push({ kind: "answer", text: tr("그 루틴을 찾지 못했어요."), blocks: [] });
        continue;
      }
      if (r.when?.kind === "webhook") {
        const local = webhookRoutes().find((x) => x.name === r.when.name && x.channel === had.agent?.channel);
        const selected = local && projectsShown(had.space).find((p) => p.id === had.project && p.folder === local.project && !p.host);
        const taken = (state.routines ?? []).some((x) => x.id !== had.id && x.when.kind === "webhook" && x.when.name === r.when.name);
        if (!fromUser || !isAgentChat(space) || !local || !selected || had.host || had.alarm || had.draft || taken) {
          out.push({ kind: "answer", text: tr("웹훅 설정을 다시 확인해 주세요"), blocks: [] });
          continue;
        }
        saveRoutine(had.id, { when: { kind: "webhook", name: local.name }, mode: "fresh", quiet: true, enabled: true });
        out.push({ kind: "routine", routineId: had.id });
      } else if (r.drop === true) removeRoutine(had.id);
      else if (typeof r.on === "boolean") {
        saveRoutine(had.id, { enabled: r.on });
        out.push({ kind: "routine", routineId: had.id, ...(had.alarm ? { alarm: true } : {}) });
      }
    } else if (r?.kind === "routine" && (r.task || r.prompt)) {
      const when = parseWhen(r.when);
      if (!when) {
        out.push({ kind: "answer", text: tr("루틴을 만들려면 언제 실행할지가 필요해요. 예: 매일 9시, 평일 18시, 2시간마다, 새 이슈가 오면."), blocks: [] });
        continue;
      }
      const named = typeof r.project === "string" ? projectsShown(sp(space)).find((p) => p.name.toLowerCase() === String(r.project).toLowerCase()) : undefined;
      const project = named ?? projectOf(space);
      const id = addRoutine({
        space: sp(space),
        title: String(r.title ?? r.task ?? r.prompt).slice(0, 80),
        prompt: String(r.task ?? r.prompt),
        when,
        mode: r.mode === "fresh" ? "fresh" : "continue",
        quiet: r.quiet !== false,
        project: project?.id,
        draft: r.draft === true && !isAgentChat(space),
        from: "chat",
        ...(isAgentChat(space) ? { agent: { channel } } : {}),
      });
      out.push({ kind: "routine", routineId: id });
    } else if (r?.kind === "alarm" && (r.text || r.task)) {
      const when = parseWhen(r.when);
      if (!when || when.kind === "event") {
        out.push({ kind: "answer", text: tr("언제 알려 드릴지 알려 주세요. 예: 3시에, 10분 뒤에, 매일 18시에."), blocks: [] });
        continue;
      }
      const text = String(r.text ?? r.task).trim().slice(0, 300);
      const id = addRoutine({ space: sp(space), title: text.slice(0, 80), prompt: text, when, mode: "fresh", quiet: false, project: projectOf(space)?.id, alarm: true, from: "chat", ...(isAgentChat(space) ? { agent: { channel } } : {}) });
      out.push({ kind: "routine", routineId: id, alarm: true });
    }
  }
  for (const [projectId, ids] of handed) handDown(sp(space), projectId, original, ids);
  return out;
}

export async function editMain(messageId: string, text: string) {
  const far = farMessage(messageId);
  if (far) return void (await editFar(far.host, messageId, text));
  const m = state.captain.find((x) => x.id === messageId);
  const space = m ? chatKey(m.space, m.project) : "";
  if (!m || m.from !== "me") return;
  if (busy.has(space)) {
    await stopMain(space);
    for (let i = 0; i < 50 && busy.has(space); i++) await new Promise((r) => setTimeout(r, 100));
    if (busy.has(space)) return;
  }
  const list = state.captain.filter((x) => inChat(x, space));
  const later = new Set(list.slice(list.findIndex((x) => x.id === messageId)).map((x) => x.id));
  setState("captain", (all) => all.filter((x) => !later.has(x.id)));
  const agent = agentOf(space);
  if (isAlive(agent) && attached.has(space) && m.text) {
    clearExtensionUi(`main:${space}`);
    const ok = await forkAt(agent, `# Message\n${m.text}`);
    if (!ok) await request(agent, { type: "new_session" }, 8000).catch(() => {});
    sentOf.set(space, { recap: !ok });
    keepSent(space, undefined);
    statsOf.set(space, await rawStats(agent));
  }
  throwThought(text, m.space, { project: m.project });
}

export async function retryMain(replyId: string, note?: string): Promise<boolean> {
  const far = farMessage(replyId);
  if (far) return retryFar(far.host, replyId);
  const m = state.captain.find((x) => x.id === replyId);
  if (!m?.error || m.pending || m.after || m.up) return false;
  const space = chatKey(m.space, m.project);
  const list = state.captain.filter((x) => inChat(x, space));
  const ask = list.slice(0, list.findIndex((x) => x.id === replyId)).reverse().find((x) => x.from === "me");
  if (!ask?.text) return false;
  setState("captain", (x) => x.id === replyId, { pending: true, error: undefined, step: undefined, at: Date.now() });
  queues.set(space, [...(queues.get(space) ?? []), { text: ask.text, replyId, again: true, ...(note ? { note } : {}) }]);
  void pump(space);
  return true;
}

export async function stopMain(space: string) {
  const host = farOf(sp(space));
  if (host) return void (await stopFar(host, sp(space), pj(space)));
  clearExtensionUi(`main:${space}`);
  const agent = agentOf(space);
  if (!isAlive(agent)) return;
  try {
    await request(agent, { type: "abort" }, 8000);
  } catch {
  }
}

onJobEnded(jobEnded);
onFarEnded(jobEnded);

interface World {
  tasks: Task[];
  projects: { id: string; space: SpaceId; name: string; folder: string }[];
  repos?: string[];
  memory?: Memory[];
  chat: CaptainMessage[];
  decisions?: { taskId: string; question: string }[];
}
const worlds = new Map<string, World>();
let simSeq = 0;
const simSystem = new Map<string, string>();
export const mainSystem = () => CAPTAIN_SYSTEM;
export async function evalOneShot(prompt: string): Promise<string> {
  const { oneShot } = await import("./aside");
  return oneShot(state.space, "~", prompt);
}

interface SimCase {
  space: SpaceId;
  project?: string;
  tasks?: (Partial<Task> & { id: string; title: string; status: Task["status"]; project?: string; question?: string })[];
  projects?: { name: string; folder: string }[];
  repos?: string[];
  memory?: string[];
  chat?: { from: "me" | "captain"; text: string }[];
  messages: (string | { event: Event; text: string })[];
  system?: string;
}
interface SimStep {
  text: string;
  reply: string;
  routes: any[];
  context: string;
  ms: number;
  error?: string;
}

export async function simulateMain(c: SimCase): Promise<SimStep[]> {
  const pid = (name: string) => `p-${name.toLowerCase().replace(/[^a-z0-9가-힣]+/g, "-")}`;
  const now = Date.now();
  if (!state.spaces.some((s) => s.id === c.space)) setState("spaces", (l) => [...l, { id: c.space, label: c.space === "work" ? "회사" : c.space === "home" ? "개인" : c.space, folder: "~", rules: "" }]);
  const w: World = {
    projects: (c.projects ?? []).map((p) => ({ id: pid(p.name), space: c.space, name: p.name, folder: p.folder })),
    repos: c.repos,
    memory: c.memory?.map((text, i) => ({ id: `m${i}`, text, scope: "space", space: c.space, createdAt: now, updatedAt: now, by: "user" }) as unknown as Memory),
    tasks: [],
    chat: [],
    decisions: (c.tasks ?? []).filter((t) => t.question).map((t) => ({ taskId: t.id, question: t.question! })),
  };
  const key = `sim${++simSeq}:${c.space}${c.project ? `~${pid(c.project)}` : ""}`;
  if (c.system) simSystem.set(key, c.system);
  const projectId = c.project ? pid(c.project) : undefined;
  w.tasks = (c.tasks ?? []).map(
    (t) =>
      ({
        topic: t.project ?? "기타",
        cwd: spaceById(c.space).folder,
        now: t.status === "running" ? "작업 중" : "",
        createdAt: now - 3_600_000,
        finishedAt: t.status === "done" ? now - 600_000 : undefined,
        entries: [],
        legs: [],
        inbox: [],
        shells: [],
        ...t,
        space: c.space,
        project: t.project ? pid(t.project) : undefined,
      }) as unknown as Task,
  );
  w.chat = (c.chat ?? []).map((m, i) => ({ id: `c${i}`, at: now - 60_000 * (100 - i), space: c.space, project: projectId, from: m.from, text: m.from === "me" ? m.text : undefined, reply: m.from === "captain" ? m.text : undefined }) as unknown as CaptainMessage);
  worlds.set(key, w);
  const steps: SimStep[] = [];
  let n = 0;
  try {
    for (const m of c.messages) {
      const text = typeof m === "string" ? m : m.text;
      const event = typeof m === "string" ? undefined : m.event;
      const t0 = Date.now();
      const ctx = (() => {
        try {
          const saved = sentOf.get(key);
          const s = context(key, text, undefined, event);
          if (saved) sentOf.set(key, saved);
          else sentOf.delete(key);
          return s;
        } catch {
          return "";
        }
      })();
      try {
        const r = await route(key, text, undefined, event);
        steps.push({ text, reply: r.reply, routes: r.routes, context: ctx, ms: Date.now() - t0 });
        for (const x of r.routes as any[]) {
          if (x?.kind === "new") {
            let proj = typeof x.project === "string" ? w.projects.find((p) => p.name === x.project)?.id : undefined;
            if (x.project && typeof x.project === "object" && x.project.name) {
              proj = pid(String(x.project.name));
              if (!w.projects.some((p) => p.id === proj)) w.projects.push({ id: proj, space: c.space, name: String(x.project.name), folder: String(x.project.folder ?? "") });
            }
            w.tasks.push({ id: `job-${++n}`, space: c.space, title: String(x.title ?? "작업"), topic: String(x.topic ?? "기타"), status: "running", cwd: String(x.cwd || spaceById(c.space).folder), now: "시작 중", project: proj ?? projectId, createdAt: Date.now(), entries: [], legs: [], inbox: [], shells: [] } as unknown as Task);
          }
        }
        if (!event) w.chat.push({ id: `c-me-${steps.length}`, at: Date.now(), space: c.space, project: projectId, from: "me", text } as unknown as CaptainMessage);
      } catch (e) {
        steps.push({ text, reply: "", routes: [], context: ctx, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
      }
    }
  } finally {
    const agent = agentOf(key);
    agentKill(agent);
    markDead(agent);
    attached.delete(key);
    worlds.delete(key);
    simSystem.delete(key);
    sentOf.delete(key);
    for (const m of [texts, errors, settled, accountOf, statsOf, genOf, idleTimers, sigOf]) m.delete(key);
  }
  return steps;
}

export async function replayMain(messageId: string): Promise<SimStep[]> {
  const m = state.captain.find((x) => x.id === messageId);
  if (!m || m.from !== "me" || !m.text) return [];
  const space = (m.space ?? state.space) as SpaceId;
  const at = m.at;
  const projName = (id?: string) => (id ? projectById(id)?.name : undefined);
  const tasks = tasksIn(space)
    .filter((t) => !t.parentId && !t.answer && t.createdAt < at)
    .slice(-12)
    .map((t) => {
      const over = (t.finishedAt ?? Infinity) < at;
      return { ...JSON.parse(JSON.stringify(t)), entries: [], legs: [], shells: [], status: over ? (t.status === "failed" ? "failed" : "done") : "running", summary: over ? t.summary : undefined, now: over ? "" : t.now, project: projName(t.project) };
    });
  const chat = state.captain
    .filter((x) => x.space === space && (x.project ?? undefined) === (m.project ?? undefined) && x.at < at && !x.pending)
    .slice(-10)
    .map((x) => ({ from: x.from === "me" ? ("me" as const) : ("captain" as const), text: x.from === "me" ? String(x.text ?? "") : [x.reply, ...(x.routes ?? []).map((r: any) => (r.kind === "answer" ? r.text : r.kind === "new" ? `[fork ${r.taskId ?? r.title}]` : ""))].filter(Boolean).join(" ") }));
  return simulateMain({
    space,
    project: projName(m.project),
    projects: projectsIn(space).map((p) => ({ name: p.name, folder: p.folder })),
    tasks,
    chat,
    messages: [m.text],
  });
}
