import { liveKey } from "./live";
import { farAccount } from "./agentFarAccount";
import { autoOf, fitsPick, isAutoPick, servicesOf } from "../state/autoPick";
import { mcpArgs } from "./services";
import { formAnswer, readFields, type FormValues } from "./form";
import { noteSecrets } from "./secretMemory";
import { answerRound, readClarity, readRound, roundDecision, roundText } from "./round";
import { answerExtensionUi, clearExtensionUi, extensionUi } from "./extensionUi";
import { far, farDecide, markFarRead, startFar } from "./hosts";
import { hostOfTask, mirroredDecision, splitProjectId, splitSpaceId } from "../state/mirror";
import { logError, logInfo, logWarn } from "../lib/log";
import { track } from "../lib/telemetry";
import { isNetError, waitOnline } from "./net";
import { isUseCall, computerLabel, computerStep, cutTitle, describeBrowser, describeCommand, describeComputer } from "./describe";
import { t as tr } from "../i18n";
import { skillPaths } from "./skillPick";
import { prepareQuery } from "./vectors";
import { batch, createEffect, createRoot, on } from "solid-js";
import { accountById, accountsIn, allTasks, appQuitting, homeDir, lineHead, listed, loaded, projectById, projectFor, setState, spaceById, kidsOf, state, taskById, taskProject, uid, updateAccount, updateTask } from "../state/store";
import { refreshLimits, snapshot, usageOf } from "../state/limits";
import { FULL } from "../state/usageTrail";
import { ctx, noteCall, noteCtx, reuse, setCtx, setReuse } from "../state/ctx";
import { handoffAt, handoffSteer, windowFor } from "./handoff";
import { closePlan, moveTo, nextPlan, openAsked, planText, unexplained } from "./plan";
import type { Account, Block, Decision, Entry, Evidence, Handoff, Permission, Priority, PrWatch, Shell, Size, Task, TokenStats, ToolCall, Usage, Weight, Worktree } from "../state/types";
import { live, setLive, toast } from "../state/ui";
import { allowedDevices, refreshDevices } from "../state/devices";
import { secretSet, inTauri, jobDevicesRelease, accountDirPath, agentKill, agentStopCommand, agentSpawn, browserCheck, browserRelease, type Env, gitChanges, spaceEnv, workerEnv, workerExtensions, worktreeCreate, worktreeLanded, worktreeMerge, worktreeRemove, fsRead, ghPrState, gitOnGithub, gitSyncHome, ghWatch } from "../lib/native";
import { canWake, hasNews, parseSnap, prNews, wakeText, type PrNews } from "./prWatch";
import { prose, readFences } from "./fences";
import { notesMarkdown, readNotes, writeNotes } from "./notes";
import { answeredNo, commandKind, isTestRun, runsProgram, SEARCH_STALL_MS, searchCall, searchStalled, shellArg, WAIT_STALL_MS, waitStalled } from "./commandKind";
import { causeFooting, checkEvidence, isBugFix, isCodeFile, leftovers, promisesLater, readUnverified, reproGap, reviewUnresolved, riskyChange, unbackedChecked, unbackedClaim, uncheckedLine, unreasoned } from "./proof";
import { checksCovering, checksFor, checksOwed, loadLocalChecks } from "./localChecks";
import { guardOwed } from "./ruleGuards";
import { crosscheckMessage, isPlan, lensesOf, lensKids, planKids, lensText, REVIEW_FIX, reviewGoing, reviewName, reviewSettled } from "./crosscheck";
import { readMemoryCheck, settleMemory } from "./memcheck";
import { addMemory, KINDS, markUsed, memoryLines } from "./memory";
import { recallNow, stepThings } from "./stepRecall";
import { effortFor, failedModelIn, modelFor, nextModel, setModelEffort } from "./models";
import { ensureModel, offers } from "./modelList";
import { easier, levelOf, persists, runMode, withoutPersist } from "./mode";
import { canUseTools, connModel, isDirect, toolsRefused } from "./connections";
import { hostedToolEvents } from "./hostedSearch";
import { handoffPrompt, playbookOf, relatedMemory, relatedQuery, taskPrompt, taskSystem } from "./prompts";
import { clearStderr, engine, expand, explain, isAlive, isModelError, isSignedOut, isSignIn, isUsageLimit, listen, markAlive, markDead, request as rpcRequest, stderrOf } from "./rpc";
import { dayTime } from "./routineTime";

const KIND_IDS: unknown[] = KINDS.map((k) => k.id);

interface Run {
  things?: Set<string>;
  hosted?: Set<string>;
  text: string;
  cursor: number;
  streaming: boolean;
  done?: string;
  handoff?: Handoff;
  asked: boolean;
  land?: "merge" | "discard" | "fix" | "keep";
  error?: string;
  turnStart: number;
  genMs?: number;
  turnMs?: number;
  msgAt?: number;
  msgAfter?: string;
  stats: TokenStats;
  tools: Map<string, string>;
  langNudged?: boolean;
  quietTools?: number;
  planMovedAt?: number;
  planNudges?: number;
  replanFor?: string;
  replanCalls?: number;
  askedGate?: boolean;
  uncheckedAt?: number;
  ran?: Map<string, { ok: boolean; edits: number }>;
  edits?: number;
  nudges?: number;
  modelTries: number;
  netTries?: number;
  ended?: boolean;
  evidence?: Evidence[];
  unverified?: string[];
  noted?: string[];
  bare?: string[];
  gated?: boolean;
  gates?: number;
  firstDone?: string;
  polls?: number;
  lastPoll?: string;
  longNudges?: number;
  pendingHandoff?: Handoff;
  refused?: string;
  askedDone?: boolean;
  msgActed?: boolean;
  thinkCut?: boolean;
  cutNote?: string;
  persist?: boolean;
  heardAt?: number;
  silentCuts?: number;
  limitAsked?: boolean;
  compacting?: boolean;
  handoffNow?: boolean;
  freshAfterRefusal?: boolean;
  changed?: Map<string, number>;
  searchStops?: Set<string>;
  waitStops?: Set<string>;
  bg?: Bg;
  idle?: boolean;
}


const runs = new Map<string, Run>();
export const agentOf = (taskId: string) => `t:${taskId}`;
const MAX_ENTRIES = 600;
export const PLAN_QUIET = 20;
export const PLAN_QUIET_MS = 5 * 60_000;
export const PLAN_NUDGES = 2;
export const REPLAN_CALLS = 3;
const MAX_SHELLS = 40;
const TAIL = 3000;
const zero = (): TokenStats => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function agentPick(space: Task["space"], channel?: string): string | undefined {
  const a = state.settings.agent;
  const place = channel ? (a?.places?.find((p) => p.channel === channel) ?? a?.places?.find((p) => p.channel === channel.split("~")[0])) : undefined;
  const id = a?.on ? (place?.space ? place.account : (place?.account ?? a?.account)) : farAccount(channel);
  return autoOf(id) || (id && id !== "auto" && loggedIn(space).some((a) => a.id === id)) ? id : undefined;
}

export function agentAccount(space: Task["space"], channel?: string): string | undefined {
  const id = agentPick(space, channel);
  return autoOf(id) ? chooseAccount(space, "", id) || undefined : id;
}

export const pickFor = (t: { space: Task["space"]; agent?: { channel?: string } }) => {
  const own = t.agent ? agentPick(t.space, t.agent.channel) : undefined;
  return (autoOf(own) ? own : undefined) ?? state.accountPick?.[t.space] ?? "auto";
};

export function chooseAccount(space: Task["space"], topic: string, pick = state.accountPick?.[space]): string {
  const pool = loggedIn(space);
  if (!pool.length) return "";
  if (pick && !isAutoPick(pick) && pool.some((a) => a.id === pick)) return pick;
  if (pool.length === 1) return pool[0].id;
  const wanted = state.modelPick?.[space];
  const having = wanted ? havingModel(space, wanted, pick).filter((a) => !accountFull(a.id)) : [];
  const auto = having.length ? having : autoPool(space, pick);
  if (auto.length === 1) return auto[0].id;
  const open = auto.filter((a) => !accountFull(a.id));
  const roomy = open.filter((a) => load(a.id) < 85);
  const use = roomy.length ? roomy : open.length ? open : auto;
  const HOUR = 60 * 60_000;
  const same = state.tasks
    .filter((t) => t.space === space && t.topic === topic && use.some((a) => a.id === t.accountId))
    .sort((a, b) => (b.finishedAt ?? b.startedAt ?? 0) - (a.finishedAt ?? a.startedAt ?? 0))[0];
  if (same && Date.now() - (same.finishedAt ?? same.startedAt ?? 0) < HOUR) return same.accountId;
  const warm = [...use].sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0];
  if (warm && Date.now() - (warm.lastUsedAt ?? 0) < HOUR) return warm.id;
  return [...use].sort((a, b) => load(a.id) - load(b.id) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0].id;
}

const loggedIn = (space: Task["space"]) => {
  const all = accountsIn(space);
  const on = all.filter((a) => a.providers.length && !a.signedOut);
  return on.length ? on : all;
};
const autoPool = (space: Task["space"], pick?: string) => {
  const all = loggedIn(space);
  const only = all.filter((a) => fitsPick(servicesOf(a), pick));
  const pool = only.length ? only : all;
  const routed = pool.filter((a) => !isDirect(a));
  return routed.length ? routed : pool;
};
export const modelPool = (space: Task["space"], pick = state.accountPick?.[space]): string[] => {
  const all = loggedIn(space);
  const only = all.filter((a) => fitsPick(servicesOf(a), pick));
  return (only.length ? only : all).map((a) => a.id);
};
function havingModel(space: Task["space"], model: string, pick?: string) {
  const routed = autoPool(space, pick).filter((a) => offers(a.id, model));
  if (routed.length) return routed;
  const ids = modelPool(space, pick);
  return loggedIn(space).filter((a) => ids.includes(a.id) && offers(a.id, model));
}
export function pickSpaceModel(space: Task["space"], accountId: string, model: string, effort: string) {
  if (!isAutoPick(state.accountPick?.[space]) || !model) return updateAccount(accountId, (x) => setModelEffort(x, model, effort));
  for (const id of modelPool(space)) if (offers(id, model)) updateAccount(id, (x) => setModelEffort(x, model, effort));
  setState("modelPick", (m) => ({ ...(m ?? {}), [space]: model }));
  const able = havingModel(space, model, state.accountPick?.[space]);
  if (able.length && able.every((a) => accountFull(a.id))) toast(tr("이 모델을 쓰는 계정이 한도에 닿아서, 풀릴 때까지 다른 모델로 해요"));
}
const load = (id: string) => Math.max(0, ...usageOf(id).map((l) => l.used));

const limitedUntil = new Map<string, number>();
const limited = (id: string, at = Date.now()) => (limitedUntil.get(id) ?? 0) > at;
export function markLimited(accountId: string, at = Date.now()) {
  limitedUntil.set(accountId, resetsAt(accountId, at) ?? at + 10 * 60_000);
  void refreshLimits(accountId, true);
}
export function resetsAt(accountId: string, at = Date.now()): number | undefined {
  const full = usageOf(accountId, at).filter((l) => l.used >= FULL && l.resetsAt);
  return full.length ? Math.max(...full.map((l) => l.resetsAt!)) : undefined;
}
function limitText(accountId: string, now = Date.now()): string {
  const at = resetsAt(accountId, now);
  return at ? tr("사용 한도 도달 · {time}에 다시 쓸 수 있어요", { time: dayTime(at, now) }) : tr("사용 한도 도달 · 한도가 풀리면 다시 시도해 주세요");
}
export const accountFull = (id: string) => limited(id) || load(id) >= FULL;

export const autoRouted = (t: Pick<Task, "space" | "accountPinned"> & { agent?: { channel?: string } }) => !t.accountPinned && isAutoPick(pickFor(t));

export function spareAccount(space: Task["space"], from: string, pick = state.accountPick?.[space]): string | undefined {
  const cur = accountById(from);
  const free = autoPool(space, pick).filter((a) => a.id !== from && !accountFull(a.id));
  if (!free.length) return undefined;
  const same = free.filter((a) => a.providers.some((p) => cur?.providers.includes(p)));
  return [...(same.length ? same : free)].sort((a, b) => load(a.id) - load(b.id) || (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))[0].id;
}
export function movesAt(t: Pick<Task, "space" | "accountId" | "accountPinned" | "agent">): string | undefined {
  if (!autoRouted(t)) return undefined;
  const spare = spareAccount(t.space, t.accountId, pickFor(t));
  if (!spare) return undefined;
  return accountFull(t.accountId) || (load(t.accountId) >= 85 && load(spare) < 85) ? spare : undefined;
}
export const hitLimit = (e: string, accountId: string) => isUsageLimit(e) || (/\b503\b|service unavailable/i.test(e) && load(accountId) >= 90);
async function stopEngine(agent: string) {
  const gone = new Promise<void>((done) => {
    listen(agent, { event() {}, exit: () => done() });
    setTimeout(done, 3000);
  });
  void agentKill(agent);
  await gone;
  markDead(agent);
}

const sameService = (a: string, b: string) => {
  const x = accountById(a)?.providers ?? [];
  return (accountById(b)?.providers ?? []).some((p) => x.includes(p));
};

export const NO_ACCOUNT = "이 워크스페이스에 계정이 없어요";

const LIMIT_STEER =
  '(Ondra) The account this job runs on has nearly used up its usage limit. Finish the step you are on without starting a new one, then send a {"type":"handoff"} block (did, found, next, doneWhen, evidence) right away: a fresh session on another account continues from it. If only the wrap-up is left, send done instead.';

export function spaceAccount(space: Task["space"], topic = "", given?: string): Account | undefined {
  const own = (id?: string) => {
    const a = id ? accountById(id) : undefined;
    return a?.space === space ? a : undefined;
  };
  return own(given) ?? own(chooseAccount(space, topic));
}

export async function accountEnv(accountId: string): Promise<Env> {
  const dir = await accountDirPath(accountId);
  const cache: Env = [["PI_CACHE_RETENTION", "long"]];
  return dir && accountId !== "default" ? [["PI_CODING_AGENT_DIR", dir], ...cache] : cache;
}

const browserCheckAt = new Map<string, number>();
function recheckBrowser(space: string) {
  if (Date.now() - (browserCheckAt.get(space) ?? 0) < 30_000) return;
  browserCheckAt.set(space, Date.now());
  void browserCheck(space).catch(() => {});
}

export function turnUsage(a: TokenStats, b: TokenStats, accountId: string, genMs?: number, ms?: number): Usage | null {
  const reset = b.input < a.input || b.cacheRead < a.cacheRead || b.output < a.output;
  const from = reset ? zero() : a;
  const u = { input: b.input - from.input, output: b.output - from.output, cacheRead: b.cacheRead - from.cacheRead, cacheWrite: b.cacheWrite - from.cacheWrite };
  if (!u.input && !u.output && !u.cacheRead) return null;
  const tps = genMs && genMs > 300 ? Math.round((u.output / (genMs / 1000)) * 10) / 10 : undefined;
  return { ...u, limits: snapshot(accountId), ...(ms ? { ms } : {}), ...(tps ? { tps } : {}) };
}

export async function collectStats(agent: string, accountId: string, base: TokenStats): Promise<TokenStats> {
  try {
    const s = await request(agent, { type: "get_session_stats" }, 8000);
    noteCtx(agent, s);
    const t: TokenStats = {
      input: s?.tokens?.input ?? 0,
      output: s?.tokens?.output ?? 0,
      cacheRead: s?.tokens?.cacheRead ?? 0,
      cacheWrite: s?.tokens?.cacheWrite ?? 0,
    };
    const from = t.input < base.input || t.cacheRead < base.cacheRead ? zero() : base;
    updateAccount(accountId, (a) => {
      a.lastUsedAt = Date.now();
      a.stats.input += t.input - from.input;
      a.stats.output += t.output - from.output;
      a.stats.cacheRead += t.cacheRead - from.cacheRead;
      a.stats.cacheWrite += t.cacheWrite - from.cacheWrite;
    });
    return t;
  } catch {
    return base;
  }
}

type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, "id" | "at"> : never) : never;

function push(t: Task, e: NewEntry): string {
  const id = uid("e");
  t.entries.push({ at: Date.now(), ...e, id } as Entry);
  trimEntries(t.entries);
  return id;
}

export function trimEntries(entries: Entry[], max = MAX_ENTRIES) {
  let drop = entries.length - max;
  for (let i = 0; i < entries.length && drop > 0; ) {
    if (entries[i].kind === "user") i++;
    else {
      entries.splice(i, 1);
      drop--;
    }
  }
}

export const WORKER_TOOLS: string[] = [];

export function workerTools(extra: readonly string[] | undefined = state.settings.extraTools): string[] {
  const names = [...new Set((extra ?? []).map((n) => n.trim()).filter((n) => /^\w[\w.:-]*$/.test(n)))];
  if (!names.length) return WORKER_TOOLS;
  return ["--tools", names.map((n) => `+${n}`).join(",")];
}

export function offTools(extra: readonly string[] | undefined = state.settings.extraTools): string[] {
  const names = [...new Set((extra ?? []).filter((n) => n.startsWith("-")).map((n) => n.slice(1).trim()).filter((n) => /^mcp__[\w.:-]+$/.test(n)))];
  return names.length ? ["--exclude-tools", names.join(",")] : [];
}

export function pushNote(id: string, text: string) {
  updateTask(id, (t) => void push(t, { kind: "note", text }));
}

const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
export { closePlan, nextPlan } from "./plan";

const writesKorean = (t: Pick<Task, "entries"> | undefined) => {
  const said = t?.entries.find((e) => e.kind === "user");
  return !!said && "text" in said && /[\uac00-\ud7a3]/.test(String(said.text));
};

function request(agent: string, command: Record<string, unknown>, timeoutMs?: number) {
  const msg = command.message;
  if (agent.startsWith("t:") && typeof msg === "string" && msg.startsWith("(Ondra)") && writesKorean(taskById(agent.slice(2))))
    command = { ...command, message: `${msg}\n(What the user reads stays in Korean.)` };
  return rpcRequest(agent, command, timeoutMs);
}

export function notTheirLanguage(text: string, t: Pick<Task, "entries"> | undefined): boolean {
  if (!writesKorean(t)) return false;
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "").trim();
  if (prose.length < 20 || /[\uac00-\ud7a3]/.test(prose)) return false;
  return (prose.match(/[A-Za-z]+/g) ?? []).length >= 4;
}

export const chineseOnly = (s: string) => /[\u4e00-\u9fff]/.test(s) && !/[\uac00-\ud7a3]/.test(s);

const isNotesFile = (p: string) => /(^|\/)(now|handoff|log|MEMORY|memory|NOTES|notes|TODO|todo)\.md$|\/(context|memory|memories|wiki|\.omd\/handoff)\/.*\.md$/.test(p);
const lines = (s: unknown) => (typeof s === "string" && s ? s.split("\n").length : 0);

const jobName = (id: unknown) => (typeof id === "string" ? (taskById(id)?.title ?? id) : "");

function sessionApp(t: Task): string | undefined {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "tool" && e.tool.name === "computer" && e.tool.app) return e.tool.app;
  }
  return undefined;
}

function describeTool(name: string, args: any): ToolCall & { now: string } {
  const path: string = args?.path ?? args?.file_path ?? args?.filePath ?? "";
  switch (name) {
    case "read":
      return { name, kind: "read", target: base(path), detail: path, now: `${base(path)} 읽는 중` };
    case "edit": {
      const edits = Array.isArray(args?.edits) ? args.edits : [args];
      const add = edits.reduce((n: number, e: any) => n + lines(e?.newText ?? e?.new_string), 0);
      const del = edits.reduce((n: number, e: any) => n + lines(e?.oldText ?? e?.old_string), 0);
      if (isNotesFile(path))
        return { name, kind: "edit", note: true, text: edits.map((e: any) => String(e?.newText ?? e?.new_string ?? "")).join("\n…\n").slice(0, 2000), target: base(path), detail: path, add, del, now: `${base(path)}에 적는 중` };
      return { name, kind: "edit", target: base(path), detail: path, add, del, now: `${base(path)} 수정 중` };
    }
    case "write":
      return { name, kind: "write", note: isNotesFile(path) || undefined, text: isNotesFile(path) ? String(args?.content ?? "").slice(0, 2000) : undefined, target: base(path), detail: path, add: lines(args?.content), del: 0, now: isNotesFile(path) ? `${base(path)}에 적는 중` : `${base(path)} 작성 중` };
    case "grep":
    case "find":
    case "ls":
      return { name, kind: "search", target: String(args?.pattern ?? args?.path ?? ""), detail: JSON.stringify(args), now: "찾는 중" };
    case "skill":
      return { name, kind: "read", target: String(args?.query ?? ""), detail: String(args?.query ?? ""), now: "스킬 읽는 중" };
    case "web_search":
    case "web_lookup":
      return { name, kind: "search", target: String(args?.query ?? ""), detail: JSON.stringify(args ?? {}), now: "웹 검색 중" };
    case "web_fetch": {
      const url = String(args?.url ?? "");
      return { name, kind: "read", target: url.replace(/^https?:\/\/(www\.)?/, ""), detail: url, now: "웹 페이지 읽는 중" };
    }
    case "bash": {
      const cmd: string = args?.command ?? "";
      if (runsProgram(cmd, /\bondra-browser\b|(?:^|\/)browse(?=\s|$)/)) return { name, kind: "browser", target: cmd.replace(/^.*?(?:ondra-browser|(?:^|\/)browse)\s+(--\S+\s+\S+\s+)*/, ""), detail: cmd, now: describeBrowser(cmd).nowKo };
      if (isTestRun(cmd)) return { name, kind: "test", target: cmd, detail: cmd, now: "테스트 실행 중" };
      return { name, kind: "bash", target: cmd, detail: cmd, now: describeCommand(cmd).nowKo };
    }
    case "jobs_search":
      return { name, kind: "search", target: String(args?.query ?? ""), detail: JSON.stringify(args ?? {}), now: "작업 찾는 중" };
    case "job_read":
      return { name, kind: "read", target: jobName(args?.id), detail: JSON.stringify(args ?? {}), now: "작업 살펴보는 중" };
    case "job_tell":
      return { name, kind: "other", target: jobName(args?.id), detail: String(args?.message ?? ""), now: "다른 작업에 전달하는 중" };
    case "drawing": {
      const draws = [args?.add, args?.change, args?.remove].some((x) => Array.isArray(x) && x.length);
      return { name, kind: draws ? "edit" : "read", target: base(path), detail: path, now: `${base(path)} ${draws ? "그리는 중" : "보는 중"}` };
    }
    case "computer": {
      const s = computerStep(args);
      return { name, kind: "desktop", act: s.action, target: s.target ?? "", detail: JSON.stringify(args ?? {}), now: describeComputer(s.action, s.target).nowKo };
    }
    default:
      return { name, kind: "other", target: name, detail: JSON.stringify(args ?? {}), now: name };
  }
}

const keepsRunning = (cmd: string) =>
  /(&\s*$|&\s*disown|\bnohup\b|tail\s+-f|\b(dev|serve|start)\s*$|\bvite\b(?!\s+build)|tauri dev|next dev|\.app\/Contents\/MacOS\/)/.test(cmd) ||
  (/--watch\b|\bwatch\b/.test(cmd) && !/\bgh\s+(run\s+watch|pr\s+checks)\b/.test(cmd));

export function closeOpen(t: Task, at = Date.now()) {
  for (const s of t.shells) if (!s.endedAt) (s.endedAt = at), (s.stopped = true);
  for (const e of t.entries) if (e.kind === "tool" && !e.tool.endedAt) (e.tool.endedAt = at), (e.tool.stopped = true);
}

const screenshotIn = (cmd: string) => cmd.match(/\bscreenshot\b(?:\s+--\S+)*\s+(["']?)(\/[^"'\s]+\.(?:png|jpe?g))\1/)?.[2];

export function mergeCards(before: Handoff | undefined, after: Handoff): Handoff {
  if (!before) return after;
  const both = <T,>(a: T[] = [], b: T[] = [], key: (x: T) => string = String) => [...a, ...b].filter((x, i, all) => all.findIndex((y) => key(y) === key(x)) === i);
  const found = both(before.found, after.found);
  return {
    did: both(before.did, after.did),
    next: after.next || before.next,
    evidence: both(before.evidence, after.evidence, (e) => `${e.kind}:${e.ref}`),
    ...(found.length ? { found } : {}),
    ...(after.doneWhen || before.doneWhen ? { doneWhen: after.doneWhen || before.doneWhen } : {}),
  };
}

export function openChecks(blocks: any[], listed: { what: string }[]): string[] {
  const said = listed.map((u) => u.what.trim());
  return blocks
    .filter((b) => b?.type === "checklist" && Array.isArray(b.items))
    .flatMap((b) => b.items.filter((i: any) => i && i.done === false && String(i.label ?? "").trim()).map((i: any) => String(i.label).trim()))
    .filter((l: string, i: number, all: string[]) => all.indexOf(l) === i && !said.some((w) => w.includes(l) || l.includes(w)));
}

const sameAsk = (a: Decision, b: Decision) =>
  !a.ui && a.kind === b.kind && a.question.trim() === b.question.trim() &&
  a.options.map((o) => o.label).join("\n") === b.options.map((o) => o.label).join("\n") &&
  (a.form ?? []).map((f) => f.label).join("\n") === (b.form ?? []).map((f) => f.label).join("\n");

function applyBlocks(t: Task, items: any[], run: Run) {
  const sent = items;
  for (const b of items) {
    if (!b || typeof b !== "object" || typeof b.type !== "string") continue;
    switch (b.type) {
      case "now":
        if (b.text && !chineseOnly(String(b.text))) {
          t.now = t.intent = String(b.text).slice(0, 140);
          const said = t.now;
          queueMicrotask(() => recallOnTheWay(t.id, run, [said], false));
        }
        run.quietTools = 0;
        run.planMovedAt = Date.now();
        if (b.step !== undefined) moveTo(t.plan, b.step);
        break;
      case "plan":
        if (Array.isArray(b.steps)) {
          t.plan = nextPlan(t.plan, b.steps);
          run.quietTools = 0;
          run.planMovedAt = Date.now();
          run.replanCalls = undefined;
          t.planAsk = undefined;
        }
        break;
      case "ask": {
        if (t.self) {
          push(t, { kind: "note", text: "자동 검사라 묻지 않고 스스로 정해요" });
          void tell(t.id, SELF_DECIDES, { by: "ondra", shown: tr("묻지 않고 정하기") });
          break;
        }
        const round = readRound(b);
        const clarity = readClarity(b.clarity);
        const fields = readFields(b.fields);
        const d: Decision = round ? roundDecision({ id: uid("d"), taskId: t.id, at: Date.now(), context: Array.isArray(b.context) ? b.context : [] }, round.qs, [], round.clarity) : {
          id: uid("d"),
          taskId: t.id,
          at: Date.now(),
          kind: "ask",
          ...(clarity ? { clarity } : {}),
          question: String(b.question ?? "확인 필요"),
          ...(fields ? { form: fields } : {}),
          options: (Array.isArray(b.options) && b.options.length ? b.options : fields ? ["보내기"] : ["진행", "중단"]).slice(0, 5).map((o: any, i: number) => {
            const label = String(o && typeof o === "object" ? (o.label ?? o.name ?? "") : o);
            const note = o && typeof o === "object" && o.note ? String(o.note) : undefined;
            return { id: label, label, primary: i === 0, ...(note ? { note } : {}) };
          }),
          context: Array.isArray(b.context) ? b.context : [],
        };
        const open = state.decisions.find((x) => x.taskId === t.id);
        if (!open || !sameAsk(open, d)) setState("decisions", (list) => [...list.filter((x) => x.taskId !== t.id), d]);
        run.asked = true;
        break;
      }
      case "remember": {
        const scope = b.scope === "global" || b.scope === "space" ? b.scope : "project";
        const id = addMemory(String(b.text ?? ""), scope, {
          space: t.space,
          project: scope === "project" ? homeDir(t) : undefined,
          kind: KIND_IDS.includes(b.kind) ? b.kind : undefined,
          replaces: typeof b.replaces === "string" ? b.replaces : undefined,
          key: typeof b.key === "string" && b.key.trim() ? b.key.trim().slice(0, 64) : undefined,
          paths: Array.isArray(b.paths) ? b.paths.map(String).slice(0, 8) : undefined,
          taskId: t.id,
          quiet: true,
        });
        void import("./tidy").then((m) => m.ruleSaid(id));
        if (id) push(t, { kind: "note", text: `메모리에 저장 · ${String(b.text).slice(0, 120)}` });
        break;
      }
      case "notes": {
        const p = t.project && !t.parentId ? projectById(t.project, t.space) : undefined;
        const md = p ? notesMarkdown(p.name, t.title, b) : undefined;
        if (!p || !md) break;
        void writeNotes(p.id, md).then((ok) => ok && updateTask(t.id, (x) => void push(x, { kind: "note", text: "프로젝트 노트 갱신" })));
        break;
      }
      case "pet": {
        const id = typeof b.id === "string" ? b.id : "";
        if (!id || t.parentId) break;
        void import("./pet").then((m) => m.wearPet(id));
        push(t, { kind: "note", text: "펫을 화면에 띄웠어요" });
        break;
      }
      case "merge":
      case "discard":
      case "keep":
        run.land = b.type === "merge" && b.kind === "fix" ? "fix" : b.type;
        break;
      case "handoff":
        run.handoff = mergeCards(run.handoff ?? run.pendingHandoff, {
          did: Array.isArray(b.did) ? b.did.map(String) : [],
          next: String(b.next ?? ""),
          evidence: Array.isArray(b.evidence) ? b.evidence : [],
          found: Array.isArray(b.found) ? b.found.map(String) : undefined,
          doneWhen: b.doneWhen ? String(b.doneWhen) : undefined,
        });
        break;
      case "done": {
        run.done = String(b.summary ?? "완료");
        t.saidDone = run.done;
        if (b.result) t.result = String(b.result).slice(0, 8000);
        const items: Evidence[] = Array.isArray(b.evidence) ? b.evidence.filter((e: any) => e && e.ref).map((e: any) => ({ kind: String(e.kind ?? "file"), ref: String(e.ref), ok: e.ok !== false, note: e.note ? String(e.note) : undefined })) : [];
        const listed = readUnverified(b.unverified);
        const unverified = [...listed.map(uncheckedLine), ...openChecks(sent, listed)];
        run.bare = unreasoned(listed).map((u) => u.what);
        run.evidence = [...(run.evidence ?? []).filter((o) => !items.some((n) => n.kind === o.kind && n.ref === o.ref)), ...items];
        run.unverified = unverified;
        if (items.length || unverified.length) push(t, { kind: "block", block: { type: "evidence", items, unverified } });
        break;
      }
      case "subagent": {
        if (t.parentId || !(b.task || b.title)) break;
        const live = state.tasks.filter((x) => x.parentId === t.id && x.status !== "done" && x.status !== "failed").length;
        if (live >= 6) break;
        if (b.plan_review === true || /계획 검토|plan review/i.test(String(b.title ?? ""))) {
          const had = state.tasks.find((x) => x.parentId === t.id && isPlan(x) && x.status !== "failed");
          if (had) {
            const jobId = t.id;
            const message = reviewGoing(had)
              ? "(Ondra) The plan review is still running. Its result comes to you by itself: go on with what doesn't depend on it, or end your turn and wait."
              : "(Ondra) This plan was already reviewed once; its result is above. Don't start another: fix the plan and build.";
            run.refused = message;
            queueMicrotask(() => void request(agentOf(jobId), { type: "steer", message }).catch(() => {}));
            break;
          }
          const ids = planKids(String(b.task ?? b.title)).map((k) => spawnChild(t, k.title, k.ask, false, k.extra).id);
          const last = t.entries[t.entries.length - 1];
          if (last?.kind === "spawn") last.childIds.push(...ids);
          else push(t, { kind: "spawn", childIds: ids });
          break;
        }
        const review = b.review === true || /code-review|리뷰|교차 검토|crosscheck/i.test(String(b.title ?? ""));
        const had = review ? state.tasks.find((x) => x.parentId === t.id && x.review && x.status !== "failed") : undefined;
        const before = review && !had && !editedCode(t) ? reviewedBefore(t) : undefined;
        if (before) {
          push(t, { kind: "note", text: "이전 작업의 리뷰가 그대로 유효해요" });
          const jobId = t.id;
          const message = `(Ondra) The job this carries on was already reviewed ("${reviewName(before)}") and its findings were fixed there; you haven't changed code since. That review covers this: don't start another one, go on with the next step.`;
          run.refused = message;
          queueMicrotask(() => void request(agentOf(jobId), { type: "steer", message }).catch(() => {}));
          break;
        }
        if (had) {
          const going = reviewGoing(had);
          push(t, { kind: "note", text: going ? "리뷰가 아직 진행 중이에요" : "리뷰는 이미 한 번 받았어요" });
          const jobId = t.id;
          const message = going
            ? `(Ondra) A review is already running ("${reviewName(had)}"). Its findings come to you by themselves when it ends. Don't start another one and never ask the user for them: go on with what doesn't depend on it, or end your turn and wait.`
            : `(Ondra) This job was already reviewed once ("${reviewName(had)}"). Don't start another review. What it found:\n\n${lensText(lensesOf(had)) || "(nothing written)"}\n\nFix P1·P2 only, re-run the tests that cover them, and finish.`;
          if (!going) {
            run.refused = message;
            t.pending = [...(t.pending ?? []), { text: message, from: had.id }];
          }
          queueMicrotask(() => void request(agentOf(jobId), { type: "steer", message }).catch(() => {}));
          break;
        }
        const ask = String(b.task ?? b.title);
        const kids = review ? lensKids(t, ask) : [{ title: String(b.title ?? "서브에이전트"), ask, extra: {} }];
        const ids = kids.map((k) => spawnChild(t, k.title, k.ask, review, k.extra).id);
        const last = t.entries[t.entries.length - 1];
        if (last?.kind === "spawn") last.childIds.push(...ids);
        else push(t, { kind: "spawn", childIds: ids });
        break;
      }
      case "memory-check":
        if (t.review) t.memoryCheck = readMemoryCheck(b.items);
        break;
      default: {
        if (b.type === "shot" && b.path) t.shot = b.path;
        const live = liveKey(b.live);
        if (live) {
          b.live = live;
          const i = t.entries.findIndex((e) => e.kind === "block" && e.block.live === live);
          if (i >= 0) t.entries.splice(i, 1);
        }
        push(t, { kind: "block", block: b as Block });
      }
    }
  }
}

function spawnChild(parent: Task, title: string, ask: string, review = false, extra: Partial<Task> = {}): Task {
  const child: Task = {
    id: uid("t"),
    space: parent.space,
    ...(parent.reach?.length ? { reach: parent.reach } : {}),
    topic: parent.topic,
    title: cutTitle(title) || "서브에이전트",
    ask,
    cwd: parent.cwd,
    status: "queued",
    priority: parent.priority,
    weight: "light",
    accountId: parent.accountId,
    createdAt: Date.now(),
    now: "대기 중",
    plan: [],
    legs: [],
    entries: [{ id: uid("e"), at: Date.now(), kind: "user", text: ask }],
    shells: [],
    inbox: [],
    parentId: parent.id,
    ...(parent.agent ? { agent: parent.agent } : {}),
    review: review || undefined,
    isolate: false,
    model: parent.model,
    permission: parent.permission,
    ...extra,
    thinking: withoutPersist(extra.thinking ?? parent.thinking),
  };
  setState("tasks", (list) => [...list, child]);
  queueMicrotask(schedule);
  return child;
}

export const childrenOf = (id: string) => [...kidsOf(id)];
const activeKids = (id: string) => childrenOf(id).filter((t) => t.status === "queued" || t.status === "running" || t.status === "waiting");

const resultHead = (child: Task) =>
  child.pair ? reviewName(child) : child.status === "done" ? (child.review ? `리뷰 결과가 왔어요 ("${child.title}")` : `서브에이전트 "${child.title}" 완료`) : `서브에이전트 "${child.title}" 실패`;

function resultMessage(child: Task, left: number, memory?: { lines: string[]; split: string[] }) {
  const body = child.pair
    ? crosscheckMessage(lensesOf(child), memory ?? { lines: [], split: [] })
    : child.status === "done"
      ? child.review
        ? `${resultHead(child)}:\n\n${child.result ?? child.summary ?? ""}\n\n${REVIEW_FIX}`
        : `${resultHead(child)}: ${child.summary ?? ""}${child.result ? `\n\n${child.result}` : ""}`
      : `${resultHead(child)}: ${child.error ?? "알 수 없는 오류"}`;
  return `${body}\n\n(남은 서브에이전트: ${left}개)`;
}

function hold(id: string, text: string, extra: { from?: string; shown?: string } = {}) {
  updateTask(id, (x) => (x.pending = [...(x.pending ?? []), { text, ...extra }]));
}
function unhold(id: string, text: string) {
  updateTask(id, (x) => {
    const i = (x.pending ?? []).findIndex((p) => p.text === text);
    if (i >= 0) x.pending!.splice(i, 1);
    if (!x.pending?.length) x.pending = undefined;
  });
}
const markTaken = (kids: string[]) => {
  const at = Date.now();
  const all = new Set(kids.flatMap((k) => { const c = taskById(k); return c?.pair ? lensesOf(c).map((x) => x.id) : [k]; }));
  for (const k of all) updateTask(k, (c) => (c.taken = at));
};
function heard(id: string, gone: { text: string; from?: string }[]) {
  if (!gone.length) return;
  updateTask(id, (x) => {
    for (const g of gone) {
      const i = (x.pending ?? []).findIndex((p) => p.text === g.text);
      if (i >= 0) x.pending!.splice(i, 1);
    }
    if (!x.pending?.length) x.pending = undefined;
  });
  markTaken(gone.flatMap((g) => (g.from ? [g.from] : [])));
}

function recallOnTheWay(id: string, run: Run, about: string[], names: boolean) {
  const seen = (run.things ??= new Set());
  const todo = about.filter((x) => !seen.has(x.toLowerCase()));
  if (!todo.length) return;
  for (const x of todo) seen.add(x.toLowerCase());
  const t0 = taskById(id);
  if (!t0 || t0.lens) return;
  const query = todo.join(" ");
  void (async () => {
    await prepareQuery(query, 800);
    const t = taskById(id);
    if (!t || runs.get(id) !== run || !run.streaming || run.asked) return;
    const hits = recallNow(t, query, names);
    if (!hits.length) return;
    markUsed(hits.map((m) => m.id));
    const more = hits.length > 1 ? ` 외 ${hits.length - 1}개` : "";
    updateTask(id, (x) => {
      x.recalled = [...(x.recalled ?? []), ...hits.map((m) => m.id)];
      push(x, { kind: "note", text: `기억 불러옴 · ${hits[0].text.slice(0, 80)}${more}` });
    });
    const what = names ? todo.join(", ") : "the step you're on";
    void request(agentOf(id), {
      type: "steer",
      message: `(Ondra) From the user's memory, about ${what} (not in what you were given at the start):\n${memoryLines(hits).join("\n")}\nFollow what applies to this work; ignore what doesn't.`,
    }).catch(() => {});
  })();
}

function tookMessage(id: string, text: string) {
  const p = (taskById(id)?.pending ?? []).find((x) => text === x.text || text.startsWith(x.text));
  if (p) heard(id, [{ ...p }]);
  const run = runs.get(id);
  if (run?.replanFor && (text === run.replanFor || text.startsWith(run.replanFor))) {
    run.replanFor = undefined;
    run.replanCalls = 0;
  }
}

function askReplan(id: string, run: Run) {
  run.replanCalls = undefined;
  const t = taskById(id);
  if (!t) return;
  if (t.planAsk) updateTask(id, (x) => (x.planAsk = undefined));
  if (!run.streaming) return;
  const list = t.plan.length ? `\nCurrent list:\n${planText(t.plan).join("\n")}` : "";
  void request(agentOf(id), {
    type: "steer",
    message: `(Ondra) The user's message came in ${REPLAN_CALLS} tool calls ago and your to-do list hasn't changed.${list}\nIf it added or changed work, send the updated plan block now: put it where it belongs by what depends on what, mark it "user": true, and say in one line where it went. If it only asked something, carry on.`,
  }).catch(() => {});
}

const userText = (m: any): string =>
  typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.filter((c: any) => c?.type === "text").map((c: any) => String(c.text ?? "")).join("") : "";

function missedReviews(t: Task): Task[] {
  return childrenOf(t.id).filter(
    (k) =>
      k.review &&
      (k.pair ? !reviewGoing(k) && lensesOf(k)[0]?.id === k.id : k.status === "done") &&
      !k.taken &&
      !(t.pending ?? []).some((p) => p.from && (p.from === k.id || (k.pair && lensesOf(k).some((x) => x.id === p.from)))) &&
      !t.inbox.some((m) => m.startsWith(resultHead(k))) &&
      !t.entries.some((e) => e.kind === "turn" && e.at > (k.finishedAt ?? 0)),
  );
}

function owedAtStart(t: Task, resume: boolean): { texts: string[]; kids: string[] } {
  const held = t.pending ?? [];
  const missed = resume ? missedReviews(t) : [];
  const inInbox = childrenOf(t.id).filter((k) => (k.status === "done" || k.status === "failed") && t.inbox.some((m) => m.startsWith(resultHead(k))));
  return {
    texts: [...held.map((p) => p.text), ...missed.map((k) => resultMessage(k, activeKids(t.id).length))],
    kids: [...held.flatMap((p) => (p.from ? [p.from] : [])), ...missed.map((k) => k.id), ...inInbox.map((k) => k.id)],
  };
}

async function untaken(id: string, run: Run, agent: string): Promise<boolean> {
  const held = (taskById(id)?.pending ?? []).map((p) => ({ ...p }));
  if (!held.length) return false;
  const q = await request(agent, { type: "clear_queue" }).catch(() => null);
  const queued: string[] = [...(q?.steering ?? []), ...(q?.followUp ?? [])];
  const left = held.filter((p) => queued.some((m) => m === p.text || m.startsWith(p.text)));
  heard(id, held.filter((p) => !left.some((l) => l.text === p.text)));
  if (!left.length || runs.get(id) !== run) return false;
  if (run.handoff) {
    updateTask(id, (x) => {
      x.pending = undefined;
      x.inbox.push(...left.map((p) => p.text));
    });
    return false;
  }
  if (left.some((p) => p.text === run.refused)) run.refused = undefined;
  try {
    run.turnStart = Date.now();
    for (const p of left) await request(agent, { type: "prompt", message: p.text });
    return true;
  } catch {
    return false;
  }
}

async function deliver(child: Task) {
  const parent = child.parentId ? taskById(child.parentId) : undefined;
  if (!parent) return;
  if (child.pair && reviewGoing(child)) return;
  const memory = child.pair ? await settleMemory(parent, lensesOf(child)) : undefined;
  const left = activeKids(parent.id).length;
  const message = resultMessage(child, left, memory);
  const run = runs.get(parent.id);
  const agent = agentOf(parent.id);
  if (!run || !isAlive(agent) || parent.status === "paused" || parent.status === "done" || parent.status === "failed") {
    updateTask(parent.id, (x) => x.inbox.push(message));
    return;
  }
  if (run.handoff || run.pendingHandoff) {
    updateTask(parent.id, (x) => x.inbox.push(message));
    if (run.pendingHandoff && !left && !run.streaming) {
      const card = run.pendingHandoff;
      run.pendingHandoff = undefined;
      await newSession(parent.id, run, card);
    }
    return;
  }
  hold(parent.id, message, { from: child.id });
  try {
    if (run.streaming) await request(agent, { type: "follow_up", message });
    else {
      run.turnStart = Date.now();
      updateTask(parent.id, (x) => {
        x.status = "running";
        x.now = "서브에이전트 결과 확인 중";
      });
      await request(agent, { type: "prompt", message });
    }
  } catch {
    unhold(parent.id, message);
    updateTask(parent.id, (x) => x.inbox.push(message));
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "repo";

function branchName(b?: string) {
  const m = /^(feat|fix|docs|refactor|test|chore|build|ci|perf|style)\/([a-z0-9][a-z0-9-]{1,40})$/.exec((b ?? "").trim().toLowerCase());
  return m ? `${m[1]}/${m[2].replace(/-+$/, "")}` : undefined;
}

async function worktreeGone(t: Task): Promise<boolean> {
  const w = t.worktree;
  if (!w || t.parentId || !(t.isolate ?? state.settings.isolate)) return false;
  if (w.state !== "open") return true;
  const there = await fsRead(`${w.path}/.git`).catch(() => null);
  return !there || !!(there as { error?: string }).error;
}

export const gitEnv = (t: Task) => spaceEnv(spaceById(t.space)).catch((): Env => []);

async function inWorktree(dir: string): Promise<boolean> {
  const parts = dir.replace(/\/+$/, "").split("/");
  for (let n = parts.length; n > 1 && parts.length - n < 6; n--) {
    const f = await fsRead(`${parts.slice(0, n).join("/")}/.git`).then(
      (x) => x,
      (e) => (/파일이 없어요/.test(String(e)) ? null : "checkout"),
    );
    if (f === null) continue;
    return f !== "checkout" && typeof f.text === "string" && /^gitdir:/.test(f.text);
  }
  return false;
}

async function isolate(id: string): Promise<boolean> {
  const t = taskById(id);
  if (!t || t.parentId || !(t.isolate ?? state.settings.isolate)) return true;
  const old = t.worktree;
  if (old && !(await worktreeGone(t))) return true;
  const cwd = old ? `${old.repo}${old.sub ? `/${old.sub}` : ""}` : expand(t.cwd || spaceById(t.space).folder || "~");
  if (!old && (await inWorktree(cwd))) return true;
  const name = cwd.split("/").filter(Boolean).pop() ?? "repo";
  const again = old ? `-${Date.now().toString(36).slice(-4)}` : "";
  const dest = `${engine.info.dataDir}/worktrees/${slug(name)}-${id}${again}`;
  const branch = branchName(t.branch) ?? `task/${id}`;
  const taken = (e: unknown) => /already exists|이미/.test(String(e instanceof Error ? e.message : e));
  try {
    const env = await gitEnv(t);
    const w = await worktreeCreate(cwd, dest, branch, env).catch((e) =>
      taken(e) ? worktreeCreate(cwd, dest, `${branch}-${Date.now().toString(36).slice(-5)}`, env) : Promise.reject(e),
    );
    const at = (await gitChanges(w.repo).catch(() => null))?.branch;
    const from = at && at !== "HEAD" ? at : undefined;
    updateTask(id, (x) => {
      x.worktree = { ...w, state: "open", ...(from ? { from } : {}) };
      x.cwd = w.sub ? `${w.path}/${w.sub}` : w.path;
      push(x, { kind: "note", text: `작업 전용 브랜치 ${w.branch}에서 시작해요` });
    });
    return true;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/저장소가 아니|커밋이 하나도|폴더가 없/.test(msg)) {
      updateTask(id, (x) => (x.isolate = false));
      return true;
    }
    const why = msg.split("\n").map((l) => l.trim()).filter((l) => l && !/^Preparing worktree/.test(l))[0] ?? msg;
    fail(id, `작업 폴더를 만들지 못했어요: ${why}`);
    return false;
  }
}

export async function mergeTask(id: string): Promise<boolean> {
  { const r = far(id, "mergeTask", [id]); if (r) return r as never; }
  const why = await mergeWhy(id);
  if (why === undefined) return true;
  toast(/conflict|충돌/i.test(why) ? tr("충돌이 있어서 병합하지 못했어요") : tr("병합하지 못했어요 · {why}", { why: why.split("\n")[0] }), "bad");
  return false;
}

async function mergeWhy(id: string): Promise<string | undefined> {
  const t = taskById(id);
  const w = t?.worktree;
  if (!t || !w || w.state !== "open") return "이 작업에는 합칠 브랜치가 없어요";
  if (t.status === "running" || t.status === "waiting") pauseTask(id);
  try {
    const env = await gitEnv(t);
    const into = await worktreeMerge(w.repo, w.path, w.branch, t.title, env);
    const left = await dropWorktree(t, false, env);
    updateTask(id, (x) => {
      const now = Date.now();
      x.worktree = { ...w, state: "merged", into, ...(left ? { left } : {}) };
      x.cwd = homeDir(x);
      x.mergedAt = now;
      push(x, { kind: "note", text: left ? `${into}에 병합` : `${into}에 병합 · 워크트리 정리` });
      if (x.status !== "done") {
        x.status = "done";
        x.plan = closePlan(x.plan);
        x.finishedAt = now;
        x.summary ||= `${into}에 병합`;
      }
    });
    toast(tr("{into}에 병합했어요", { into }));
    return undefined;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

const mergeFailed = (why: string, home: string) =>
  `(Ondra) Merging your branch into ${home} failed. Git said:\n${why.trim()}\n` +
  "Find out why. If the original folder has the user's own uncommitted changes in the way, don't touch them: " +
  "name the files and ask (an ask block) what to do with them. A conflict: resolve it on your branch (merge the target in, fix, commit). " +
  'Once the way is clear, send {"type":"merge"} with your done to try again.';

export async function askMerge(id: string, why?: string) {
  const t = taskById(id);
  const w = t?.worktree;
  if (!t || t.parentId || !w || w.kept || t.status !== "done") return;
  if (state.decisions.some((d) => d.taskId === id)) return;
  const pr = prOf(t);
  if (pr) return t.self ? undefined : askMergePr(id, pr);
  if (w.state !== "open") return;
  const c = await gitChanges(w.path, w.base).catch(() => null);
  if (!c?.isRepo || !c.files.length) return;
  const home = homeDir(t).split("/").filter(Boolean).pop() ?? homeDir(t);
  const github = await gitOnGithub(homeDir(t)).catch(() => false);
  if (t.self) return selfLands(id, github);
  const into = github ? null : await homeBranch(t);
  const now = taskById(id);
  if (now?.status !== "done" || now.worktree?.state !== "open" || state.decisions.some((x) => x.taskId === id)) return;
  const d: Decision = {
    id: uid("d"),
    taskId: id,
    at: Date.now(),
    kind: "merge",
    question: `${why ? `${why} · ` : ""}${
      github
        ? tr("바뀐 파일 {n}개를 PR로 올릴까요?", { n: c.files.length })
        : into
          ? tr("바뀐 파일 {n}개를 {home}의 {branch} 브랜치에 합칠까요?", { n: c.files.length, home, branch: into })
          : tr("바뀐 파일 {n}개를 {home}에 합칠까요?", { n: c.files.length, home })
    }`,
    options: [
      { id: "pr", label: tr("PR로 올리기"), primary: true },
      ...(github ? [] : [{ id: "merge", label: tr("합치기"), note: into ? tr("원래 폴더의 지금 브랜치({branch})에 합쳐요", { branch: into }) : tr("원래 폴더의 지금 브랜치에 합쳐요") }]),
      { id: "discard", label: tr("버리기") },
    ],
    context: [],
  };
  setState("decisions", (list) => [...list.filter((x) => x.taskId !== id), d]);
  updateTask(id, (x) => (x.unread = true));
}

async function askMergePr(id: string, pr: { url: string; n: string }) {
  const t = taskById(id);
  if (!t) return;
  let open = false;
  try {
    open = JSON.parse(await ghPrState(pr.url, await gitEnv(t))).pr?.state === "OPEN";
  } catch {
    open = false;
  }
  const now = taskById(id);
  if (!open || now?.status !== "done" || now.worktree?.kept || state.decisions.some((x) => x.taskId === id)) return;
  const d: Decision = {
    id: uid("d"),
    taskId: id,
    at: Date.now(),
    kind: "merge",
    question: tr("PR #{n} 머지할까요?", { n: pr.n }),
    options: [
      { id: "merge-pr", label: tr("머지하기"), primary: true, note: tr("GitHub에서 PR을 합치고 브랜치를 지워요") },
      { id: "keep", label: tr("그대로 두기"), note: tr("PR을 열어 둔 채로 둬요") },
    ],
    context: [],
  };
  setState("decisions", (list) => [...list.filter((x) => x.taskId !== id), d]);
  updateTask(id, (x) => (x.unread = true));
}

async function selfLands(id: string, github: boolean) {
  const note = github ? "자동 검사라 묻지 않고 PR로 올려요" : "자동 검사라 묻지 않고 브랜치로 남겨 둬요";
  if (taskById(id)?.entries.some((e) => e.kind === "note" && e.text === note)) return;
  updateTask(id, (x) => push(x, { kind: "note", text: note }));
  if (github) await tell(id, `${PR_ASK} ${SELF_MERGE}`, { by: "ondra", shown: tr("PR로 올리기") });
}

const homeBranch = async (t: Task): Promise<string | null> => {
  const b = t.worktree ? (await gitChanges(t.worktree.repo).catch(() => null))?.branch : null;
  return b && b !== "HEAD" ? b : null;
};

const ranChecks = (t: Pick<Task, "entries">) => {
  for (let i = (t.entries ?? []).length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "block" && e.block.type === "evidence")
      return e.block.items.some((x) => (x.kind === "test" || x.kind === "build") && x.check === "ran" && x.ok !== false && !x.why);
  }
  return false;
};

export const fixLands = (t: Pick<Task, "unverified" | "entries">) => state.settings.autoMergeFixes !== false && !t.unverified?.length && ranChecks(t);

export const LAND_STREAK = 3;

export function noteLandAnswer(t: Task, pick: "merge" | "pr" | "discard", now = Date.now()): string | null {
  const folder = projectById(t.project, t.space)?.folder;
  if (!folder) return null;
  const list = [...(state.landAnswers ?? []), { folder, pick, at: now }].slice(-60);
  setState("landAnswers", list);
  if (pick === "discard") return null;
  const last = list.filter((a) => a.folder === folder && a.pick !== "discard").slice(-LAND_STREAK);
  if (last.length < LAND_STREAK || last.some((a) => a.pick !== pick)) return null;
  const text =
    pick === "merge"
      ? tr("이 프로젝트에서 작업이 끝나면 묻지 않고 원래 폴더에 합쳐요 (사용자가 {n}번 연속 합치기를 골랐어요)", { n: LAND_STREAK })
      : tr("이 프로젝트에서 작업이 끝나면 묻지 않고 PR로 올려요 (사용자가 {n}번 연속 PR을 골랐어요)", { n: LAND_STREAK });
  const had = state.memory.find((m) => !m.invalidAt && m.scope === "project" && m.project === folder && m.key === "land");
  if (had?.text === text) return null;
  return addMemory(text, "project", { space: t.space, project: folder, kind: "decision", key: "land", importance: 4, by: "agent", source: "ondra", taskId: t.id });
}

export const SELF_DECIDES =
  "(Ondra) Ondra started this job by itself, so nobody is asked here: the user doesn't know about it. Decide yourself from the rule and the code; when it isn't clear, change nothing and say why with done. What you couldn't check goes in unverified.";

const PR_ASK = "Push your branch and open a pull request for it (follow the project's memory for the base branch, account and PR rules), then send done with the PR link.";

export const SELF_MERGE =
  "Then decide who merges it. Only when all of these hold, wait for its checks to pass and merge it the repository's way: the repository's owner is the signed-in GitHub account itself (`gh api user -q .login` equals the owner; an organization or another person is not), and neither the project's memory nor the user's rules say that a person merges or approves. Otherwise leave it open and say so in your done.";

export async function syncHome(t: Task) {
  const home = homeDir(t);
  if (!(await gitOnGithub(home).catch(() => false))) return;
  const r = await gitSyncHome(home, await gitEnv(t)).catch((e) => ({ state: "skipped", branch: "", note: String(e) }) as const);
  logInfo("land", `${t.id} home ${home}: ${r.state} ${r.branch} ${r.note}`);
  if (r.state === "updated") updateTask(t.id, (x) => push(x, { kind: "note", text: r.branch === "main" ? "로컬 main을 GitHub 최신으로 맞췄어요" : "로컬 기본 브랜치를 GitHub 최신으로 맞췄어요" }));
}

function markPr(id: string) {
  const t = taskById(id);
  const pr = t && !t.parentId && t.worktree?.state === "open" && !t.worktree.pr ? prOf(t) : undefined;
  if (pr) updateTask(id, (x) => x.worktree && (x.worktree.pr = pr.url));
}

export async function landBranch(id: string, land?: "merge" | "discard" | "fix" | "keep") {
  const t = taskById(id);
  if (!t || t.worktree?.state !== "open") return;
  if (land === "discard") return discardTask(id);
  markPr(id);
  if (land === "keep") {
    updateTask(id, (x) => {
      if (x.worktree) x.worktree.kept = true;
      push(x, { kind: "note", text: "브랜치를 그대로 남겨 뒀어요" });
    });
    return;
  }
  if (land === "fix" && !fixLands(t) && t.self) return askMerge(id);
  if (land === "fix" && !fixLands(t))
    return askMerge(id, state.settings.autoMergeFixes === false ? undefined : t.unverified?.length ? tr("확인 못 한 게 있어요") : tr("테스트·빌드를 돌린 기록이 없어요"));
  if ((land === "merge" || land === "fix") && (await gitOnGithub(homeDir(t)).catch(() => false))) {
    updateTask(id, (x) => push(x, { kind: "note", text: land === "fix" ? "확인된 수정이라 묻지 않고 PR로 올려요" : "묻지 않고 PR로 올려요" }));
    return void (await tell(id, t.self ? `${PR_ASK} ${SELF_MERGE}` : PR_ASK, { by: "ondra", shown: tr("PR로 올리기") }));
  }
  if (land === "merge" || land === "fix") {
    const from = t.worktree?.from;
    const now = from ? await homeBranch(t) : null;
    if (from && now && now !== from) return askMerge(id, tr("원래 폴더가 지금 {now} 브랜치예요 ({from}에서 시작했어요)", { now, from }));
  }
  if (land === "fix") updateTask(id, (x) => push(x, { kind: "note", text: "확인된 수정이라 묻지 않고 합쳐요" }));
  if (land === "merge" || land === "fix") {
    const why = await mergeWhy(id);
    if (why !== undefined) await tell(id, mergeFailed(why, homeDir(t)), { by: "ondra", shown: tr("병합하지 못했어요") });
    return;
  }
  await askMerge(id);
}

export function prOf(t: Task): { url: string; n: string } | undefined {
  const re = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g;
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    const text = e.kind === "tool" ? `${e.tool.target} ${e.tool.detail ?? ""}` : e.kind === "block" ? JSON.stringify(e.block) : "text" in e ? String(e.text ?? "") : "";
    const all = [...text.matchAll(re)];
    if (all.length) {
      const m = all[all.length - 1];
      return { url: m[0], n: m[1] };
    }
  }
  return undefined;
}

export async function closeWorktree(id: string) {
  { const r = far(id, "closeWorktree", [id]); if (r) return r as never; }
  const t = taskById(id);
  const w = t?.worktree;
  if (!t || !w || w.state !== "open") return;
  if (t.status === "running" || t.status === "waiting") pauseTask(id);
  const left = await dropWorktree(t, true, await gitEnv(t), true);
  updateTask(id, (x) => {
    x.worktree = { ...w, state: "discarded", ...(left ? { left } : {}) };
    x.cwd = homeDir(x);
    push(x, { kind: "note", text: "워크트리 정리 · 변경은 PR에 있어요" });
  });
}

export async function discardTask(id: string) {
  { const r = far(id, "discardTask", [id]); if (r) return r as never; }
  const t = taskById(id);
  const w = t?.worktree;
  if (!t || !w || w.state !== "open") return;
  if (t.status === "running" || t.status === "waiting") pauseTask(id);
  const left = await dropWorktree(t, false, await gitEnv(t), true);
  updateTask(id, (x) => {
    x.worktree = { ...w, state: "discarded", ...(left ? { left } : {}) };
    x.cwd = homeDir(x);
    x.discardedAt = Date.now();
    push(x, { kind: "note", text: "변경을 버렸어요" });
  });
}

export async function startTask(id: string, resume = false, rewind?: { from: string; message: string }) {
  { const r = far(id, "startTask", [id, resume, rewind]); if (r) return r as never; }
  if (!taskById(id)) return;
  updateTask(id, (t) => {
    t.status = "running";
    t.startedAt ??= Date.now();
    t.now = "준비 중";
    t.pausedBy = undefined;
  });
  const before = taskById(id);
  if (resume && before && !before.answer && (await worktreeGone(before))) {
    resume = false;
    updateTask(id, (t) => {
      const last = t.legs[t.legs.length - 1];
      if (last && !last.endedAt) last.endedAt = Date.now();
    });
  }
  const carries = taskById(id)?.follows;
  if (!resume && carries && !taskById(id)?.worktree && finished(taskById(carries))) takeBranch(id, carries);
  if (!resume) claimBranch(id);
  const said = taskById(id);
  if (resume && said?.saidDone && !unread(said).length && !said.pending?.length) {
    finish(id, said.saidDone);
    return;
  }
  if (!resume && !taskById(id)?.answer && !(await isolate(id))) return;
  const t0 = taskById(id);
  if (!t0) return;
  const agent = agentOf(id);
  const spare = !resume && autoRouted(t0) && accountFull(t0.accountId) ? spareAccount(t0.space, t0.accountId, pickFor(t0)) : undefined;
  const account = spaceAccount(t0.space, t0.topic, spare ?? t0.accountId);
  if (!account) return fail(id, tr(NO_ACCOUNT));
  if (account.id !== t0.accountId)
    updateTask(id, (x) => {
      if (!sameService(x.accountId, account.id)) x.model = undefined;
      x.accountId = account.id;
    });
  const cwd = expand(t0.cwd || spaceById(t0.space).folder || "~");
  const prev = runs.get(id);

  updateTask(id, (t) => {
    t.status = "running";
    t.error = undefined;
    t.cwd = cwd;
    t.startedAt ??= Date.now();
    t.finishedAt = undefined;
    if (!t.legs.length || t.legs[t.legs.length - 1].endedAt) t.legs.push({ startedAt: Date.now() });
    t.now = resume ? "이어서 작업 중" : "시작 중";
    t.intent = undefined;
  });

  const run: Run = { text: "", cursor: 0, streaming: false, asked: false, turnStart: 0, planMovedAt: Date.now(), stats: zero(), tools: new Map(), modelTries: prev?.modelTries ?? 0 };
  runs.set(id, run);
  listen(agent, handlers(id, run));
  clearStderr(agent);

  try {
    const t0 = taskById(id)!;
    const t = t0;
    const began = t0.permission ?? "auto";
    const env = [...(await workerEnv(id, t0.space)), ...(await accountEnv(account.id)), ...(await spaceEnv(spaceById(t0.space))), ["ONDRA_PERMISSION", began] as [string, string], ["ONDRA_SPACE", t0.space] as [string, string], ["ONDRA_GITHUB_WRITE", state.settings.githubWrite === false ? "0" : "1"] as [string, string], ["ONDRA_DEVICES_ALLOWED", allowedDevices(t0.space, id).join(",")] as [string, string], ...dataEnv(t0)];
    env.push(["ONDRA_SKILL_PATHS", JSON.stringify(await skillPaths(t0.space))]);
    const secretProject = taskProject(t0);
    if (secretProject) env.push(["ONDRA_SECRETS", `p:${secretProject}`]);
    const model = t.model || modelFor(account.id) || (await ensureModel(account.id));
    const mode = runMode(account.id, model, t.thinking || effortFor(account.id, model));
    run.persist = persists(mode);
    env.push(["ONDRA_MODE", mode]);
    const talkOnly = !canUseTools(account.id, model);
    if (talkOnly && !resume) updateTask(id, (x) => void push(x, { kind: "note", text: "이 모델은 도구를 못 써서 대화만 해요" }));
    await prepareQuery(relatedQuery(t));
    if (!t.parentId) await loadLocalChecks().catch(() => []);
    if (!t0.memorySnapshot) {
      const picked = relatedMemory(t);
      markUsed(picked.map((m) => m.id));
      updateTask(id, (x) => (x.memorySnapshot = memoryLines(picked)));
    }
    const args = [
      "--session-dir",
      `${engine.info.dataDir}/sessions/${id}`,
      ...taskSystem(t, t.project && !t.parentId ? await readNotes(t.project) : undefined, model).flatMap((p) => ["--append-system-prompt", p]),
      "--no-skills",
      ...(model ? ["--model", model] : []),
      "--thinking",
      levelOf(mode),
      ...(await workerExtensions()).flatMap((e) => ["--extension", e]),
      ...(talkOnly ? ["--no-tools"] : [...workerTools(), ...offTools(), ...(await mcpArgs(t0.space))]),
      ...(resume ? ["--continue"] : []),
    ];
    await agentSpawn(agent, cwd, args, env);
    if (runs.get(id) !== run) return agentKill(agent);
    logInfo("engine", `${id} engine started (${model || "account model"}, ${resume ? "resumed" : "new session"}${talkOnly ? ", no tools" : ""}${t.worktree ? ", worktree" : ""})`);
    markAlive(agent);
    const chosen = taskById(id)!.permission ?? "auto";
    if (chosen !== began) await request(agent, { type: "prompt", message: `/ondra-permission ${chosen}` });
    const fresh = taskById(id)!;
    if (resume) run.stats = await rawStats(agent);
    else void rawStats(agent);
    if (rewind) {
      updateTask(id, (x) => ((x.inbox = []), (x.pending = undefined)));
      await forkAt(agent, rewind.from);
      run.stats = await rawStats(agent);
      await request(agent, { type: "prompt", message: rewind.message });
      return;
    }
    const cut = fresh.shells.filter((s) => !s.endedAt && !s.background).pop()?.command.replace(/\s+/g, " ").slice(0, 160);
    const bg = backgroundShells(fresh.shells);
    if (resume) updateTask(id, (x) => closeOpen(x));
    const handled = new Set(fresh.entries.filter((e) => e.kind === "user").map((e) => (e as { text: string }).text));
    const owed = owedAtStart(fresh, resume);
    const fresh2 = unread(fresh).filter((m) => !(fresh.pending ?? []).some((p) => (p.shown ?? p.text) === m));
    for (const m of fresh2) handled.delete(m);
    const given = { ...fresh, inbox: [...fresh.inbox, ...owed.texts.filter((m) => !fresh.inbox.includes(m))] };
    const message = resume
      ? [
          `(Ondra가 다시 시작됐어요. ${cut ? `그때 돌던 명령 \`${cut}\`은 재시작 때문에 끊겼어요. 시간 제한 때문이 아니니 제한이 있다고 여기지 말고, 필요하면 그 로그부터 보고 다시 돌리세요.` : "돌던 명령이 끊겼으면 그 로그부터 확인하세요."}${bg.length ? ` 백그라운드로 띄운 ${bg.map((c) => `\`${c}\``).join(", ")}는 아직 돌 수도, 꺼졌을 수도 있어요. 기다리기 전에 한 번만 확인하고(URL에 curl -m 5, 저장한 pid에 kill -0) 꺼졌으면 다시 띄우세요.` : ""} 하던 일을 이어서 하세요. 이미 보낸 plan은 다시 보내지 마세요.)`,
          ...[...fresh2, ...owed.texts, ...fresh.inbox.filter((m) => !handled.has(m))].filter((m, i, all) => all.indexOf(m) === i).map((m) => `- ${m}`),
        ].join("\n")
      : fresh.legs.length > 1
        ? handoffPrompt(given)
        : taskPrompt(given);
    updateTask(id, (x) => {
      x.inbox = [];
      x.pending = undefined;
    });
    markTaken(owed.kids);
    await request(agent, { type: "prompt", message });
    if (fresh.webhook) updateTask(id, (x) => { x.webhookAcceptedAt ??= Date.now(); });
  } catch (e) {
    if (runs.get(id) !== run) return;
    fail(id, e instanceof Error ? e.message : String(e));
  }
}

export function backgroundShells(shells: Shell[], max = 3): string[] {
  const out: string[] = [];
  for (const s of [...shells].reverse()) {
    if (!s.background) continue;
    const c = s.command.replace(/\s+/g, " ").trim().slice(0, 120);
    if (c && !out.includes(c)) out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

export function unread(t: Task): string[] {
  let i = t.entries.length - 1;
  while (i >= 0 && t.entries[i].kind !== "text" && t.entries[i].kind !== "tool" && t.entries[i].kind !== "block") i--;
  return t.entries.slice(i + 1).flatMap((e) => (e.kind === "user" ? [e.text] : []));
}

const releaseBrowser = (id: string) => {
  const t = taskById(id);
  if (t?.browser) void browserRelease(id, t.space);
  releaseDevicesSoon();
};
const DEVICE_GRACE_MS = 5 * 60_000;
let deviceSweep: ReturnType<typeof setTimeout> | undefined;
function releaseDevicesSoon(ms = DEVICE_GRACE_MS) {
  clearTimeout(deviceSweep);
  deviceSweep = setTimeout(() => {
    const keep = state.tasks.filter((t) => t.status === "running" || t.status === "queued" || t.status === "waiting").map((t) => t.id);
    void jobDevicesRelease(keep).then((gone) => gone.length && void refreshDevices());
  }, ms);
}

function keepSaid(id: string) {
  const text = (live[id] ?? "").trim();
  setLive(id, "");
  if (text) updateTask(id, (t) => push(t, { kind: "text", text: text.slice(0, 20000) }));
}

function fail(id: string, message: string) {
  clearExtensionUi(id);
  logError("task", `${id} failed: ${message}`);
  setTimeout(() => void sweepWorktrees(), 0);
  runs.delete(id);
  agentKill(agentOf(id));
  markDead(agentOf(id));
  keepSaid(id);
  setState("decisions", (list) => list.filter((d) => d.taskId !== id));
  const job = taskById(id);
  const out = job && isSignedOut(message) ? accountById(job.accountId) : undefined;
  if (out) updateAccount(out.id, (a) => (a.signedOut = Date.now()));
  const said = out
    ? tr("«{name}» 계정 로그인이 만료됐어요 · 설정 › 계정에서 다시 로그인해 주세요", { name: out.label })
    : job && isSignIn(message) && accountFull(job.accountId) ? limitText(job.accountId) : explain(message);
  updateTask(id, (t) => {
    closeOpen(t);
    t.status = "failed";
    t.unread = true;
    t.error = said;
    t.now = "실패";
    t.summary = undefined;
    t.digest = undefined;
    t.unverified = undefined;
    push(t, { kind: "error", text: said });
  });
  releaseBrowser(id);
  const t = taskById(id);
  if (t?.parentId) void deliver(t);
  else if (t) endedHook?.(t);
}

function handlers(id: string, run: Run) {
  const agent = agentOf(id);
  const ui = extensionUi(id, agent, () => runs.get(id) === run);
  const self = {
    event(ev: any) {
      if (runs.get(id) !== run) return;
      run.heardAt = Date.now();
      ui.event(ev);
      if (isUseCall(ev)) return;
      for (const x of hostedToolEvents(ev, (run.hosted ??= new Set()))) self.event(x);
      switch (ev.type) {
        case "agent_start":
          run.streaming = true;
          run.idle = false;
          if (taskById(id)?.idle) updateTask(id, (x) => void (x.idle = undefined));
          run.turnStart ||= Date.now();
          break;
        case "extension_ui_request":
          if (ev.method !== "setStatus" || ev.statusKey !== BG_STATUS) break;
          run.bg = readBg(ev.statusText);
          endBackground(id, run.bg.ended);
          if (run.bg.queued && run.idle) void wakeForBackground(id, run);
          break;
        case "message_start":
          if (ev.message?.role === "user") tookMessage(id, userText(ev.message));
          if (ev.message?.role === "assistant") {
            run.text = "";
            run.cursor = 0;
            run.msgAt = Date.now();
            run.msgActed = false;
            const es = taskById(id)?.entries;
            run.msgAfter = es?.[es.length - 1]?.id;
          }
          break;
        case "message_update": {
          const d = ev.assistantMessageEvent;
          if (d?.type && !String(d.type).startsWith("thinking")) run.msgActed = true;
          if (d?.type !== "text_delta" || !d.delta) break;
          run.text += d.delta;
          setLive(id, prose(run.text));
          const { items, end } = readFences(run.text, "blocks", run.cursor);
          if (items.length) {
            run.cursor = end;
            updateTask(id, (t) => applyBlocks(t, items, run));
          }
          break;
        }
        case "message_end": {
          if (ev.message?.role !== "assistant") break;
          if (run.msgAt) run.genMs = (run.genMs ?? 0) + (Date.now() - run.msgAt);
          run.msgAt = undefined;
          const { items } = readFences(run.text, "blocks", run.cursor);
          const text = prose(run.text);
          batch(() => {
            setLive(id, "");
            updateTask(id, (t) => {
              if (text) {
                const at = run.msgAfter ? t.entries.findIndex((e) => e.id === run.msgAfter) + 1 : -1;
                push(t, { kind: "text", text: text.slice(0, 20000) });
                if (at > 0 && at < t.entries.length - 1) t.entries.splice(at, 0, t.entries.pop()!);
              }
              if (items.length) applyBlocks(t, items, run);
              if (ev.message?.stopReason === "error" && ev.message?.errorMessage) run.error = String(ev.message.errorMessage);
            });
          });
          run.cursor = run.text.length;
          if (run.streaming && !run.asked && !run.langNudged && text && notTheirLanguage(text, taskById(id))) {
            run.langNudged = true;
            void request(agentOf(id), { type: "steer", message: "(Ondra) The lines between your tool calls are read by the user: write them in the language they write in (here Korean: \"이제 사진을 올려요\"), not English." }).catch(() => {});
          }
          const u = ev.message?.usage;
          noteCall(agentOf(id), u);
          const prompt = (u?.input ?? 0) + (u?.cacheRead ?? 0) + (u?.cacheWrite ?? 0);
          const level = run.longNudges ?? 0;
          const job = taskById(id);
          const win = ctx[agentOf(id)]?.window || windowFor(job?.model || (job ? modelFor(job.accountId) : undefined));
          if (prompt && win) setCtx(agentOf(id), { tokens: prompt, window: win, percent: (prompt / win) * 100 });
          const at = handoffAt(win);
          if (run.streaming && level < at.length && prompt > at[level] && !run.done && !run.handoff && !run.asked) {
            run.longNudges = level + 1;
            void request(agentOf(id), { type: "steer", message: handoffSteer(level, prompt, win) }).catch(() => {});
          }
          if (job) void refreshLimits(job.accountId);
          if (run.streaming && !run.limitAsked && !run.done && !run.handoff && !run.asked && job && autoRouted(job) && accountFull(job.accountId) && spareAccount(job.space, job.accountId, pickFor(job))) {
            run.limitAsked = true;
            void request(agentOf(id), { type: "steer", message: LIMIT_STEER }).catch(() => {});
          }
          break;
        }
        case "tool_execution_start": {
          run.refused = undefined;
          if (run.replanCalls !== undefined && ++run.replanCalls >= REPLAN_CALLS) askReplan(id, run);
          const tool = describeTool(ev.toolName, ev.args);
          recallOnTheWay(id, run, stepThings(ev.toolName, ev.args), true);
          updateTask(id, (t) => {
            const { now, ...call } = tool;
            if (call.kind === "read" && call.detail && /\.(png|jpe?g|gif|webp|heic|bmp|tiff?)$/i.test(call.detail)) {
              const p = expand(call.detail);
              call.image = p.startsWith("/") ? p : `${expand(t.cwd).replace(/\/+$/, "")}/${p.replace(/^\.\//, "")}`;
            }
            if (ev.toolName === "bash") {
              call.shellId = ev.toolCallId;
              t.shells.push({ id: ev.toolCallId, command: call.detail ?? call.target, startedAt: Date.now(), tail: "", background: !!ev.args?.run_in_background || keepsRunning(call.detail ?? ""), ...(ev.args?.run_in_background ? { runInBackground: true } : {}) });
              if (t.shells.length > MAX_SHELLS) t.shells.splice(0, t.shells.length - MAX_SHELLS);
            }
            if (call.kind === "browser") t.browser = true;
            if (call.name === "computer")
              call.app = call.act === "open" ? call.target : sessionApp(t);
            t.now = now;
            run.tools.set(ev.toolCallId, push(t, { kind: "tool", tool: call }));
          });
          break;
        }
        case "tool_execution_update": {
          const tail = typeof ev.tail === "string" ? ev.tail : ev.partialResult?.content?.find?.((c: any) => c.type === "text")?.text;
          if (typeof tail !== "string") break;
          updateTask(id, (t) => {
            const sh = t.shells.find((s) => s.id === ev.toolCallId);
            if (!sh) return;
            if (sh.tail !== tail.slice(-TAIL)) (run.changed ??= new Map()).set(ev.toolCallId, Date.now());
            sh.tail = tail.slice(-TAIL);
          });
          break;
        }
        case "tool_execution_end": {
          const entryId = run.tools.get(ev.toolCallId);
          run.tools.delete(ev.toolCallId);
          const out = ev.result?.content?.find?.((c: any) => c.type === "text")?.text;
          const done = taskById(id)?.entries.find((x) => x.id === entryId);
          const failed = !!ev.isError && !(done?.kind === "tool" && done.tool.name === "bash" && answeredNo(done.tool.target ?? "", out));
          const inBackground = !!ev.result?.details?.background && !failed;
          if (done?.kind === "tool" && !inBackground) loopGuard(id, run, done.tool, !failed);
          run.quietTools = (run.quietTools ?? 0) + 1;
          const job = taskById(id);
          const plan = job?.plan ?? [];
          const none = !plan.length && !!job && job.size !== "small";
          if (run.streaming && !job?.parentId && run.quietTools >= PLAN_QUIET && Date.now() - (run.planMovedAt ?? 0) >= PLAN_QUIET_MS && (run.planNudges ?? 0) < PLAN_NUDGES && (none || plan.some((s) => s.state !== "done"))) {
            run.quietTools = 0;
            run.planMovedAt = Date.now();
            run.planNudges = (run.planNudges ?? 0) + 1;
            const book = job && playbookOf(job);
            const message = none
              ? `(Ondra) You haven't sent a plan yet. Send a plan block now ({"type":"plan","steps":[…]}, the steps you already did as {"text":"…","done":true}), then a now block with the step you are on.${book ? ` This is ${book} work: the coding-playbooks ${book} playbook's steps are your steps; one you skip stays with "skip":"why".` : ""}`
              : `(Ondra) Your to-do list hasn't moved for a while. Current list:\n${planText(plan).join("\n")}\nSend a now block with the step you are on (the step you were on before it counts as done; one you never were on needs {"text":"…","done":true} or {"text":"…","skip":"why"} in a plan block), or a new plan if it changed.`;
            void request(agentOf(id), { type: "steer", message }).catch(() => {});
          }
          if (done?.kind === "tool" && done.tool.name === "device") void refreshDevices();
          if (ev.isError && done?.kind === "tool" && done.tool.kind === "browser" && typeof out === "string" && /Failed to read|os error 35|no response came back|daemon.*(not|no) respon/i.test(out)) recheckBrowser(taskById(id)?.space ?? state.space);
          updateTask(id, (t) => {
            const e = t.entries.find((x) => x.id === entryId);
            if (e?.kind === "tool") {
              e.tool.ok = !failed;
              const label = ev.result?.details?.label;
              if (e.tool.name === "computer" && !e.tool.target && typeof label === "string" && label.trim()) e.tool.target = computerLabel(label) ?? "";
              const screen = ev.result?.details?.screen;
              if (e.tool.name === "computer" && !e.tool.target && typeof screen === "string" && screen.trim()) e.tool.target = screen.trim();
              e.tool.endedAt = Date.now();
              const shot = e.tool.detail && !ev.isError ? screenshotIn(e.tool.detail) : undefined;
              if (shot) t.shot = shot;
            }
            const sh = t.shells.find((s) => s.id === ev.toolCallId);
            if (sh && inBackground) sh.runInBackground = true;
            else if (sh) {
              sh.endedAt = Date.now();
              sh.ok = !failed;
              if (typeof out === "string") sh.tail = out.slice(-TAIL);
            }
          });
          break;
        }
        case "compaction_start":
          run.compacting = true;
          updateTask(id, (t) => push(t, { kind: "note", text: "컨텍스트 압축 중" }));
          break;
        case "compaction_end":
          run.compacting = false;
          break;
        case "auto_retry_start":
          if (!run.netTries) updateTask(id, (t) => push(t, { kind: "note", text: `재시도 ${ev.attempt ?? ""}/${ev.maxAttempts ?? ""}` }));
          break;
        case "agent_settled":
          run.streaming = false;
          run.ended = true;
          if (!run.replanFor) {
            run.replanCalls = undefined;
            if (taskById(id)?.planAsk) updateTask(id, (t) => (t.planAsk = undefined));
          }
          if (run.turnStart) {
            const ms = Date.now() - run.turnStart;
            run.turnStart = 0;
            run.turnMs = ms;
            if (ms > 1500) updateTask(id, (t) => push(t, { kind: "turn", ms }));
            void import("../state/artifacts").then((m) => m.loadArtifacts(id));
          }
          void settle(id, run);
          break;
      }
    },
    exit(code: number | null) {
      ui.close();
      markDead(agent);
      const t = taskById(id);
      if (appQuitting()) return;
      if (t && runs.get(id) === run && t.status === "waiting" && state.decisions.some((d) => d.taskId === id && !d.ui)) {
        logWarn("engine", `${id} engine exited (${code ?? "signal"}) while it waited on the user: the answer starts it again`);
        runs.delete(id);
        return;
      }
      if (t && runs.get(id) === run && (t.status === "running" || t.status === "waiting")) {
        const tail = stderrOf(agent).split("\n").filter(Boolean).slice(-2).join(" · ");
        logWarn("engine", `${id} engine exited (${code ?? "signal"}): ${tail}`);
        fail(id, tail || `엔진 종료 (코드 ${code ?? "?"})`);
      }
    },
  };
  return self;
}

export async function reattachJobs() {
  releaseDevicesSoon(60_000);
  for (const t of state.tasks.filter((t) => (t.status === "running" || t.status === "waiting") && !runs.get(t.id))) {
    const id = t.id;
    const agent = agentOf(id);
    if (!isAlive(agent)) continue;
    const run: Run = { text: "", cursor: 0, streaming: false, asked: false, turnStart: 0, stats: zero(), tools: new Map(), modelTries: 0 };
    runs.set(id, run);
    const h = handlers(id, run);
    listen(agent, h);
    const st = await request(agent, { type: "get_state" }, 8000).catch(() => null);
    const cur = await rawStats(agent);
    const since = t.legs[t.legs.length - 1]?.startedAt ?? 0;
    const seen = zero();
    for (const e of t.entries) if (e.kind === "turn" && e.usage && e.at >= since) for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const) seen[k] += e.usage[k];
    run.stats = { input: Math.min(seen.input, cur.input), output: Math.min(seen.output, cur.output), cacheRead: Math.min(seen.cacheRead, cur.cacheRead), cacheWrite: Math.min(seen.cacheWrite, cur.cacheWrite) };
    if (!st) continue;
    if (st.isStreaming || st.isCompacting) {
      run.streaming = true;
      run.turnStart = Date.now();
      continue;
    }
    const now = taskById(id);
    if (!now || now.status !== "running" || runs.get(id) !== run || run.streaming || run.ended || waitsOnKids(now)) continue;
    const msgs: any[] = (await request(agent, { type: "get_messages" }, 15000).catch(() => null))?.messages ?? [];
    if (runs.get(id) !== run || run.streaming || run.ended) continue;
    if (msgs[msgs.length - 1]?.customType === BG_STATUS) {
      await wakeForBackground(id, run);
      continue;
    }
    const open = (taskById(id)?.shells ?? []).filter((s) => s.runInBackground && !s.endedAt);
    if (open.length) {
      run.bg = { running: open.length, queued: 0, cmds: open.map((s) => s.command), ended: {} };
      if (awaitedBackground(run.bg)) {
        run.idle = true;
        continue;
      }
    }
    const last = [...msgs].reverse().find((m) => m?.role === "assistant");
    const at = Number(last?.timestamp ?? 0);
    const text = Array.isArray(last?.content) ? last.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("") : "";
    const entries = taskById(id)?.entries ?? [];
    const heard = !last || (at ? entries.some((e) => (e.at ?? 0) >= at) : entries.some((e) => e.kind === "text" && e.text === prose(text).slice(0, 20000)));
    if (!heard && text) {
      h.event({ type: "message_start", message: { role: "assistant" } });
      h.event({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
      h.event({ type: "message_end", message: last });
    }
    h.event({ type: "agent_settled" });
  }
}

async function carryOnWhenOnline(id: string, run: Run, agent: string, err: string) {
  run.netTries = (run.netTries ?? 0) + 1;
  updateTask(id, (x) => {
    x.now = "연결 기다리는 중";
    if (run.netTries === 1) push(x, { kind: "note", text: "연결이 끊겼어요 · 다시 연결되면 이어서 해요" });
  });
  await waitOnline(run.netTries);
  if (runs.get(id) !== run || taskById(id)?.status !== "running") return;
  run.turnStart = Date.now();
  await request(agent, { type: "prompt", message: "(Ondra) The connection dropped in the middle of your turn and is back now. Carry on from where you stopped; redo the last step only if it didn't finish." }).catch((e) =>
    fail(id, `${err} · ${e instanceof Error ? e.message : String(e)}`),
  );
}

async function settle(id: string, run: Run) {
  const agent = agentOf(id);
  const t = taskById(id);
  if (!t || runs.get(id) !== run) return;
  const before = run.stats;
  run.stats = await collectStats(agent, t.accountId, run.stats);
  await refreshLimits(t.accountId, true);
  const used = turnUsage(before, run.stats, t.accountId, run.genMs, run.turnMs);
  run.genMs = 0;
  run.turnMs = undefined;
  if (used)
    updateTask(id, (x) => {
      const last = [...x.entries].reverse().find((e) => e.kind === "turn" || e.kind === "user");
      if (last?.kind === "turn" && !last.usage) last.usage = used;
      else push(x, { kind: "turn", ms: 0, usage: used });
    });

  if (run.thinkCut && run.error && /abort/i.test(run.error)) run.error = undefined;
  const tm = t.model || modelFor(t.accountId);
  const row = connModel(t.accountId, tm);
  if (run.error && row?.tools && toolsRefused(run.error) && run.modelTries < 4) {
    run.modelTries++;
    updateAccount(t.accountId, (a) => {
      const m = a.connection?.models.find((x) => x.id === row.id);
      if (m) m.tools = false;
    });
    updateTask(id, (x) => {
      x.entries = x.entries.filter((e) => e.kind !== "turn");
      push(x, { kind: "note", text: "이 모델은 도구를 못 써요 · 대화만 하도록 다시 시작해요" });
      x.legs = x.legs.slice(0, -1);
    });
    agentKill(agent);
    markDead(agent);
    void startTask(id, false);
    return;
  }
  const mode = runMode(t.accountId, tm, t.thinking || effortFor(t.accountId, tm));
  const calmer = run.error && !run.done && !run.handoff && !run.asked ? easier(mode, run.error) : undefined;
  if (run.error && calmer) {
    const why = run.error;
    logWarn("task", `${id} ${mode} refused (${why.slice(0, 120)}): going on with ${calmer}`);
    run.error = undefined;
    updateTask(id, (x) => {
      x.thinking = calmer;
      push(x, { kind: "note", text: persists(mode) && !persists(calmer) ? "이 계정에서 「끝까지」를 쓸 수 없어서 매우 높음으로 이어가요" : "빠른 속도를 쓸 수 없어서 보통 속도로 이어가요" });
    });
    try {
      await sendMode(id, tm);
      run.turnStart = Date.now();
      await request(agent, { type: "prompt", message: "(Ondra) That request was refused because of its speed or reasoning mode, which is off now. Carry on from where you stopped; redo the last step only if it didn't finish." });
    } catch (e) {
      fail(id, `${why} · ${e instanceof Error ? e.message : String(e)}`);
    }
    return;
  }
  if (run.error && isModelError(run.error) && run.modelTries < 4) {
    run.modelTries++;
    const failed = failedModelIn(run.error) ?? t.model ?? modelFor(t.accountId);
    if (t.model) updateTask(id, (x) => (x.model = undefined));
    const next = await nextModel(t.accountId, failed);
    if (next) {
      updateTask(id, (x) => {
        x.entries = x.entries.filter((e) => e.kind !== "turn");
        push(x, { kind: "note", text: `모델 변경 → ${next}` });
        x.legs = x.legs.slice(0, -1);
      });
      agentKill(agent);
      markDead(agent);
      void startTask(id, false);
      return;
    }
  }
  if (run.error && hitLimit(run.error, t.accountId)) {
    markLimited(t.accountId);
    const next = !run.done && !run.handoff && !run.asked && autoRouted(t) ? spareAccount(t.space, t.accountId, pickFor(t)) : undefined;
    if (next) {
      logWarn("task", `${id} ${t.accountId} hit its limit (${run.error.slice(0, 120)}): a fresh session on ${next}`);
      run.error = undefined;
      await newSession(id, run, cardFromThread(taskById(id)!), next);
      return;
    }
  }
  if (run.error && isSignedOut(run.error)) {
    updateAccount(t.accountId, (a) => (a.signedOut = Date.now()));
    const next = !run.done && !run.handoff && !run.asked && autoRouted(t) ? spareAccount(t.space, t.accountId, pickFor(t)) : undefined;
    if (next) {
      logWarn("task", `${id} ${t.accountId} is signed out (${run.error.slice(0, 120)}): a fresh session on ${next}`);
      const name = accountById(t.accountId)?.label ?? "";
      run.error = undefined;
      updateTask(id, (x) => push(x, { kind: "note", text: tr("«{name}» 계정 로그인이 만료돼서 다른 계정으로 이어가요", { name }) }));
      await newSession(id, run, cardFromThread(taskById(id)!), next);
      return;
    }
  }
  if (run.error && isNetError(run.error) && !run.done && !run.handoff && !run.asked && (run.netTries ?? 0) < 40) {
    const err = run.error;
    run.error = undefined;
    void carryOnWhenOnline(id, run, agent, err);
    return;
  }
  if (run.error && isRefusedRequest(run.error) && !run.freshAfterRefusal && !run.done && !run.handoff && !run.asked) {
    run.freshAfterRefusal = true;
    logWarn("task", `${id} request refused (${run.error.slice(0, 120)}): going on in a fresh session`);
    run.error = undefined;
    updateTask(id, (x) => push(x, { kind: "note", text: "요청이 거부돼서 새 세션으로 이어가요" }));
    void newSession(id, run, cardFromThread(taskById(id)!));
    return;
  }
  if (run.error && !run.done && !run.handoff && !run.asked && !run.pendingHandoff) {
    fail(id, run.error);
    return;
  }
  run.error = undefined;
  run.netTries = 0;
  if (await untaken(id, run, agent)) return;

  if (run.asked) {
    run.asked = false;
    updateTask(id, (x) => {
      x.status = "waiting";
      x.unread = true;
    });
    drainQueue(id);
    return;
  }
  if (run.done !== undefined) {
    const asked = run.askedGate || t.parentId ? [] : openAsked(t.plan);
    if (asked.length) {
      run.askedGate = true;
      const summary = run.done;
      run.done = undefined;
      updateTask(id, (x) => {
        x.saidDone = undefined;
        x.now = "요청받은 일을 마저 하는 중";
        push(x, { kind: "note", text: asked.length > 1 ? `남은 요청 · ${asked[0]} 외 ${asked.length - 1}개` : `남은 요청 · ${asked[0]}` });
      });
      try {
        run.turnStart = Date.now();
        await request(agent, {
          type: "prompt",
          message: `(Ondra) You said done, but steps the user asked for while you worked are still open in your plan:\n${asked.map((a) => `- ${a}`).join("\n")}\nDo them now. If one is already done, send it in a plan block as {"text":"…","done":true}; if one turned out not to be needed or can't be done, send it as {"text":"…","skip":"why"} and say why in a sentence. Then send done again.`,
        });
      } catch {
        finish(id, summary, run);
      }
      return;
    }
    const checked = await markEvidence(t, run);
    const missing = (run.gates ?? 0) >= 2 || t.parentId || t.handedOn ? null : await proofMissing(t, run, checked, (run.gates ?? 0) >= 1);
    if (missing) {
      run.gates = (run.gates ?? 0) + 1;
      const summary = run.done;
      run.firstDone ??= summary;
      run.done = undefined;
      const open = run.uncheckedAt === undefined ? stillUnchecked(id, run, t) : [];
      if (open.length) run.uncheckedAt = Date.now();
      updateTask(id, (x) => {
        x.saidDone = undefined;
        x.now = "증거를 채우는 중";
        if (open.length) x.uncheckedAsked = { at: run.uncheckedAt!, items: open };
        push(x, { kind: "note", text: `확인 필요 · ${missing.label}` });
      });
      try {
        run.turnStart = Date.now();
        await request(agent, { type: "prompt", message: open.length ? `${missing.ask}\n\n${uncheckedAsk(open)}` : missing.ask });
      } catch {
        finish(id, run.firstDone ?? summary, run);
      }
      return;
    }
    if (await uncheckedHeld(id, t, run, agent)) return;
    finish(id, run.firstDone ?? run.done, run);
    return;
  }
  if (run.handoff) {
    const card = run.handoff;
    run.handoff = undefined;
    if (activeKids(id).length) {
      run.pendingHandoff = card;
      updateTask(id, (x) => {
        x.status = "running";
        x.now = `서브에이전트 ${activeKids(id).length}개 기다리는 중`;
      });
      return;
    }
    if (onlyWaits(card)) {
      updateTask(id, (x) => {
        x.status = "waiting";
        x.unread = true;
        x.now = card.next.slice(0, 80);
      });
      return;
    }
    await newSession(id, run, card);
    return;
  }
  if (run.pendingHandoff && (!activeKids(id).length || run.handoffNow)) {
    const card = run.pendingHandoff;
    run.pendingHandoff = undefined;
    run.handoffNow = false;
    await newSession(id, run, card);
    return;
  }
  if (activeKids(id).length) {
    updateTask(id, (x) => {
      x.status = "running";
      x.now = `서브에이전트 ${activeKids(id).length}개 기다리는 중`;
    });
    return;
  }
  if (run.thinkCut) {
    run.thinkCut = false;
    try {
      run.turnStart = Date.now();
      await request(agent, { type: "prompt", message: run.cutNote ?? THINK_CUT });
      return;
    } catch {
    }
  }
  if (run.refused) {
    const message = run.refused;
    run.refused = undefined;
    try {
      run.turnStart = Date.now();
      await request(agent, { type: "prompt", message });
      return;
    } catch {
    }
  }
  const said = lastWords(t);
  const waitFor = awaitedBackground(run.bg);
  const userTurn = !!said && (waitFor ? asksUser(said) : waitsOnUser(said));
  if (runs.get(id) !== run) return;
  if (!userTurn && run.bg?.queued) {
    await wakeForBackground(id, run);
    return;
  }
  if (!userTurn && waitFor) {
    run.idle = true;
    updateTask(id, (x) => {
      x.status = "running";
      x.idle = true;
      x.now = `백그라운드 명령 ${waitFor}개 기다리는 중`;
    });
    return;
  }
  if (userTurn) {
    if (drainQueue(id)) return;
    updateTask(id, (x) => {
      x.status = "waiting";
      x.unread = true;
      x.now = lastReport(x) ?? "답을 기다리는 중";
    });
    return;
  }
  if (drainQueue(id)) return;
  if (!run.askedDone) {
    run.askedDone = true;
    try {
      run.turnStart = Date.now();
      await request(agent, {
        type: "prompt",
        message: "(Ondra) Your turn ended without a done block. If the work is finished, send the done block now with the final answer (don't repeat the work). If it isn't, carry on with the next step; if you need the user, send an ask block.",
      });
      return;
    } catch {
    }
  }
  const d: Decision = {
    id: uid("d"),
    taskId: id,
    at: Date.now(),
    kind: "stalled",
    question: "끝났다는 말 없이 멈췄어요",
    options: [
      { id: "finish", label: "완료로 표시", primary: true },
      { id: "continue", label: "계속 진행" },
    ],
    context: [],
  };
  if (drainQueue(id)) return;
  setState("decisions", (list) => [...list.filter((x) => x.taskId !== id), d]);
  updateTask(id, (x) => {
    x.status = "waiting";
    x.unread = true;
  });
}

const BG_STATUS = "background";
type Bg = { running: number; queued: number; cmds: string[]; ended: Record<string, { code: number | null; tail: string }> };
export function readBg(text: unknown): Bg {
  try {
    const v = typeof text === "string" ? JSON.parse(text) : {};
    return {
      running: Number(v?.running) || 0,
      queued: Number(v?.queued) || 0,
      cmds: Array.isArray(v?.cmds) ? v.cmds.map(String) : [],
      ended: v?.ended && typeof v.ended === "object" ? v.ended : {},
    };
  } catch {
    return { running: 0, queued: 0, cmds: [], ended: {} };
  }
}

export function awaitedBackground(bg: Bg | undefined): number {
  if (!bg?.running) return 0;
  const watches = Math.max(0, bg.running - bg.cmds.length);
  return watches + bg.cmds.filter((c) => !keepsRunning(c)).length;
}

function endBackground(id: string, ended: Bg["ended"]) {
  const open = (t: Task) => t.shells.filter((s) => s.runInBackground && !s.endedAt && ended[s.id]);
  const t = taskById(id);
  if (!t || !open(t).length) return;
  updateTask(id, (x) => {
    for (const sh of open(x)) {
      const { code, tail } = ended[sh.id];
      sh.endedAt = Date.now();
      sh.tail = String(tail ?? "").slice(-TAIL);
      if (code === null) sh.stopped = true;
      else sh.ok = code === 0;
      const e = x.entries.find((e) => e.kind === "tool" && e.tool.shellId === sh.id);
      if (e?.kind === "tool" && code !== null) e.tool.ok = code === 0;
    }
  });
}

async function wakeForBackground(id: string, run: Run) {
  run.idle = false;
  updateTask(id, (x) => {
    x.status = "running";
    x.idle = undefined;
    x.now = "백그라운드 결과로 이어가는 중";
  });
  try {
    run.turnStart = Date.now();
    await request(agentOf(id), { type: "prompt", message: BG_WAKE });
  } catch {
  }
}
const BG_WAKE = "(Ondra) Your background command or monitor has news (the message above). Carry on from it.";

export function onlyWaits(card: Handoff): boolean {
  const next = (card.next ?? "").trim();
  return (
    !!next &&
    next.length <= 160 &&
    /(wait|기다|(답|응답|결과|리뷰)[이가을를]? (오면|받으면))/i.test(next) &&
    !/(고치|고쳐|만들|돌리|돌려|올리|올려|배포|수정|추가|작성|머지|푸시|\b(fix|build|run|push|deploy|write|implement|merge)\b)/i.test(next)
  );
}

export const isRefusedRequest = (e: string) => /\bBad Request\b|"status":\s*400\b|\b400\b.*invalid_request|invalid_request_error/i.test(e) && !/context|too long|maximum|rate|quota|limit/i.test(e);

export function cardFromThread(t: Task): Handoff {
  let at = -1;
  for (let i = t.entries.length - 1; i >= 0; i--) if (t.entries[i].kind === "handoff") { at = i; break; }
  if (at >= 0) {
    const last = (t.entries[at] as Extract<Task["entries"][number], { kind: "handoff" }>).handoff;
    const since = t.entries.slice(at + 1).flatMap((e) => (e.kind === "text" && e.text.trim() ? [e.text.trim().replace(/```blocks[\s\S]*?```/g, "").trim().slice(0, 600)] : [])).filter(Boolean).slice(-4);
    return mergeCards(last, { did: since, next: `${last.next ?? "Pick up where the last session stopped"} (the session after this card was cut off by a provider error: check where it stood first)`, evidence: [] });
  }
  const said = t.entries.flatMap((e) => (e.kind === "text" && e.text.trim() ? [e.text.trim().replace(/```blocks[\s\S]*?```/g, "").trim().slice(0, 600)] : [])).filter(Boolean).slice(-4);
  const done = t.plan.filter((p) => p.state === "done").map((p) => p.text);
  const open = t.plan.find((p) => p.state === "now" || p.state === "todo")?.text;
  return {
    did: [...done.map((d) => `(plan) ${d}`), ...said],
    next: open ? `${open} (the last session was cut off by a provider error: check where it stood first)` : "Pick up where the last session stopped (it was cut off by a provider error): check the state first.",
    evidence: [],
  };
}

async function newSession(id: string, run: Run, card: Handoff, to?: string) {
  clearExtensionUi(id);
  const agent = agentOf(id);
  run.bg = undefined;
  run.idle = false;
  run.longNudges = 0;
  run.limitAsked = false;
  updateTask(id, (x) => {
    const leg = x.legs[x.legs.length - 1];
    if (leg) {
      leg.endedAt = Date.now();
      leg.handoff = card;
    }
    x.legs.push({ startedAt: Date.now() });
    for (const sh of x.shells) if (sh.runInBackground && !sh.endedAt) Object.assign(sh, { endedAt: Date.now(), stopped: true });
    x.status = "running";
    x.now = "새 세션으로 이어가는 중";
    push(x, { kind: "handoff", leg: x.legs.length, handoff: card });
  });
  const next = to ?? movesAt(taskById(id)!);
  if (next) {
    runs.delete(id);
    await stopEngine(agent);
    if (taskById(id)?.status !== "running") return;
    updateTask(id, (x) => {
      if (!sameService(x.accountId, next)) x.model = undefined;
      x.accountId = next;
      push(x, { kind: "note", text: "사용 한도가 차서 다른 계정의 새 세션에서 이어가요" });
    });
    void startTask(id, false);
    return;
  }
  try {
    run.turnStart = Date.now();
    await request(agent, { type: "new_session" });
    if (ctx[agent]) setCtx(agent, { tokens: 0, window: ctx[agent]!.window, percent: 0 });
    if (reuse[agent]) setReuse(agent, "last", 0);
    const t = taskById(id)!;
    const owed = owedAtStart(t, false);
    await request(agent, { type: "prompt", message: handoffPrompt({ ...t, inbox: [...t.inbox, ...owed.texts.filter((m) => !t.inbox.includes(m))] }) });
    updateTask(id, (x) => {
      x.inbox = [];
      x.pending = undefined;
    });
    markTaken(owed.kids);
  } catch (e) {
    fail(id, e instanceof Error ? e.message : String(e));
  }
}

let endedHook: ((t: Task) => void) | undefined;
export const onJobEnded = (f: (t: Task) => void) => (endedHook = f);

export function shipped(t: Task): boolean {
  return t.entries.some(
    (e) =>
      e.kind === "tool" &&
      /\bgit push\b|\bgh pr merge\b|\bgh release create\b|\beas submit\b|\bfastlane\b|\basc\b[^\n]*\b(submit|review)|검토를 위해 변경사항 전송|심사.{0,6}제출/.test(`${e.tool.target} ${e.tool.detail ?? ""}`),
  );
}

function editedCode(t: Task): boolean {
  return t.entries.some((e) => e.kind === "tool" && (e.tool.kind === "edit" || e.tool.kind === "write") && e.tool.ok !== false && isCodeFile((e.tool.detail ?? "").split("\n")[0], t) && !/\.html?$/i.test(e.tool.detail ?? ""));
}

function reviewedBefore(t: Task): Task | undefined {
  let prev = t.follows ? taskById(t.follows) : undefined;
  for (let i = 0; prev && i < 3; i++) {
    const r = state.tasks.find((x) => x.parentId === prev!.id && x.review && x.status === "done");
    if (r) return r;
    if (editedCode(prev)) return undefined;
    prev = prev.follows ? taskById(prev.follows) : undefined;
  }
  return undefined;
}

function lastText(t: Task): string {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "text") return e.text.replace(/```blocks[\s\S]*?```/g, "");
    if (e.kind === "user") return "";
  }
  return "";
}

export const blocking = (e: Evidence) => e.check === "no-run" || e.check === "failed" || e.check === "missing" || (e.kind === "shot" && e.check === "stale");

async function markEvidence(t: Task, run: Run): Promise<Evidence[]> {
  const checked = await checkEvidence(t, run.evidence ?? []);
  updateTask(t.id, (x) => {
    for (let i = x.entries.length - 1; i >= 0; i--) {
      const e = x.entries[i];
      if (e.kind === "block" && e.block.type === "evidence") {
        e.block.items = e.block.items.map((it) => checked.find((c) => c.kind === it.kind && c.ref === it.ref) ?? it);
        break;
      }
    }
  });
  return checked;
}

function settledBy(t: Task, run: Run, step: string): boolean {
  const steps = t.plan.filter((s) => !s.user);
  if (steps.length > 1 && steps[steps.length - 1].text === step && unexplained(t.plan).length === 1) return true;
  return userSaidSince(t, run.planMovedAt ?? Number.MAX_SAFE_INTEGER);
}

function owedReasons(t: Task, run: Run, said: string): { needs: string[]; lines: string[] } {
  if (t.size === "small") return { needs: [], lines: [] };
  const needs: string[] = [];
  const lines: string[] = [];
  const book = playbookOf(t);
  if (book && !t.plan.length) {
    needs.push("계획");
    lines.push(`- 이 일은 ${book} 플레이북대로 하기로 했는데 계획을 한 번도 보내지 않았어요(plan 블록). 그 플레이북의 단계를 plan 블록으로 보내 줘: 한 단계는 {"text":"…","done":true}, 안 하기로 한 단계는 {"text":"…","skip":"이유"}. 빠뜨린 단계가 있으면 지금 하고 보내 줘.`);
  }
  const open = unexplained(t.plan).filter((s) => !settledBy(t, run, s));
  if (open.length) {
    needs.push("건너뛴 단계");
    lines.push(`- 계획에서 이유 없이 지나치거나 남긴 단계가 있어요: ${open.map((s) => `«${s}»`).join(", ")}. 한 단계면 지금 하고, 이미 했으면 plan 블록에서 {"text":"…","done":true}로, 안 하기로 했으면 {"text":"…","skip":"이유"}로 다시 보내 줘. 말없이 지우지 마.`);
  }
  if (run.bare?.length) {
    needs.push("확인 못 한 이유");
    lines.push(`- unverified에 이유가 없거나 이유가 아닌 항목이 있어요: ${run.bare.map((s) => `«${s}»`).join(", ")}. 여기서 도구로 할 수 있는 일(테스트·실행·스크린샷·첨부·PR에 올리기)이면 지금 하고 evidence에 넣어 줘. 정말 못 하면 {"what":"…","why":"막힌 이유"}로 적어 줘: 사용자의 손이 필요함(기기·계정·로그인), 여기 도구가 닿지 않음, 허락 없이 밖으로 나가는 일, 사용자가 빼라고 함, 변경과 무관한 이유로 두 번 실패함.`);
  }
  const cause = causeFooting(said);
  if (cause === "bare") {
    needs.push("원인 근거");
    lines.push("- **원인**에 근거 라벨이 없어요. 실행해서 직접 본 거면 (확인함), 코드를 읽고 판단했으면 (추론), 둘 다 아니면 (추측)을 붙여 줘. (추측)이면 지금 확인할 수 있는지 먼저 봐 줘.");
  }
  const checkedClaim = unbackedChecked(t, said);
  if (checkedClaim) {
    needs.push("확인 안 한 라벨");
    lines.push(`- "${checkedClaim}"에 (확인함)을 붙였는데 이 세션에서 돌리거나 본 기록이 없어요. 지금 돌려서 확인하거나 라벨을 (추론)·(추측)으로 고쳐 줘.`);
  }
  return { needs, lines };
}

function reproOwed(t: Task, checked: Evidence[], unverified: string[]): string | null {
  if (t.size === "small" || !isBugFix(t)) return null;
  const repro = checked.find((e) => e.kind === "repro");
  if (!repro) {
    if (unverified.some((u) => /재현|repro/i.test(u))) return null;
    return '- 버그 작업인데 재현 기록이 없어요. 고치기 전에 돌린 재현(명령이나 화면 조작)을 고친 뒤 같은 방법으로 다시 돌리고, evidence에 {"kind":"repro","ref":"그 명령"}으로 넣어 줘. 재현이 안 됐으면 unverified에 {"what":"재현","why":"무엇을 해 봤고 왜 안 됐는지"}로 적어 줘.';
  }
  const gap = reproGap(t, repro.ref);
  if (gap === "before") return `- 재현 «${repro.ref}»을 코드를 바꾸기 전에 돌린 기록이 없어요. 고친 결과만으로는 원래 실패가 고쳐졌는지 알 수 없어요: 수정 전 상태에서 재현을 보여 주거나(되돌려 돌리기, 실패하는 테스트 먼저), 못 하면 unverified에 이유와 함께 적어 줘.`;
  if (gap === "after") return `- 재현 «${repro.ref}»을 마지막 수정 뒤에 다시 돌려 통과한 기록이 없어요. 지금 같은 방법으로 돌려 줘.`;
  return null;
}

async function keptCode(t: Task, codeFiles: Set<string>): Promise<boolean> {
  const w = t.worktree?.state === "open" ? t.worktree : undefined;
  if (!w?.base) return true;
  const c = await gitChanges(w.path, w.base).catch(() => null);
  if (!c?.isRepo) return true;
  const mine = [...codeFiles].map((p) => expand(p));
  return c.files.some((f) => mine.some((p) => p === f.path || p.endsWith(`/${f.path}`)));
}

async function leftoversOwed(t: Task, codeFiles: Set<string>): Promise<string[]> {
  if (t.size === "small" || !codeFiles.size) return [];
  const w = t.worktree?.state === "open" ? t.worktree : undefined;
  const c = await gitChanges(w?.path ?? expand(t.cwd), w?.base).catch(() => null);
  if (!c?.patch) return [];
  const mine = [...codeFiles].map((p) => expand(p));
  return leftovers(c.patch, (f) => mine.some((p) => p === f || p.endsWith(`/${f}`)));
}

const SOFT = new Set(["확인 안 한 말", "재현", "계획", "건너뛴 단계", "확인 못 한 이유", "원인 근거", "확인 안 한 라벨", "언어", "로컬 검사"]);
const SOFT_NOTE: Record<string, string> = {
  "확인 안 한 말": "답에서 확인했다고 한 말 중 이 세션 기록으로 뒷받침되지 않는 게 있어요",
  재현: "고치기 전·후 재현 기록이 없어요",
  계획: "플레이북 계획을 보내지 않았어요",
  "건너뛴 단계": "계획에서 이유 없이 남은 단계가 있어요",
  "확인 못 한 이유": "확인 못 한 항목 중 이유가 없는 게 있어요",
  언어: "답의 일부가 영어로 쓰였어요",
  "로컬 검사": "이 프로젝트의 로컬 검사를 돌리지 않았거나 실패한 채로 끝냈어요",
  "원인 근거": "원인에 근거 라벨이 없어요",
  "확인 안 한 라벨": "(확인함)을 붙였지만 돌린 기록이 없는 말이 있어요",
};

async function proofMissing(t: Task, run: Run, checked: Evidence[], again = false): Promise<{ label: string; ask: string } | null> {
  const r = await proofMissingAll(t, run, checked);
  if (!r || !again) return r;
  const hard = r.needs.filter((n) => !SOFT.has(n));
  const soft = r.needs.filter((n) => SOFT.has(n) && SOFT_NOTE[n]);
  if (soft.length) run.noted = [...new Set([...(run.noted ?? []), ...soft.map((n) => SOFT_NOTE[n])])];
  return hard.length ? { label: hard.join(" · "), ask: r.ask } : null;
}

async function proofMissingAll(t: Task, run: Run, checked: Evidence[]): Promise<{ label: string; ask: string; needs: string[] } | null> {
  if (promisesLater(run.done ?? ""))
    return {
      needs: ["남은 작업 있음"],
      label: "남은 작업 있음",
      ask: "끝냈다고 했는데 요약이 앞으로 할 일이에요. 그 일을 지금 끝내고 done으로 끝내 줘. 지금 할 수 없으면 무엇이 막혔는지 사용자에게 묻거나, 못 한 걸 unverified에 적고 요약은 실제로 한 것만 적어 줘.",
    };
  const said = [run.done ?? "", lastText(t)].join("\n");
  const owed = owedReasons(t, run, said);
  if (notTheirLanguage(run.done ?? "", t) || notTheirLanguage(lastText(t), t)) {
    owed.needs.push("언어");
    owed.lines.push("- 답이 영어예요. 사용자는 한국어로 써요: 같은 내용을 한국어로 다시 써서 done으로 보내 줘.");
  }
  const wrote = t.entries.filter((e) => e.kind === "tool" && (e.tool.kind === "edit" || e.tool.kind === "write") && e.tool.ok !== false && !e.tool.note);
  if (!t.parentId) {
    const files = wrote.map((e) => (e.kind === "tool" ? (e.tool.detail ?? "").split("\n")[0].trim() : "")).filter((p) => p && isCodeFile(p, t));
    const covering = checksCovering(t, checksFor(projectById(t.project, t.space)?.folder ?? t.cwd), files);
    const lines = checksOwed(covering);
    if (lines.length) (owed.needs.push("로컬 검사"), owed.lines.push(...lines));
    const guard = guardOwed(t);
    if (guard.length) (owed.needs.push("막음 확인"), owed.lines.push(...guard));
  }
  if (!wrote.length) return owed.needs.length ? { needs: owed.needs, label: owed.needs.join(" · "), ask: ["끝내기 전에 빠진 게 있어요.", ...owed.lines, "안 해 본 걸 했다고 하지 말고, 고친 뒤 다시 done으로 끝내 줘."].join("\n") } : null;
  const code = (p: string) => isCodeFile(p, t) && !/\.html?$/i.test(p);
  const changed = wrote.some((e) => e.kind === "tool" && code((e.tool.detail ?? "").split("\n")[0]));
  const codeFiles = new Set(wrote.map((e) => (e.kind === "tool" ? (e.tool.detail ?? "").split("\n")[0].trim() : "")).filter((p) => p && code(p)));
  const risky = riskyChange(codeFiles);
  const out = shipped(t);
  const needsReview = changed && risky && !out;
  if (changed && risky && out && !state.tasks.some((x) => x.parentId === t.id && x.review && x.status === "done"))
    run.unverified = [...(run.unverified ?? []), "리뷰 없이 내보냈어요"];
  const kids = state.tasks.filter((x) => x.parentId === t.id);
  const reviewed = !needsReview || reviewSettled(kids);
  const reviewing = !reviewed && kids.some((x) => x.review && reviewGoing(x));
  const unresolved = changed && reviewed && !out && reviewUnresolved(t, kids);
  run.evidence = checked;
  const bad = checked.filter((e) => e.why && blocking(e));
  const soft = checked.filter((e) => e.why && !blocking(e));
  const proven = checked.some((e) => !e.why) || soft.length > 0 || (run.unverified ?? []).length > 0;
  const claim = unbackedClaim(t, said, checked, run.unverified ?? []);
  if (changed && causeFooting(said) === "guess" && !(run.unverified ?? []).some((u) => u.startsWith("원인을 확인하지 못했어요")))
    run.unverified = [...(run.unverified ?? []), "원인을 확인하지 못했어요 — 보고에서 원인이 (추측)이에요"];
  const repro = changed && !out && (await keptCode(t, codeFiles)) ? reproOwed(t, checked, run.unverified ?? []) : null;
  const left = changed ? await leftoversOwed(t, codeFiles) : [];
  const needs = [changed && !reviewed && "리뷰", unresolved && "리뷰 지적", !proven && "증거", bad.length && "증거 안 맞음", claim && "확인 안 한 말", repro && "재현", left.length && "남은 디버그·임시 코드", ...owed.needs].filter(Boolean) as string[];
  if (!needs.length) return null;
  const lines = [
    "끝내기 전에 빠진 게 있어요.",
    changed && !reviewed
      ? reviewing
        ? "- 교차 검토가 아직 끝나지 않았어요. 다른 리뷰를 띄우지 말고 턴을 끝내 기다렸다가, 결과가 오면 고치고 끝내 줘."
        : "- 코드를 바꿨는데 리뷰를 안 받았어요. 교차 검토({\"type\":\"subagent\",\"review\":true,…})를 한 번 띄우고 결과를 받아 고쳐 줘."
      : "",
    unresolved ? "- 리뷰에서 P1·P2가 나왔는데 그 뒤로 고친 게 없어요. 고치고, 고친 걸 다시 확인해 줘." : "",
    !proven ? "- done에 evidence가 없어요. 실제로 돌린 테스트·빌드·실행·스크린샷을 evidence에 넣고, 확인 못 한 건 unverified에 적어 줘." : "",
    claim
      ? claim.why.startsWith("unverified")
        ? `- 답에는 "${claim.claim}"라고 했는데 ${claim.why}. 둘 중 맞는 쪽으로 고쳐 줘: 둘 다 맞으면 unverified에 무엇을 확인 못 했는지 정확히 적어.`
        : `- 답에 "${claim.claim}"라고 했는데 ${claim.why}. 지금 실제로 화면에서 확인하고 스크린샷을 evidence에 넣거나, 답에서 그 말을 빼고 unverified에 적어 줘.`
      : "",
    ...bad.map((e) => `- evidence «${e.ref}»: ${e.why}. ${e.check === "missing" ? "파일을 실제로 만들거나 경로를 고쳐 줘." : e.kind === "shot" ? "지금 화면을 다시 찍어 그 사진을 넣어 줘." : "지금 실제로 돌리고 그 결과를 적어 줘."}`),
    repro ?? "",
    left.length ? `- 바꾼 코드에 남기면 안 되는 줄이 있어요: ${left.join(", ")}. 지우거나 제대로 고쳐 줘(임시라는 주석 대신 지금 고치거나, 못 하면 보고에 한 줄).` : "",
    ...owed.lines,
    "안 해 본 걸 했다고 하지 말고, 못 한 건 unverified에 적은 뒤 다시 done으로 끝내 줘.",
  ];
  return { needs, label: `${needs.join(" · ")}`, ask: lines.filter(Boolean).join("\n") };
}

const uncheckedOf = (run: Run) => (run.unverified ?? []).filter(Boolean);

export const uncheckedAsk = (open: string[]) =>
  [
    "(Ondra) Don't finish yet: you left these unchecked:",
    ...open.map((u) => `- ${u}`),
    "For each one you can still check here with your tools, check it now and put it in evidence.",
    "The rest is your call, from what it is and what the user and memory say: when it matters and the user can give what's needed to check it (a device, an account, their hand…), ask them with an ask block and wait; when it doesn't, or they already said, send done again with it in unverified.",
  ].join("\n");

async function uncheckedHeld(id: string, t: Task, run: Run, agent: string): Promise<boolean> {
  const open = stillUnchecked(id, run, t);
  if (!open.length) return false;
  if (run.uncheckedAt !== undefined) return false;
  const summary = run.done;
  run.firstDone ??= summary;
  run.done = undefined;
  {
    run.uncheckedAt = Date.now();
    updateTask(id, (x) => {
      x.saidDone = undefined;
      x.uncheckedAsked = { at: run.uncheckedAt!, items: open };
      x.now = "확인 못 한 걸 다시 보는 중";
      push(x, { kind: "note", text: `확인 못 한 게 있어 한 번 더 봐요 · ${open.length}개` });
    });
    try {
      run.turnStart = Date.now();
      await request(agent, { type: "prompt", message: uncheckedAsk(open) });
      return true;
    } catch {
    }
  }
  run.done = summary;
  return false;
}

const userSaidSince = (t: Pick<Task, "entries">, at: number) => t.entries.some((e) => e.kind === "user" && (!e.by || e.by === "main") && e.at >= at);

function stillUnchecked(id: string, run: Run, t?: Task): string[] {
  let now = taskById(id) ?? t;
  if (!now || now.self || now.parentId || now.handedOn) return [];
  const asked = now.uncheckedAsked;
  if (asked && userSaidSince(now, asked.at)) {
    leftAsIs(id, asked.items);
    updateTask(id, (x) => (x.uncheckedAsked = undefined));
    now = taskById(id) ?? now;
  }
  const ok = new Set((now.uncheckedOk ?? []).map(uncheckedKey));
  return uncheckedOf(run).filter((u) => !ok.has(uncheckedKey(u)));
}

export const uncheckedKey = (u: string) =>
  u.split(/ — | - | \(|: /)[0].replace(/[\s\p{P}\p{S}]/gu, "").toLowerCase().slice(0, 40);

function leftAsIs(id: string, open: string[]) {
  updateTask(id, (x) => (x.uncheckedOk = [...new Set([...(x.uncheckedOk ?? []), ...open])].slice(-20)));
}


function finish(id: string, summary: string, run?: Run) {
  clearExtensionUi(id);
  claimBranch(id);
  setTimeout(() => void sweepWorktrees(), 0);
  for (const k of activeKids(id)) {
    if (k.status === "queued" && !k.entries.some((e) => e.kind === "tool")) removeTask(k.id);
    else endKid(k.id);
  }
  runs.delete(id);
  agentKill(agentOf(id));
  markDead(agentOf(id));
  setLive(id, "");
  setState("decisions", (list) => list.filter((d) => d.taskId !== id));
  updateTask(id, (t) => {
    t.status = "done";
    t.plan = closePlan(t.plan);
    t.planAsk = undefined;
    t.unread = true;
    t.saidDone = undefined;
    t.summary = summary;
    t.digest = undefined;
    t.now = summary;
    const proven = (run?.evidence ?? []).filter((e) => e.ok !== false && !e.why).length;
    const broken = (run?.evidence ?? []).filter((e) => e.why).map((e) => `${e.ref} · ${e.why}`);
    const open = [...(run?.unverified ?? []), ...(run?.noted ?? []), ...broken];
    t.unverified = run && !t.parentId ? (open.length ? open : proven ? undefined : ["증거 없이 끝났어요"]) : undefined;
    t.finishedAt = Date.now();
    closeOpen(t);
    const leg = t.legs[t.legs.length - 1];
    if (leg && !leg.endedAt) leg.endedAt = Date.now();
  });
  for (const k of activeKids(id)) endKid(k.id);
  const t = taskById(id);
  if (t?.parentId) {
    releaseBrowser(id);
    void deliver(t);
  } else if (t && !drainQueue(id)) {
    releaseBrowser(id);
    const land = run?.land;
    void dropEmptyBranch(id, () => landBranch(id, land));
    endedHook?.(t);
  }
}

const cleaning = new Map<string, { current: () => boolean; done: Promise<void> }>();

async function dropEmptyBranch(id: string, land?: () => Promise<void>) {
  const t = taskById(id);
  const w = t?.worktree;
  if (!t || !w || w.state !== "open" || t.status !== "done") return;
  const { finishedAt } = t;
  const { path, branch, base } = w;
  const current = () => taskById(id) === t && t.status === "done" && t.finishedAt === finishedAt &&
    t.worktree === w && w.state === "open" && w.path === path && w.branch === branch && w.base === base;
  let pending = cleaning.get(path);
  while (pending && !pending.current()) {
    await pending.done;
    if (!current()) return;
    pending = cleaning.get(path);
  }
  if (!pending) {
    const done = cleanBranch(t, w, current).finally(() => cleaning.delete(path));
    pending = { current, done };
    cleaning.set(path, pending);
  }
  await pending.done;
  if (land && current()) await land();
}

async function cleanBranch(t: Task, w: Worktree, current: () => boolean) {
  const { id } = t;
  const { path, base } = w;
  const c = await gitChanges(path, base).catch(() => null);
  if (!c?.isRepo || !current()) return;
  const env = await gitEnv(t);
  if (c.files.length) {
    let into = await worktreeLanded(path, env).catch(() => null);
    const pr = into ? undefined : prOf(t);
    if (pr && prMerged(await ghPrState(pr.url, env).catch(() => ""))) into = `PR #${pr.n}`;
    if (!into || !current()) return;
    if (prOf(t)) void syncHome(t);
    const left = await dropWorktree(t, !!pr, env);
    if (!current()) return;
    updateTask(id, (x) => {
      x.cwd = homeDir(x);
      x.worktree = { ...w, state: "merged", into, ...(left ? { left } : {}) };
      x.mergedAt = Date.now();
      push(x, { kind: "note", text: pr ? `${into} 병합됨${left ? "" : " · 워크트리 정리"}` : `${into}에 이미 반영됨${left ? "" : " · 워크트리 정리"}` });
    });
    return;
  }
  if (!current()) return;
  const left = await dropWorktree(t, false, env);
  if (!current()) return;
  if (left) return updateTask(id, (x) => ((x.cwd = homeDir(x)), (x.worktree = { ...w, state: "merged", into: w.into ?? "", left: true })));
  updateTask(id, (x) => {
    x.cwd = homeDir(x);
    x.worktree = undefined;
  });
}

const prMerged = (raw: string) => {
  try {
    return JSON.parse(raw).pr?.state === "MERGED";
  } catch {
    return false;
  }
};

export async function sweepLanded() {
  for (const t of state.tasks.filter((x) => x.status === "done" && x.worktree?.state === "open" && !x.parentId)) {
    markPr(t.id);
    await dropEmptyBranch(t.id);
    const n = taskById(t.id);
    if (n && (n.self || n.worktree?.pr) && Date.now() - (n.finishedAt ?? 0) < 7 * DAY) await askMerge(t.id);
  }
}

const DAY = 86_400_000;
const patchWatch = (url: string, p: Partial<PrWatch>) => setState("prWatch", (m) => ({ ...(m ?? {}), [url]: { ...(m ?? {})[url], ...p } as PrWatch }));
let prPolling = false;

async function watchPrs() {
  if (prPolling || !state.settings.watchPullRequests) return;
  prPolling = true;
  try {
    const now = Date.now();
    for (const t of state.tasks) {
      if (t.parentId || t.answer) continue;
      const pr = prOf(t);
      if (!pr) continue;
      const live = t.status === "running" || t.status === "waiting" || t.status === "queued";
      const ended = t.finishedAt ?? t.legs[t.legs.length - 1]?.endedAt;
      if (!live && (!ended || now - ended > 7 * DAY)) continue;
      const w = state.prWatch?.[pr.url];
      if (!w) {
        const fresh = live || (!!ended && now - ended < 15 * 60_000);
        patchWatch(pr.url, { url: pr.url, task: t.id, since: fresh ? now - 15 * 60_000 : now, seen: [], failed: [], conflict: false, wakes: [], last: now });
      } else if (!w.done && w.task !== t.id && (taskById(w.task)?.createdAt ?? 0) < t.createdAt) {
        patchWatch(pr.url, { task: t.id });
      }
    }
    for (const w of Object.values(state.prWatch ?? {})) {
      if (w.done) continue;
      const t = taskById(w.task);
      if (!t || now - w.last > 7 * DAY) {
        patchWatch(w.url, { done: true });
        continue;
      }
      if (t.status === "paused") continue;
      const raw = await ghPrState(w.url, await gitEnv(t)).catch(() => "");
      if (!raw) continue;
      let snap;
      try {
        snap = parseSnap(raw);
      } catch {
        continue;
      }
      if (snap.state && snap.state !== "OPEN") {
        patchWatch(w.url, { done: true });
        if (snap.state === "MERGED") await dropEmptyBranch(t.id);
        continue;
      }
      if (w.conflict && snap.mergeable !== "CONFLICTING") patchWatch(w.url, { conflict: false });
      const news = prNews(state.prWatch![w.url], snap);
      if (hasNews(news) && canWake(w, now)) wakeForPr(state.prWatch![w.url], t, news, now);
    }
  } finally {
    prPolling = false;
  }
}

function prToJob(t: Task, text: string): string {
  if (!finished(t)) {
    void tell(t.id, text);
    return t.id;
  }
  return createTask({ space: t.space, title: t.title, topic: t.topic, ask: text, project: t.project, priority: t.priority, weight: t.weight, reach: t.reach, follows: t.id });
}

export function passPrNote(id: string, url: string, notes: PrNews["notes"]): string | undefined {
  const t = taskById(id);
  if (!t || !notes.length) return;
  const to = prToJob(t, wakeText(url, { notes, failed: [], conflict: false }));
  const w = state.prWatch?.[url];
  if (w) patchWatch(url, { task: to, seen: [...w.seen, ...notes.map((n) => n.id)] });
  return to;
}

function wakeForPr(w: PrWatch, t: Task, news: PrNews, now: number) {
  const id = prToJob(t, wakeText(w.url, news));
  patchWatch(w.url, {
    task: id,
    seen: [...w.seen, ...news.notes.map((n) => n.id)],
    failed: [...w.failed, ...news.failed],
    conflict: w.conflict || news.conflict,
    wakes: [...w.wakes.filter((x) => now - x < DAY), now],
    last: now,
  });
}

export function createTask(f: {
  space: Task["space"];
  title: string;
  branch?: string;
  topic: string;
  ask: string;
  cwd?: string;
  priority?: Priority;
  weight?: Weight;
  size?: Size;
  fresh?: boolean;
  accountId?: string;
  accountPinned?: boolean;
  origin?: Task["origin"];
  display?: string;
  isolate?: boolean;
  project?: string;
  after?: string[];
  reach?: Task["reach"];
  follows?: string;
  group?: string;
  issue?: Task["issue"];
  by?: string;
  id?: string;
  host?: string;
  hostSpace?: string;
  hostAccount?: string;
  model?: string;
  thinking?: string;
  from?: Task["from"];
  routine?: string;
  webhook?: string;
  self?: Task["self"];
  agent?: Task["agent"];
  talk?: boolean;
  permission?: Permission;
}): string {
  const id = f.id && !taskById(f.id) ? f.id : uid("t");
  const prev = f.follows ? taskById(f.follows) : undefined;
  const takes = !!prev && finished(prev) && prev.worktree?.state === "open";
  const topic = f.topic.trim() || "기타";
  const task: Task = {
    id,
    space: f.space,
    topic,
    title: cutTitle(f.title) || "작업",
    ask: f.ask,
    ...(f.branch ? { branch: f.branch } : {}),
    ...(f.after?.length ? { after: f.after } : {}),
    ...(f.reach?.length ? { reach: f.reach } : {}),
    ...(prev ? { follows: prev.id } : {}),
    ...(f.group && taskById(f.group) ? { group: f.group } : {}),
    cwd: (takes ? prev!.cwd : f.cwd?.trim()) || (prev?.worktree ? `${prev.worktree.repo}${prev.worktree.sub ? `/${prev.worktree.sub}` : ""}` : prev?.cwd) || spaceById(f.space).folder || "~",
    project: f.project ?? prev?.project ?? projectFor(f.space, f.cwd),
    ...(takes ? { worktree: prev!.worktree } : {}),
    status: "queued",
    priority: f.priority ?? 2,
    weight: f.weight ?? "light",
    ...(f.size && f.size !== "normal" ? { size: f.size } : {}),
    ...(f.fresh ? { fresh: true } : {}),
    accountId: f.accountId ?? ((f.agent ?? prev?.agent) ? agentAccount(f.space, (f.agent ?? prev?.agent)?.channel) : undefined) ?? chooseAccount(f.space, topic),
    ...(f.accountPinned ? { accountPinned: true } : {}),
    createdAt: Date.now(),
    now: "대기 중",
    plan: [],
    legs: [],
    entries: [
      { id: uid("e"), at: Date.now(), kind: "user", text: f.display ?? f.ask, ...(f.by ? { by: f.by } : {}) },
      ...(prev ? [{ id: uid("e"), at: Date.now(), kind: "note" as const, text: `"${prev.title}" 작업의 결과${prev.worktree?.state === "open" ? "와 브랜치" : ""}를 이어받아 시작해요` }] : []),
    ],
    shells: [],
    inbox: [],
    origin: f.origin,
    ...(f.issue ? { issue: f.issue } : {}),
    ...(f.talk ? { talk: true } : {}),
    isolate: f.isolate,
    model: f.model || undefined,
    thinking: f.thinking || undefined,
    permission: f.permission ?? state.settings.permission ?? "auto",
    ...(f.from ? { from: f.from } : {}),
    ...(f.routine ? { routine: f.routine } : {}),
    ...(f.webhook ? { webhook: f.webhook } : {}),
    ...(f.self ? { self: f.self } : {}),
    ...((f.agent ?? prev?.agent) ? { agent: f.agent ?? prev!.agent } : {}),
  };
  const far_ = splitProjectId(f.project);
  const theirs = splitSpaceId(f.space);
  const farHost = far_?.host ?? f.host ?? theirs?.host;
  if (farHost) {
    startFar(farHost, { ...task, host: farHost, project: far_ ? f.project : undefined }, {
      id, title: task.title, ask: f.ask, project: far_?.id, space: f.space, hostSpace: f.hostSpace ?? (theirs?.host === farHost ? theirs?.id : undefined), spaceLabel: state.spaces.find((x) => x.id === f.space)?.label,
      account: f.hostAccount, model: f.model, thinking: f.thinking, display: f.display,
      branch: f.branch, priority: task.priority, weight: task.weight, origin: f.origin, isolate: f.isolate, after: task.after,
      reach: task.reach?.map((x) => state.spaces.find((s) => s.id === x)?.label).filter((x): x is string => !!x), follows: task.follows, issue: f.issue, by: f.by,
      permission: task.permission,
      ...(task.agent ? { agent: task.agent } : {}),
    });
    return id;
  }
  setState("tasks", (list) => [...list, task]);
  if (takes) takeBranch(id, prev!.id);
  return id;
}

const inside = (dir: string, root: string) => !!root && (dir === root || dir.startsWith(`${root.replace(/\/+$/, "")}/`));

const usedBy = (path: string, owner: string) =>
  state.tasks.find((x) => x.id !== owner && !x.parentId && !x.answer && x.status !== "done" && x.status !== "failed" && inside(x.cwd, path));

async function dropWorktree(t: Task, keepBranch: boolean, env: Env, loud = false): Promise<boolean> {
  const w = t.worktree!;
  if (usedBy(w.path, t.id)) return true;
  await worktreeRemove(w.repo, w.path, w.branch, keepBranch, env).catch((e) => (loud ? toast(String(e), "bad") : undefined));
  return false;
}

export async function sweepWorktrees(all = false) {
  for (const t of [...state.tasks]) {
    const w = t.worktree;
    if (!w || w.state === "open" || !(all || w.left)) continue;
    if (usedBy(w.path, t.id) || state.tasks.some((x) => x.worktree?.state === "open" && x.worktree.path === w.path)) continue;
    const there = await fsRead(w.path).then(
      () => true,
      (e) => !/파일이 없어요/.test(String(e)),
    );
    if (there) await worktreeRemove(w.repo, w.path, w.branch, true, await gitEnv(t)).catch(() => {});
    if (w.left) updateTask(t.id, (x) => void (x.worktree && (x.worktree = { ...x.worktree, left: undefined })));
  }
}

export function claimBranch(id: string) {
  const t = taskById(id);
  if (!t || t.parentId || t.answer || t.worktree) return;
  const holder = state.tasks.find((x) => x.id !== id && x.worktree?.state === "open" && inside(t.cwd, x.worktree.path));
  if (holder && finished(holder)) takeBranch(id, holder.id);
}

function takeBranch(id: string, prevId: string) {
  const prev = taskById(prevId);
  const w = prev?.worktree;
  if (!w || w.state !== "open") return;
  updateTask(id, (x) => {
    x.worktree = w;
    x.cwd = prev!.cwd;
  });
  updateTask(prevId, (x) => {
    x.worktree = undefined;
    push(x, { kind: "note", text: `브랜치 ${w.branch}는 "${taskById(id)?.title ?? ""}" 작업으로 넘어갔어요` });
  });
}

export function handOn(prevId: string, nextId: string) {
  { const r = far(prevId, "handOn", [prevId, nextId]); if (r) return r as never; }
  const prev = taskById(prevId);
  if (!prev || finished(prev)) return;
  updateTask(prevId, (x) => {
    x.handedOn = nextId;
    push(x, { kind: "note", text: `"${taskById(nextId)?.title ?? ""}" 작업으로 넘어가요` });
  });
  if ((prev.status === "running" || prev.status === "waiting") && isAlive(agentOf(prevId))) {
    void tell(
      prevId,
      "The user turned this work in a new direction; a new job takes it from here with a fresh context. Stop where you are: don't start anything new. End now with done: what you found and changed so far (with its evidence), and what you didn't get to in \"unverified\".",
      { now: true },
    );
    return;
  }
  updateTask(prevId, (x) => {
    x.status = "done";
    x.plan = closePlan(x.plan);
    x.finishedAt = Date.now();
    x.summary ||= "새 일로 넘어갔어요";
    x.now = x.summary;
  });
}

function dataEnv(t: Task): [string, string][] {
  const data = engine.info.dataDir;
  if (!data) return [];
  const key = t.space.replace(/[^A-Za-z0-9_-]/g, "") || "home";
  const ids = jobsAllowed(t);
  return [
    ["ONDRA_DATA_DIR", data],
    ["ONDRA_SPACE_KEY", key],
    ["ONDRA_PROJECT_DIR", expand(projectById(t.project, t.space)?.folder ?? homeDir(t))],
    ...(t.self ? [["ONDRA_CHECK_JOB", "1"] as [string, string]] : []),
    ["ONDRA_RECIPES_DIR", `${data}/recipes/${key}`],
    ["ONDRA_FLOWS_DIR", `${data}/computer/${key}`],
    ...(ids ? [["ONDRA_JOBS_ALLOWED", ids.join(",")] as [string, string]] : []),
  ];
}

export function jobsAllowed(t: Task): string[] | undefined {
  if (t.reach?.length) return undefined;
  const ids = [t.id, t.follows, t.parentId, ...(t.after ?? []), ...state.tasks.filter((k) => k.parentId === t.id).map((k) => k.id)].filter((x): x is string => !!x);
  return [...new Set(ids)];
}

export const finished = (t: Task | undefined) => !!t && !t.parentId && !t.answer && (t.status === "done" || t.status === "failed");

const THINK_MAX_MS = 10 * 60_000;
const THINK_CUT =
  "(Ondra) You reasoned for over 10 minutes without writing anything or calling a tool, so that message was cut. Don't plan everything again: take the next step now with a tool call, and keep the reasoning before each step short.";
async function cutThinking(id: string, run: Run) {
  run.thinkCut = true;
  run.cutNote = THINK_CUT;
  updateTask(id, (t) => void push(t, { kind: "note", text: "생각이 10분 넘게 이어져서 끊고 다음 단계로 넘겼어요" }));
  await request(agentOf(id), { type: "abort" }, 8000).catch(() => {});
}

const MODEL_SILENT_MS = 10 * 60_000;
const SILENT_CUT = "(Ondra) The model sent nothing for over 10 minutes, so that request was cut. Carry on from where you stopped; redo the last step only if it didn't finish.";
async function cutSilent(id: string, run: Run) {
  run.thinkCut = true;
  run.cutNote = SILENT_CUT;
  run.silentCuts = (run.silentCuts ?? 0) + 1;
  run.heardAt = Date.now();
  logWarn("task", `${id} model silent for ${MODEL_SILENT_MS / 60_000} minutes: cut and asked again`);
  updateTask(id, (t) => void push(t, { kind: "note", text: "모델 응답이 10분 넘게 없어서 다시 요청했어요" }));
  await request(agentOf(id), { type: "abort" }, 8000).catch(() => {});
}

export function sleptFor(ms: number) {
  for (const [id, run] of runs) {
    if (run.msgAt) run.msgAt += ms;
    if (run.heardAt) run.heardAt += ms;
    for (const sh of taskById(id)?.shells ?? []) {
      if (!run.tools.has(sh.id)) continue;
      const was = run.changed?.get(sh.id);
      if (was) run.changed!.set(sh.id, was + ms);
      else (run.changed ??= new Map()).set(sh.id, Date.now());
    }
  }
}

let wallAt = 0;
let monoAt = 0;
function sleptSinceLastLook(): number {
  const wall = Date.now();
  const mono = performance.now();
  const drift = wallAt ? wall - wallAt - (mono - monoAt) : 0;
  wallAt = wall;
  monoAt = mono;
  return drift > 30_000 ? drift : 0;
}

export function stopStalledCommands(now = Date.now()) {
  for (const [id, run] of runs) {
    if (!run.streaming) continue;
    if (!run.persist && !run.thinkCut && !run.msgActed && run.msgAt && now - run.msgAt > THINK_MAX_MS) void cutThinking(id, run);
    else if (!run.thinkCut && !run.compacting && !run.tools.size && run.heardAt && now - run.heardAt > (run.persist ? 6 : 1) * MODEL_SILENT_MS && (run.silentCuts ?? 0) < 3) void cutSilent(id, run);
    for (const s of taskById(id)?.shells ?? []) {
      if (!run.tools.has(s.id)) continue;
      const seen = { ...s, changedAt: run.changed?.get(s.id) };
      if (!run.searchStops?.has(s.id) && searchStalled(seen, now)) void stopSearch(id, run, s);
      if (!run.waitStops?.has(s.id) && waitStalled(seen, now)) void stopWait(id, run, s);
    }
  }
}

const shortCmd = (cmd: string) => {
  const c = cmd.replace(/\s+/g, " ").trim();
  return c.length > 120 ? `${c.slice(0, 120)}…` : c;
};

const waitStoppedSteer = (cmd: string) =>
  `(Ondra) Stopped \`${shortCmd(cmd)}\` after ${WAIT_STALL_MS / 1000}s with nothing new: the local server or log line it waited for isn't coming. Read the log tail and check the process is alive (\`kill -0 <pid>\`) before waiting again; if it exited, fix why and start it again.`;

async function stopWait(id: string, run: Run, s: Shell) {
  (run.waitStops ??= new Set()).add(s.id);
  const beside = (taskById(id)?.shells ?? []).filter((x) => x.id !== s.id && run.tools.has(x.id)).map((x) => x.command);
  const arg = shellArg(s.command, beside);
  if (!arg) return;
  const stopped = await agentStopCommand(agentOf(id), "bash", arg).catch(() => 0);
  if (!stopped || runs.get(id) !== run) return;
  updateTask(id, (t) => push(t, { kind: "note", text: "기다림 멈춤 · 2분 넘게 변화 없음" }));
  if (run.streaming) void request(agentOf(id), { type: "steer", message: waitStoppedSteer(s.command) }).catch(() => {});
}

async function stopSearch(id: string, run: Run, s: Shell) {
  (run.searchStops ??= new Set()).add(s.id);
  const call = searchCall(s.command);
  if (!call) return;
  const stopped = await agentStopCommand(agentOf(id), call.program, call.arg).catch(() => 0);
  if (!stopped || runs.get(id) !== run) return;
  updateTask(id, (t) => push(t, { kind: "note", text: "검색 멈춤 · 1분 넘게 결과 없음" }));
  if (run.streaming)
    void request(agentOf(id), {
      type: "steer",
      message: `(Ondra) Stopped \`${shortCmd(s.command)}\` after ${SEARCH_STALL_MS / 1000}s with no output: it was walking too big a folder. Search a named project folder with rg --files / rg, skip node_modules/.git/Library.`,
    }).catch(() => {});
}

function loopGuard(id: string, run: Run, call: ToolCall, ok: boolean) {
  if (call.kind === "edit" || call.kind === "write") {
    if (ok) run.edits = (run.edits ?? 0) + 1;
    return;
  }
  if (call.kind !== "bash" && call.kind !== "test") return;
  if (run.done !== undefined || run.handoff || run.pendingHandoff) return;
  const cmd = (call.detail ?? call.target ?? "").replace(/\s+/g, " ").trim();
  if (!cmd || keepsRunning(cmd)) return;
  const kind = commandKind(cmd);
  if (kind === "poll") {
    if (/(^|\s)(--help|-h|-help)(\s|$)/.test(cmd)) return;
    run.polls = run.lastPoll === cmd ? (run.polls ?? 0) + 1 : 1;
    run.lastPoll = cmd;
    if (run.polls % 4 === 0 && (run.nudges ?? 0) < 3) {
      run.nudges = (run.nudges ?? 0) + 1;
      if (run.streaming)
        void request(agentOf(id), {
          type: "steer",
          message:
            "(Ondra) You are checking on the same thing turn after turn. Stop looking in on it: a command you started with bash run_in_background sends a message when it ends, so end your turn if only waiting is left. For something else (a log, CI, a status), start `monitor` (through use) with a command that prints a line only when it changes or is done, and end your turn; its lines wake you. Don't stop or restart what is running.",
        }).catch(() => {});
    }
    return;
  }
  const ran = (run.ran ??= new Map());
  const edits = run.edits ?? 0;
  const before = ran.get(cmd);
  ran.set(cmd, { ok, edits });
  if (!before || before.edits !== edits || (run.nudges ?? 0) >= 3) return;
  let msg = "";
  if (!ok && !before.ok)
    msg = "That exact command just failed the same way again and no file changed in between. Don't run it again as is: read the error, find the cause, and change the approach.";
  else if (ok && before.ok && kind === "check")
    msg = "That check already passed and nothing changed since. Don't re-run it; go on with the next step.";
  if (!msg) return;
  run.nudges = (run.nudges ?? 0) + 1;
  updateTask(id, (t) => push(t, { kind: "note", text: ok ? "같은 검사 반복" : "같은 실패 반복" }));
  if (run.streaming) void request(agentOf(id), { type: "steer", message: msg }).catch(() => {});
}

const midNote = (open: boolean) =>
  `\n\n(Ondra) The user said this while you were working. Answer them first, now: a short reply in your own voice before your next tool call, the way someone busy with something else looks up and answers, not after the step in your hands is over. Then decide where it goes:
- a question: the reply is the answer, a sentence or two; don't change files for it, and go on.
- a change to the step you are on: say so and apply it now.
- something for a later step (how to deploy, what to check at the end) or new work: don't jump to it. Put it in your plan where it belongs by what depends on what, not by when it came (a survey that ships with the deploy is built before the deploy), with "user": true. The reply says where it went ("설문 먼저 끝내고, 배포할 때 말씀하신 방식으로 할게요"); finish the small step in your hands, and go on in plan order.
- stop, now, or instead of what you are doing: switch now.
${open ? "Added or changed work: send the updated plan block before any other tool call." : "Added work: send a plan block with the whole job in it (what is done, this, what is left) before any other tool call."}`;

function commandsToStop(id: string, run: Run) {
  const live = (taskById(id)?.shells ?? []).filter((s) => run.tools.has(s.id) && !s.endedAt && !s.background);
  return live.flatMap((s) => {
    const arg = shellArg(s.command, live.filter((x) => x.id !== s.id).map((x) => x.command));
    return arg ? [{ id: s.id, command: s.command, arg }] : [];
  });
}
function stopShells(id: string, list: { arg: string }[]) {
  for (const w of list) void agentStopCommand(agentOf(id), "bash", w.arg).catch(() => 0);
  updateTask(id, (t) => void push(t, { kind: "note", text: "명령 멈춤 · 새 메시지를 바로 전해요" }));
}

export function whisper(id: string, message: string): boolean {
  if (taskById(id)?.host || !runs.get(id)?.streaming) return false;
  void request(agentOf(id), { type: "steer", message }).catch(() => {});
  return true;
}

export async function tell(id: string, message: string, opts: { now?: boolean; shown?: string; by?: string } = {}) {
  { const r = far(id, "tell", [id, message, opts]); if (r) return r as never; }
  const t = taskById(id);
  if (!t) return;
  const wasPaused = t.status === "paused";
  if (!opts.by) track("message_sent", { where: "task" });
  const agent = agentOf(id);
  const waiting = runs.get(id);
  if (isAlive(agent) && waiting?.pendingHandoff) {
    updateTask(id, (x) => {
      x.saidDone = undefined;
      push(x, { kind: "user", text: opts.shown ?? message, ...(opts.by ? { by: opts.by } : {}) });
      x.inbox.push(message);
    });
    if (opts.by && opts.by !== "main") return;
    if (waiting.streaming) {
      waiting.handoffNow = true;
      return;
    }
    const card = waiting.pendingHandoff;
    waiting.pendingHandoff = undefined;
    await newSession(id, waiting, card);
    return;
  }
  if (!opts.now && !(opts.by && opts.by !== "main") && t.status === "running" && isAlive(agent)) {
    const q = { id: uid("q"), text: opts.shown ?? message, at: Date.now(), ...(opts.by ? { by: opts.by } : {}), ...(opts.shown && opts.shown !== message ? { sent: message } : {}) };
    updateTask(id, (x) => (x.queue = [...(x.queue ?? []), q]));
    return;
  }
  if (restartBeforeNext.delete(id) && isAlive(agent)) {
    agentKill(agent);
    markDead(agent);
  }
  updateTask(id, (x) => {
    x.saidDone = undefined;
    push(x, { kind: "user", text: opts.shown ?? message, ...(opts.by ? { by: opts.by } : {}) });
  });
  if (isAlive(agent) && (t.status === "running" || t.status === "waiting")) {
    const run = runs.get(id);
    if (run && (!opts.by || opts.by === "main")) {
      run.firstDone = undefined;
      run.gates = 0;
    }
    setState("decisions", (list) => list.filter((d) => !(d.taskId === id && !d.ui)));
    updateTask(id, (x) => {
      x.status = "running";
    });
    const open = t.plan.some((s) => s.state !== "done" && s.state !== "skip");
    const mid = !!run?.streaming && (!opts.by || opts.by === "main");
    const cut = mid && run ? commandsToStop(id, run) : [];
    const stopNote = cut.length
      ? `\n\n(Ondra) To bring you this now, Ondra stopped ${cut.map((w) => `\`${shortCmd(w.command)}\``).join(", ")}: its result above is cut off, not finished. If you still need it (a build, a test, a deploy, a wait), run it again when you are back at that step; what a wait waited on still runs.`
      : "";
    const planNote = !mid && open ? "\n\n(Ondra) If this changes your plan, send a new plan block; mark the steps already finished with a now block's step." : "";
    const sent = `${message}${mid ? midNote(open) : ""}${stopNote}${planNote}`;
    hold(id, sent, { shown: opts.shown ?? message });
    if (mid && run) {
      run.replanFor = sent;
      run.replanCalls = undefined;
      const said = (opts.shown ?? message).replace(/\s+/g, " ").trim();
      updateTask(id, (x) => (x.planAsk = said.length > 80 ? `${said.slice(0, 80)}…` : said));
    }
    try {
      await request(agent, run?.streaming ? { type: "steer", message: sent } : { type: "prompt", message: sent });
      if (cut.length) stopShells(id, cut);
    } catch (e) {
      if (run?.replanFor === sent) run.replanFor = undefined;
      updateTask(id, (x) => (x.planAsk = undefined));
      unhold(id, sent);
      toast(e instanceof Error ? e.message : String(e), "bad");
    }
    return;
  }
  updateTask(id, (x) => {
    x.inbox.push(message);
    if (x.status !== "queued") requeue(x);
  });
  if (wasPaused) resumeKids(id);
}

export function steerQueued(id: string, qid: string) {
  { const r = far(id, "steerQueued", [id, qid]); if (r) return r as never; }
  const q = taskById(id)?.queue?.find((x) => x.id === qid);
  if (!q) return;
  updateTask(id, (x) => (x.queue = (x.queue ?? []).filter((y) => y.id !== qid)));
  void tell(id, q.sent ?? q.text, queuedOpts(q));
}
const queuedOpts = (q: NonNullable<Task["queue"]>[number]) => ({ now: true, ...(q.sent ? { shown: q.text } : {}), ...(q.by ? { by: q.by } : {}) });
export function editQueued(id: string, qid: string, text: string) {
  { const r = far(id, "editQueued", [id, qid, text]); if (r) return r as never; }
  const t = text.trim();
  if (!t) return dropQueued(id, qid);
  updateTask(id, (x) => (x.queue = (x.queue ?? []).map((y) => (y.id === qid ? { id: y.id, at: y.at, text: t } : y))));
}
export function moveQueued(id: string, qid: string, to: number) {
  { const r = far(id, "moveQueued", [id, qid, to]); if (r) return r as never; }
  updateTask(id, (x) => {
    const q = [...(x.queue ?? [])];
    const from = q.findIndex((y) => y.id === qid);
    if (from < 0) return;
    const [it] = q.splice(from, 1);
    q.splice(Math.max(0, Math.min(to, q.length)), 0, it!);
    x.queue = q;
  });
}
export function dropQueued(id: string, qid: string) {
  { const r = far(id, "dropQueued", [id, qid]); if (r) return r as never; }
  updateTask(id, (x) => (x.queue = (x.queue ?? []).filter((y) => y.id !== qid)));
}
function drainQueue(id: string): boolean {
  const q = taskById(id)?.queue?.[0];
  if (!q) return false;
  if (q.by) {
    const theirs = (taskById(id)?.queue ?? []).filter((x) => x.by);
    updateTask(id, (x) => (x.queue = (x.queue ?? []).filter((y) => !y.by)));
    void tell(id, theirs.map((x) => x.sent ?? x.text).join("\n\n"), { now: true, shown: theirs.map((x) => x.text).join("\n\n"), by: q.by });
    return true;
  }
  updateTask(id, (x) => (x.queue = (x.queue ?? []).slice(1)));
  void tell(id, q.sent ?? q.text, queuedOpts(q));
  return true;
}

function requeue(t: Task) {
  t.parkedAt = undefined;
  t.status = "queued";
  t.now = "대기 중";
  t.error = undefined;
}

export async function staleAnswerNote(askedAt: number, space: string, project: string | undefined, now = Date.now()): Promise<string | undefined> {
  if (now - askedAt < 30 * 60_000) return undefined;
  const released = await releasesSince(askedAt, space, project);
  const mins = Math.round((now - askedAt) / 60_000);
  const ago = mins < 120 ? `${mins} minutes` : `${Math.round(mins / 60)} hours`;
  const since = state.tasks
    .filter((t) => t.space === space && !t.parentId && (!project || t.project === project) && (t.finishedAt ?? 0) > askedAt)
    .map((t) => `- "${t.title}" (${t.id}) ${t.status}${t.summary ? `: ${t.summary}` : ""}`);
  return [
    `(Ondra) This answers a question you asked ${ago} ago.${since.length ? " Jobs that ended since:" : ""}`,
    ...since,
    ...(released.length ? ["Releases published on GitHub since you asked:", ...released] : []),
    "Check what it would do is still to do (the latest release, the branch, these jobs) before routing it; if it was done meanwhile, say so in one line instead of doing it again.",
  ].join("\n");
}

async function releasesSince(at: number, space: string, project: string | undefined): Promise<string[]> {
  const p = project ? projectById(project, space as Task["space"]) : undefined;
  if (!p?.folder || !(await gitOnGithub(expand(p.folder)).catch(() => false))) return [];
  try {
    const env = await spaceEnv(spaceById(space as Task["space"])).catch((): Env => []);
    const list = JSON.parse(await ghWatch(expand(p.folder), "release", "", env)) as { tagName?: string; name?: string; publishedAt?: string; isDraft?: boolean }[];
    return list
      .filter((r) => !r.isDraft && r.publishedAt && Date.parse(r.publishedAt) > at)
      .map((r) => `- ${r.tagName}${r.name && r.name !== r.tagName ? ` (${r.name})` : ""} at ${r.publishedAt}`);
  } catch {
    return [];
  }
}

export async function decide(decisionId: string, optionId: string, values?: FormValues) {
  const d = state.decisions.find((x) => x.id === decisionId);
  if (!d) {
    const m = mirroredDecision(decisionId);
    if (m) await farDecide(m, optionId, values);
    return;
  }
  if (values && d.options.some((o) => o.id === optionId))
    for (const f of d.form ?? []) {
      const value = f.kind === "secret" ? values[f.id] : undefined;
      if (typeof value === "string" && value) noteSecrets(await secretSet({ name: f.id, value }), state.projects ?? []);
    }
  const filled = d.form?.length && values && d.options.some((o) => o.id === optionId) ? formAnswer(d, optionId, values) : undefined;
  track("decision_answered", { waited_s: Math.max(0, Math.round((Date.now() - d.at) / 1000)) });
  setState("decisions", (list) => list.filter((x) => x.id !== decisionId));
  if (d.ui) {
    if (await answerExtensionUi(d, optionId)) {
      const label = d.options.find((o) => o.id === optionId)?.label ?? optionId;
      updateTask(d.taskId, (t) => push(t, { kind: "user", text: label }));
    }
    return;
  }
  if (d.round && (await answerInRound(d, optionId))) return;
  if (d.taskId.startsWith("main:")) {
    const [space, project] = d.taskId.slice(5).split("~");
    const label = filled ?? d.options.find((o) => o.id === optionId)?.label ?? optionId;
    const { throwThought } = await import("./captain");
    const { askedWhere } = await import("./discord");
    const where = askedWhere(d);
    const note = [where.note, await staleAnswerNote(d.at, space, project)].filter(Boolean).join("\n") || undefined;
    void throwThought(`"${d.question}" → ${label}`, space as Task["space"], { project, note, ...(where.discord ? { discord: where.discord } : {}) });
    return;
  }
  const t = taskById(d.taskId);
  if (!t) return;
  const label = d.options.find((o) => o.id === optionId)?.label ?? optionId;
  if (d.kind === "merge" && optionId === "merge-pr") {
    const pr = prOf(t);
    updateTask(t.id, (x) => push(x, { kind: "user", text: `"${d.question}" → ${label}` }));
    return void (await tell(t.id, `Merge your pull request ${pr?.url ?? ""} now, the repo's way (else a squash merge that deletes the branch), then send done in one line.`, { by: "ondra", shown: label }));
  }
  if (d.kind === "merge" && optionId === "keep") {
    updateTask(t.id, (x) => {
      if (x.worktree) x.worktree.kept = true;
      push(x, { kind: "user", text: `"${d.question}" → ${label}` });
    });
    return;
  }
  if (d.kind === "merge" && (optionId === "merge" || optionId === "pr" || optionId === "discard")) {
    updateTask(t.id, (x) => push(x, { kind: "user", text: `"${d.question}" → ${label}` }));
    noteLandAnswer(t, optionId);
    if (optionId === "discard") return void (await discardTask(t.id));
    if (optionId === "pr") return void (await tell(t.id, PR_ASK, { shown: label }));
    const why = await mergeWhy(t.id);
    if (why !== undefined) await tell(t.id, mergeFailed(why, homeDir(t)), { by: "ondra", shown: tr("병합하지 못했어요") });
    return;
  }
  if (d.kind === "unchecked") {
    const run = runs.get(t.id);
    if (optionId === "finish") {
      updateTask(t.id, (x) => push(x, { kind: "user", text: `"${d.question.split("\n")[0]}" → ${label}` }));
      const open = d.question.split("\n").slice(1).map((l) => l.replace(/^· /, ""));
      leftAsIs(t.id, open);
      if (run) finish(t.id, run.firstDone ?? lastReport(t) ?? "완료", run);
      else {
        finish(t.id, lastReport(t) ?? "완료");
        updateTask(t.id, (x) => (x.unverified = open.length ? open : x.unverified));
      }
      return;
    }
    if (optionId === "check") {
      await tell(t.id, "Check what you still can with your tools now. For anything you can't, ask the user with an ask block what you need from them, and wait. Then send done.", { shown: label });
      if (run) run.uncheckedAt = Date.now() + 1;
      updateTask(t.id, (x) => x.uncheckedAsked && (x.uncheckedAsked = { ...x.uncheckedAsked, at: Date.now() + 1 }));
      return;
    }
    await tell(t.id, `"${d.question.split("\n")[0]}" → ${label}`, { shown: label });
    return;
  }
  if (d.kind === "stalled" && optionId === "finish") {
    updateTask(t.id, (x) => (x.endedBy = "user"));
    finish(t.id, lastReport(t) ?? "완료");
    return;
  }
  const offered = d.kind !== "stalled" && d.options.some((o) => o.id === optionId);
  if (filled) return void (await tell(t.id, `"${d.question}" → ${filled}`, { shown: filled }));
  if (!offered && meansStop(label)) {
    updateTask(t.id, (x) => push(x, { kind: "user", text: `"${d.question}" → ${label}` }));
    stopTask(t.id);
    return;
  }
  if (d.kind === "stalled") {
    await tell(t.id, "이어서 진행하세요. 모두 끝났으면 done을 보내세요. 사용자에게 받아야 할 것이 있으면 ask 블록으로 물어보세요.", { shown: label });
    return;
  }
  await tell(t.id, `"${d.question}" → ${label}`);
}

async function answerInRound(d: Decision, optionId: string): Promise<boolean> {
  const main = d.taskId.startsWith("main:");
  const typed = !d.options.some((o) => o.id === optionId);
  if (!main && typed && meansStop(optionId)) return false;
  const t = main ? undefined : taskById(d.taskId);
  if (!main && !t) return true;
  const step = answerRound(d, optionId);
  const fresh = step.answers.slice(d.round!.answers.length);
  const line = (a: { q: string; a: string }) => `"${a.q}" → ${a.a}`;
  const show = (list: typeof fresh) => t && list.length && updateTask(t.id, (x) => list.forEach((a) => push(x, { kind: "user", text: line(a) })));
  if (step.next) {
    show(fresh);
    setState("decisions", (list) => [...list.filter((x) => x.taskId !== d.taskId), step.next!]);
    return true;
  }
  const text = roundText(step.answers);
  if (main) {
    const [space, project] = d.taskId.slice(5).split("~");
    const { throwThought } = await import("./captain");
    const { askedWhere } = await import("./discord");
    const where = askedWhere(d);
    const note = [where.note, await staleAnswerNote(d.at, space, project)].filter(Boolean).join("\n") || undefined;
    void throwThought(text, space as Task["space"], { project, note, ...(where.discord ? { discord: where.discord } : {}) });
    return true;
  }
  show(fresh.slice(0, -1));
  await tell(t!.id, text, { shown: line(fresh[fresh.length - 1]) });
  return true;
}

function lastWords(t: Task): string {
  const out: string[] = [];
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind === "user") break;
    if (e.kind === "text") out.unshift(e.text);
  }
  return out.join("\n").replace(/```[\s\S]*?```/g, "").trim();
}

export const waitsOnUser = (text: string) => /기다릴게요|기다리고 있어요|기다리겠/.test(text.slice(-600)) || asksUser(text);
const asksUser = (text: string) =>
  /알려\s?주시면|알려\s?주세요|해\s?주세요|해\s?주시면|주시면 이어|정해\s?주세요|골라\s?주세요|waiting for (you|your)|let me know|once you('ve| have)?\b/i.test(text.slice(-600));

export function lastReport(t: Pick<Task, "entries">): string | undefined {
  for (let i = t.entries.length - 1; i >= 0; i--) {
    const e = t.entries[i];
    if (e.kind !== "text") continue;
    const line = e.text
      .replace(/```[\s\S]*?```/g, "")
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .map((l) => l.replace(/^[>*\-\s]+/, "").replace(/\*\*/g, "").trim())
      .find(Boolean);
    if (line) return line.length > 80 ? `${line.slice(0, 79)}…` : line;
  }
  return undefined;
}

const meansStop = (text: string) => /멈춰|멈추|멈춤|그만|중지|중단|보류|\bstop\b|\bpause\b|\bhold\b/i.test(text) && !/말고|않|안 ?멈|계속 (진행|해)|don'?t stop|keep going|continue/i.test(text);

export function pauseTask(id: string) {
  { const r = far(id, "pauseTask", [id]); if (r) return r as never; }
  clearExtensionUi(id);
  runs.delete(id);
  agentKill(agentOf(id));
  markDead(agentOf(id));
  keepSaid(id);
  updateTask(id, (t) => {
    t.status = "paused";
    t.now = "일시정지됨";
    closeOpen(t);
    push(t, { kind: "note", text: "일시정지" });
  });
  for (const k of activeKids(id)) {
    pauseTask(k.id);
    updateTask(k.id, (x) => (x.pausedBy = id));
  }
}

function endKid(id: string) {
  clearExtensionUi(id);
  runs.delete(id);
  agentKill(agentOf(id));
  markDead(agentOf(id));
  setLive(id, "");
  updateTask(id, (x) => {
    const now = Date.now();
    x.status = "done";
    x.pausedBy = undefined;
    x.summary ||= "작업이 끝나서 멈췄어요";
    x.now = x.summary;
    x.finishedAt = now;
    closeOpen(x);
    push(x, { kind: "note", text: "작업이 끝나서 멈췄어요" });
    const leg = x.legs[x.legs.length - 1];
    if (leg && !leg.endedAt) leg.endedAt = now;
  });
  for (const k of childrenOf(id).filter((k) => k.status !== "done" && k.status !== "failed")) endKid(k.id);
}

export function endOrphanKids() {
  const over = (t: Task | undefined): boolean => !t || t.status === "done" || t.status === "failed" || !!t.archived;
  for (const k of state.tasks.filter((k) => k.parentId && (k.status === "paused" || k.status === "waiting" || k.status === "queued"))) {
    let top = taskById(k.parentId!);
    while (top?.parentId && !over(top)) top = taskById(top.parentId);
    if (over(taskById(k.parentId!)) || over(top)) endKid(k.id);
  }
}

function resumeKids(id: string) {
  for (const k of childrenOf(id).filter((k) => k.pausedBy === id && k.status === "paused")) {
    updateTask(k.id, (x) => (requeue(x), (x.resumedAt = Date.now())));
    resumeKids(k.id);
  }
}

export function stopTask(id: string) {
  { const r = far(id, "stopTask", [id]); if (r) return r as never; }
  pauseTask(id);
  updateTask(id, (t) => (t.parkedAt = Date.now()));
}

export function resumeTask(id: string) {
  { const r = far(id, "resumeTask", [id]); if (r) return r as never; }
  const t = taskById(id);
  if (t?.status === "failed" && t.error && isRefusedRequest(t.error)) {
    const card = cardFromThread(t);
    updateTask(id, (x) => {
      const leg = x.legs[x.legs.length - 1];
      if (leg && !leg.endedAt) (leg.endedAt = Date.now()), (leg.handoff = card);
      push(x, { kind: "note", text: "요청이 거부돼서 새 세션으로 이어가요" });
    });
  }
  const next = t && state.tasks.find((x) => x.follows === id && !x.parentId);
  if (next && (next.status === "queued" || next.status === "running" || next.status === "waiting")) {
    toast(tr("\"{title}\" 작업이 이어받아 진행 중이에요. 그 작업에서 계속해 주세요", { title: next.title }), "bad");
    return;
  }
  updateTask(id, (t) => {
    requeue(t);
    t.pausedBy = undefined;
    t.resumedAt = Date.now();
    if (next)
      t.inbox.push(
        `(Ondra) After this job stopped, the job "${next.title}" (${next.id}) carried it on and is ${next.status}${next.summary ? `: ${next.summary}` : ""}${next.worktree ? ` (branch ${next.worktree.branch}, ${next.worktree.state})` : ""}. Read what it did (job_read ${next.id}) before you change anything, and don't redo work it already merged.`,
      );
  });
  resumeKids(id);
}
export const finishTask = (id: string) => {
  { const r = far(id, "finishTask", [id]); if (r) return r as never; }
  updateTask(id, (t) => (t.endedBy = "user"));
  finish(id, "직접 완료 처리");
};

export function removeTask(id: string) {
  { const r = far(id, "removeTask", [id]); if (r) return r as never; }
  clearExtensionUi(id);
  for (const k of childrenOf(id)) removeTask(k.id);
  releaseBrowser(id);
  const gone = taskById(id);
  const w = gone?.worktree;
  if (gone && w?.state === "open") void gitEnv(gone).then((env) => worktreeRemove(w.repo, w.path, w.branch, true, env)).catch(() => {});
  runs.delete(id);
  agentKill(agentOf(id));
  markDead(agentOf(id));
  setLive(id, "");
  setState("decisions", (list) => list.filter((d) => d.taskId !== id));
  setState("tasks", (list) => list.filter((t) => t.id !== id));
}

const permitting = new Map<string, { held?: Permission; left: number }>();
export async function setTaskPermission(id: string, p: Permission) {
  { const r = far(id, "setTaskPermission", [id, p]); if (r) return r as never; }
  const was = taskById(id)?.permission;
  updateTask(id, (t) => {
    t.permission = p;
  });
  const agent = agentOf(id);
  if (!isAlive(agent)) return;
  const turn = permitting.get(id) ?? { held: was, left: 0 };
  permitting.set(id, turn);
  turn.left++;
  const settle = () => {
    if (--turn.left) return;
    permitting.delete(id);
    updateTask(id, (t) => (t.permission = turn.held));
  };
  try {
    await request(agent, { type: "prompt", message: `/ondra-permission ${p}` });
    turn.held = p;
    settle();
  } catch (e) {
    settle();
    toast(tr("권한을 바꾸지 못했어요 · {why}", { why: e instanceof Error ? e.message : String(e) }), "bad");
  }
}

const restartBeforeNext = new Set<string>();

async function sendMode(id: string, model: string | undefined) {
  const t = taskById(id)!;
  const mode = runMode(t.accountId, model, t.thinking || effortFor(t.accountId, model));
  const run = runs.get(id);
  if (run) run.persist = persists(mode);
  await request(agentOf(id), { type: "set_thinking_level", level: levelOf(mode) });
  await request(agentOf(id), { type: "prompt", message: `/ondra-mode ${mode}` });
}

export async function setTaskModel(id: string, model: string, thinking: string) {
  { const r = far(id, "setTaskModel", [id, model, thinking]); if (r) return r as never; }
  const before = taskById(id);
  if (before && model && autoRouted(before) && !offers(before.accountId, model)) {
    const able = havingModel(before.space, model, pickFor(before));
    const open = able.filter((a) => !accountFull(a.id));
    const to = [...(open.length ? open : able)].sort((a, b) => load(a.id) - load(b.id))[0];
    if (to) {
      if (before.status === "running" || before.status === "waiting") return void toast(tr("작업이 멈춘 뒤에 다른 서비스 모델로 바꿀 수 있어요"), "bad");
      if (isAlive(agentOf(id))) await stopEngine(agentOf(id));
      return void updateTask(id, (t) => {
        t.accountId = to.id;
        t.model = model;
        t.thinking = thinking || undefined;
        push(t, { kind: "note", text: `모델 → ${model.split("/").pop()}${thinking ? ` · ${thinking}` : ""}` });
      });
    }
  }
  const was = before ? before.model || modelFor(before.accountId) : undefined;
  updateTask(id, (t) => {
    t.model = model || undefined;
    t.thinking = thinking || undefined;
  });
  const agent = agentOf(id);
  if (!isAlive(agent)) return;
  try {
    const t = taskById(id)!;
    const m = model || modelFor(t.accountId);
    if (canUseTools(t.accountId, was) !== canUseTools(t.accountId, m)) {
      if (t.status === "running") {
        restartBeforeNext.add(id);
        return void updateTask(id, (x) => void push(x, { kind: "note", text: "도구 사용 여부가 달라서 다음 메시지부터 이 모델로 바꿔요" }));
      }
      agentKill(agent);
      markDead(agent);
      return void updateTask(id, (x) => void push(x, { kind: "note", text: `모델 → ${(m ?? "").split("/").pop()}` }));
    }
    if (m) {
      const i = m.indexOf("/");
      await request(agent, { type: "set_model", provider: m.slice(0, i), modelId: m.slice(i + 1) });
    }
    await sendMode(id, m);
    updateTask(id, (t) => push(t, { kind: "note", text: `모델 → ${(m ?? "").split("/").pop()}${thinking ? ` · ${thinking}` : ""}` }));
  } catch (e) {
    toast(tr("모델을 바꾸지 못했어요 · {why}", { why: e instanceof Error ? e.message : String(e) }), "bad");
  }
}

export const setPriority = (id: string, p: Priority) => void (far(id, "setPriority", [id, p]) ?? updateTask(id, (t) => (t.priority = p)));
export const setWeight = (id: string, w: Weight) => void (far(id, "setWeight", [id, w]) ?? updateTask(id, (t) => (t.weight = w)));
export function setTaskAccount(id: string, accountId: string) {
  { const r = far(id, "setTaskAccount", [id, accountId]); if (r) return r as never; }
  const t = taskById(id);
  if (!t || accountById(accountId)?.space !== t.space) return;
  if (t.accountId === accountId) return void (t.accountPinned || updateTask(id, (x) => (x.accountPinned = true)));
  updateTask(id, (x) => ((x.accountId = accountId), (x.model = undefined), (x.accountPinned = true)));
}

export function schedule() {
  if (!inTauri || !loaded() || !engine.checked || !engine.ready) return;
  endOrphanKids();
  for (const p of state.tasks.filter((t) => !t.parentId && (t.status === "running" || t.status === "waiting"))) {
    const kids = childrenOf(p.id);
    let running = kids.filter((k) => k.status === "running").length;
    for (const k of kids.filter((k) => k.status === "queued").sort((a, b) => a.createdAt - b.createdAt)) {
      if (running >= 4) break;
      running++;
      void startTask(k.id, k.legs.length > 0 && !k.legs[k.legs.length - 1].endedAt);
    }
  }
  for (const k of state.tasks.filter((k) => k.parentId && k.status === "queued" && k.legs.length > 0)) {
    const p = taskById(k.parentId!);
    if (p && (p.status === "running" || p.status === "waiting")) continue;
    if (p && k.pausedBy === p.id && p.status === "queued") continue;
    if (k.review && (!p || p.status === "done" || p.status === "failed")) {
      endKid(k.id);
      continue;
    }
    void startTask(k.id, !k.legs[k.legs.length - 1].endedAt);
  }
  const ready = (t: Task) => !(t.after ?? []).some((id) => { const d = taskById(id); return d && d.status !== "done"; });
  const queue = state.tasks.filter((t) => t.status === "queued" && !t.parentId && ready(t)).sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt);
  for (const t of queue) {
    if (waitsOnKids(t)) continue;
    void startTask(t.id, t.legs.length > 0 && !t.legs[t.legs.length - 1].endedAt);
  }
}

const waitsOnKids = (t: Task) =>
  t.legs.length > 0 &&
  !t.legs[t.legs.length - 1].endedAt &&
  !t.inbox.length &&
  !t.pending?.length &&
  childrenOf(t.id).some((k) => k.status === "running" || k.status === "waiting" || (k.status === "queued" && k.legs.length > 0));

export function startScheduler() {
  if (!inTauri) return;
  for (const t of state.tasks) if (t.status === "running" && !runs.get(t.id)) updateTask(t.id, (x) => requeue(x));
  for (const t of state.tasks) if (t.status === "done" && t.plan.some((s) => s.state === "now" || s.state === "todo")) updateTask(t.id, (x) => (x.plan = closePlan(x.plan)));
  setTimeout(() => void sweepLanded(), 20_000);
  setInterval(() => void sweepLanded(), 10 * 60_000);
  setTimeout(() => void watchPrs(), 40_000);
  setInterval(() => void watchPrs(), 3 * 60_000);
  setInterval(() => {
    const slept = sleptSinceLastLook();
    if (slept) {
      logInfo("task", `the Mac slept ${Math.round(slept / 60_000)} min: watchdogs move on by that`);
      sleptFor(slept);
    }
    stopStalledCommands();
  }, 10_000);
  createRoot(() => {
    createEffect(
      on(
        () => state.tasks.map((t) => t.status).join(),
        () => queueMicrotask(schedule),
      ),
    );
  });
}

export async function rawStats(agent: string): Promise<TokenStats> {
  try {
    const s = await request(agent, { type: "get_session_stats" }, 8000);
    noteCtx(agent, s);
    return { input: s?.tokens?.input ?? 0, output: s?.tokens?.output ?? 0, cacheRead: s?.tokens?.cacheRead ?? 0, cacheWrite: s?.tokens?.cacheWrite ?? 0 };
  } catch {
    return zero();
  }
}

export async function forkAt(agent: string, text: string): Promise<boolean> {
  try {
    const r = await request(agent, { type: "get_fork_messages" }, 8000);
    const list: { entryId: string; text: string }[] = r?.messages ?? [];
    const key = text.trim();
    for (let i = list.length - 1; i >= 0; i--) {
      const m = list[i].text.trim();
      if (m === key || m.includes(key) || (m.length > 20 && key.includes(m))) {
        await request(agent, { type: "fork", entryId: list[i].entryId }, 15_000);
        return true;
      }
    }
  } catch {
  }
  return false;
}

export async function editTurn(id: string, entryId: string, text: string) {
  { const r = far(id, "editTurn", [id, entryId, text]); if (r) return r as never; }
  const t = taskById(id);
  if (!t) return;
  const at = t.entries.findIndex((e) => e.id === entryId);
  const old = t.entries[at];
  if (at < 0 || old.kind !== "user") return;
  clearExtensionUi(id);
  const first = !t.entries.slice(0, at).some((e) => e.kind === "user");
  const agent = agentOf(id);
  const run = runs.get(id);
  if (isAlive(agent) && run?.streaming) {
    try {
      await request(agent, { type: "abort" }, 8000);
    } catch {
    }
  }
  setState("decisions", (list) => list.filter((d) => d.taskId !== id));
  updateTask(id, (x) => {
    x.entries = x.entries.slice(0, at);
    if (first) {
      x.ask = text;
    }
    push(x, { kind: "user", text });
    x.status = "running";
    x.finishedAt = undefined;
    x.error = undefined;
    x.now = "다시 하는 중";
    x.unread = false;
  });
  const fresh = taskById(id)!;
  const from = first ? t.ask : old.text;
  const message = first ? taskPrompt(fresh) : text;
  if (isAlive(agent) && runs.get(id)) {
    try {
      await forkAt(agent, from);
      const r = runs.get(id);
      if (r) r.stats = await rawStats(agent);
      await request(agent, { type: "prompt", message });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    }
    return;
  }
  await startTask(id, true, { from, message });
}

export const togglePin = (id: string) => void (far(id, "togglePin", [id]) ?? updateTask(id, (t) => (t.pinned = !t.pinned)));
export function markRead(id: string) {
  if (hostOfTask(id)) return markFarRead(id);
  updateTask(id, (x) => (x.unread = false));
}
export function readLine(id: string) {
  const t = taskById(id);
  if (!t) return;
  const head = lineHead(t).id;
  for (const x of allTasks()) if (x.unread && x.createdAt <= t.createdAt && (x.id === id || (listed(x) && lineHead(x).id === head))) markRead(x.id);
}
export function lineDown(id: string): string[] {
  const head = taskById(id);
  if (!head) return [];
  const out = [id];
  const seen = new Set(out);
  for (let i = 0; i < out.length; i++) {
    const up = out[i];
    for (const x of state.tasks)
      if (!seen.has(x.id) && !x.parentId && (x.follows === up || x.group === up) && x.space === head.space && x.project === head.project) {
        seen.add(x.id);
        out.push(x.id);
      }
  }
  return out;
}
export function archiveTask(id: string, on = true, o: { quiet?: boolean } = {}) {
  { const r = far(id, "archiveTask", [id, on]); if (r) return r as never; }
  const ids = lineDown(id);
  batch(() => {
    for (const x of ids)
      updateTask(x, (t) => {
        t.archived = on;
        if (on) t.pinned = false;
      });
  });
  if (on && !o.quiet) toast(ids.length > 1 ? tr("작업 {n}개를 보관했어요", { n: ids.length }) : tr("보관했어요"), "info", { label: tr("되돌리기"), run: () => archiveTask(id, false) });
}
export function renameTask(id: string, title: string) {
  { const r = far(id, "renameTask", [id, title]); if (r) return r as never; }
  const v = title.trim().slice(0, 80);
  if (v) updateTask(id, (t) => (t.title = v));
}
export function duplicateTask(id: string): string | undefined | Promise<string | undefined> {
  { const r = far(id, "duplicateTask", [id]); if (r) return r.then((n) => (typeof n === "string" ? n : undefined)); }
  const t = taskById(id);
  if (!t) return;
  const n = createTask({ space: t.space, title: `${t.title} (복제)`, topic: t.topic, ask: t.ask, cwd: homeDir(t), priority: t.priority, weight: t.weight, accountId: t.accountId, ...(t.from ? { from: t.from } : {}), ...(t.agent ? { agent: t.agent } : {}) });
  updateTask(n, (x) => {
    x.model = t.model;
    x.thinking = t.thinking;
    x.permission = t.permission;
  });
  return n;
}
export function transcriptMarkdown(id: string): string {
  const t = taskById(id);
  if (!t) return "";
  const out = [`# ${t.title}`, ""];
  for (const e of t.entries) {
    if (e.kind === "user") out.push(`**나:** ${e.text}`, "");
    else if (e.kind === "text") out.push(e.text, "");
    else if (e.kind === "tool") out.push(`- \`${e.tool.name}\` ${e.tool.target ?? ""}`);
    else if (e.kind === "error") out.push(`> 오류: ${e.text}`, "");
  }
  return out.join("\n");
}
