import { createSignal } from "solid-js";
import { expand } from "./rpc";
import { checksDir } from "./localChecks";
import { countSweep, offerRule, settleChecks, sortOld, sortRules, sweepLeft, unsorted, waitingCards } from "./ruleGuards";
import { oneShot } from "./aside";
import { readFences } from "./fences";
import { absorbNotes, findNotes } from "./absorb";
import { addMemory, forgotten, isLive, KINDS, kindLabel, kindOf, placeOf, retireMemory, sourcesOf, unionSources, userOwned } from "./memory";
import { inTauri, pathsExist, skillSave } from "../lib/native";
import { projectById, projectFor, setState, spaceById, state, taskById, uid, ownSpaces } from "../state/store";
import type { Memory, MemoryConflict, MemoryKind, SpaceId, Task } from "../state/types";
import { toast } from "../state/ui";
import { memorySentence, t as tr } from "../i18n";

const EVERY_MS = 6 * 60 * 60_000;
export const WINDOW = 30;
export const MIN_EVIDENCE = 3;
export const MIN_ANSWERS = 2;
const JOBS_BUDGET = 16_000;
const KIND_IDS = new Set<MemoryKind>(KINDS.map((k) => k.id));
const [running, setRunning] = createSignal(false);
export const tidying = running;
const WAIT_MS = inTauri ? 4 * 60_000 : 4_000;
const within = <T,>(p: Promise<T>, ms = WAIT_MS) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), ms))]);

const learnable = (t: Task, seen: Set<string>, cursor: number) =>
  t.status === "done" && !t.parentId && !t.answer && (t.finishedAt ?? 0) > cursor && !seen.has(t.id) && !state.memory.some((m) => m.taskId === t.id) && (t.summary ?? "").trim().length > 40;

const SIGNAL = /^(같은 실패 반복|같은 검사 반복|검색 멈춤|기다림 멈춤|재시도 |연결이 끊겼어요|컨텍스트 압축 중|확인 필요 · |모델 변경 →)/;
const took = (ms: number) => (ms < 60_000 ? "<1m" : ms < 3_600_000 ? `${Math.round(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`);
const counted = (xs: string[], max: number) => {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c].slice(0, max).map(([x, n]) => (n > 1 ? `${x} ×${n}` : x));
};
const errorLine = (tail?: string) => {
  const lines = (tail ?? "").split("\n").map((l) => l.trim()).filter(Boolean).reverse();
  return (lines.find((l) => /error|fail|cannot|can't|not found|denied|refused|EADDRINUSE|ENOENT|exit code|실패|오류/i.test(l)) ?? lines[0] ?? "").slice(0, 160);
};
const home = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");

type JobLines = { id: string; head: string; lines: [string, string][] };

export function jobMaterial(t: Task, full: boolean): JobLines {
  const notes: string[] = [];
  const errors: string[] = [];
  const failed: { cmd: string; shell?: string }[] = [];
  for (const e of t.entries ?? []) {
    if (e.kind === "note" && SIGNAL.test(e.text)) notes.push(e.text.slice(0, 80));
    else if (e.kind === "error") errors.push(e.text);
    else if (e.kind === "tool" && e.tool.ok === false && !e.tool.stopped && (e.tool.kind === "bash" || e.tool.kind === "test")) failed.push({ cmd: e.tool.target.replace(/\s+/g, " ").trim().slice(0, 100), shell: e.tool.shellId });
  }
  const answered = (t.entries ?? [])
    .filter((e): e is Extract<typeof e, { kind: "user" }> => e.kind === "user" && /^".{4,300}" → .{1,120}$/s.test(e.text))
    .map((e) => e.text.replace(/\s+/g, " ").trim().slice(0, 240))
    .slice(-3);
  const tail = (id?: string) => (id ? (t.shells ?? []).find((s) => s.id === id)?.tail : undefined);
  const out = [...new Set(failed.map((f) => errorLine(tail(f.shell))).filter(Boolean))].slice(0, 2);
  const err = (t.error ?? errors[errors.length - 1] ?? "").split("\n").find((l) => l.trim())?.trim().slice(0, 200) ?? "";
  const kids = state.tasks
    .filter((c) => c.parentId === t.id && c.status === "failed")
    .map((c) => `${c.title}${c.error ? ` — ${c.error.split("\n")[0]}` : ""}`.slice(0, 140))
    .slice(0, 2);
  const folder = projectById(t.project, t.space)?.folder ?? t.cwd ?? "";
  const ms = (t.finishedAt ?? 0) - (t.startedAt ?? t.createdAt ?? t.finishedAt ?? 0);
  const lines: [string, string][] = (
    [
      ["Asked", t.ask.replace(/\s+/g, " ").trim().slice(0, full ? 400 : 160)],
      ["Result", (t.summary ?? "").trim().slice(0, full ? 900 : 200)],
      ["Answered", answered.join(" · ")],
      ["Notes", counted(notes, 5).join(" · ")],
      ["Failed", counted(failed.map((f) => f.cmd), 4).join(" · ")],
      ["Output", out.join(" · ")],
      ["Error", err],
      ["Subtask failed", kids.join(" · ")],
    ] as [string, string][]
  ).filter(([, v]) => v);
  return { id: t.id, head: `## job ${t.id} · ${home(folder)} · ${t.status}${ms > 0 ? ` · took ${took(ms)}` : ""}`, lines };
}

const flat = (s: string) => s.replace(/[`"'“”‘’]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
export function grounded(quote: unknown, mats: JobLines[]): boolean {
  if (typeof quote !== "string") return false;
  const q = flat(quote.replace(/^\s*(asked|result|answered|notes|failed|output|error|subtask failed)\s*:\s*/i, ""));
  if (q.length < 5 || q.length > 300) return false;
  return mats.some((m) => m.lines.some(([, v]) => flat(v).includes(q)));
}

export function jobsShown(recent: Task[], fresh: Set<string>, learn: Set<string>) {
  const mats = new Map<string, JobLines>();
  const text = new Map<string, string>();
  let used = 0;
  for (const t of [...recent.filter((x) => fresh.has(x.id)), ...recent.filter((x) => !fresh.has(x.id))]) {
    const m = jobMaterial(t, learn.has(t.id));
    const tag = learn.has(t.id) ? " [new, learn]" : fresh.has(t.id) ? " [new]" : "";
    const s = [`${m.head}${tag}`, ...m.lines.map(([k, v]) => `${k}: ${v}`)].join("\n");
    if (used + s.length > JOBS_BUDGET && !learn.has(t.id)) continue;
    used += s.length;
    mats.set(t.id, m);
    text.set(t.id, s);
  }
  const shown = recent.filter((t) => mats.has(t.id));
  return { shown, mats, text: shown.map((t) => text.get(t.id)!) };
}

export function tidyPrompt(space: SpaceId, list: Memory[], jobs: string[], learn: boolean, patterns: boolean, answers = false): string {
  const lines = list.map((m) => `- [${m.id}] (${kindOf(m)}${userOwned(m) ? ", user's own" : ""}${m.scope === "project" ? `, project ${m.project}` : m.scope === "global" ? ", everywhere" : ""}) ${m.text}${m.keys?.length ? `  {keys: ${m.keys.join(", ")}}` : ""}`);
  return [
    `You keep the long-term memory of a coding agent for the space "${spaceById(space)?.label ?? space}". Tidy it. Be conservative: when unsure, change nothing.`,
    "",
    "Do these:",
    "1. merge: pieces that say the same thing → keep one (prefer the user's own), drop the others, optionally a better merged text (one short sentence, in the language the pieces are in). Never reword a user's own piece. Two of the user's own that say the same thing in other words: still list one in drop (both stay; it counts as said again).",
    "2. retire: when two pieces contradict, the older one (the newer replaces it). Never retire a user's own piece: when a piece that is not the user's own contradicts one that is, put the pair in conflict instead; the user's own stays and the other goes.",
    "3. keys: for EVERY piece without {keys}, 4–8 related search words a future task might use for it: synonyms, Korean and English forms, the general topic (e.g. 'iOS 빌드 실패' → 'Xcode, 시뮬레이터, build error, 캐시, 빌드 오류'). Short words only.",
    "4. about: for each piece, 0–3 named things it is about (tools, services, libraries, products, projects), in their usual spelling (e.g. 'Supabase', 'Next.js', 'GitHub').",
    "5. kind: fix a wrong kind (rule, preference, decision, fact, procedure, lesson).",
    ...(learn
      ? [
          "6. learn: from the jobs marked [learn], 0–2 pieces each that a FUTURE job in this space would need and could not guess: a project fact, a working procedure, a pitfall that cost time, a decision. Skip what is obvious, one-off, or already in memory. Most jobs teach nothing — that's fine.",
        ]
      : []),
    ...(patterns
      ? [
          `7. patterns: a lesson or procedure that recurs across at least ${MIN_EVIDENCE} different jobs below (the same failure, the same fix, the same slow or repeated step, the same setup), with at least one job marked [new]. One piece per pattern, citing every job it shows in. Read the Notes, Failed, Output and Error lines and how long jobs took, not only the results. E.g. "이 프로젝트 dev 서버는 3217 포트를 써요 — 이미 떠 있으면 다시 띄우지 말고 curl로 확인해요", "acme는 pnpm test 전에 pnpm build가 필요해요". Skip what memory already says. Usually there is none.`,
        ]
      : []),
    ...(answers
      ? [
          `8. answers: a question jobs asked the user (the Answered lines, \`"question" → answer\`) that the user answered the same way in at least ${MIN_ANSWERS} different jobs below, with at least one job marked [new]. One decision piece per such question, so future jobs do it without asking: when the situation comes up, what to do (e.g. "배포 전 확인을 물으면 사용자는 항상 '스테이징 먼저'를 골라요 — 묻지 않고 스테이징에 먼저 올려요"). Skip questions about merging, a PR or discarding a job's branch (Ondra keeps those itself), answers that differ between jobs, and choices about one job's own content (a name, a wording). Usually there is none.`,
        ]
      : []),
    ...(learn || patterns || answers
      ? [
          "",
          `Each ${[learn && "learn", patterns && "pattern", answers && "answers"].filter(Boolean).join(" or ")} piece: ${memorySentence()}, no temp paths, ids or localhost URLs. "quote": a short phrase (under 120 characters) copied exactly from a line of a cited job below, without its label; a piece whose quote is not there is thrown away. If it contradicts a user's own piece, set "against" to that piece's id (it is not saved: the user's own stays).`,
        ]
      : []),
    "",
    `Reply with only a fenced block (omit empty fields):\n\`\`\`tidy\n{${[
      '"merge":[{"keep":"id","drop":["id"],"text":"..."}]',
      '"retire":[{"id":"older","by":"newer"}]',
      '"conflict":[{"mine":"user\'s own id","new":"other id"}]',
      '"keys":{"id":["..."]}',
      '"about":{"id":["..."]}',
      '"kind":{"id":"rule"}',
      ...(learn ? ['"learn":[{"job":"id","quote":"...","text":"...","kind":"lesson","project":true}]'] : []),
      ...(patterns ? ['"patterns":[{"jobs":["id","id","id"],"quote":"...","text":"...","kind":"procedure","project":true}]'] : []),
      ...(answers ? ['"answers":[{"jobs":["id","id"],"quote":"...","text":"...","project":true}]'] : []),
    ].join(",")}}\n\`\`\``,
    "",
    "# Memory pieces",
    ...(lines.length ? lines : ["(none)"]),
    ...(jobs.length ? ["", `# Finished jobs, newest first${patterns ? " ([new] = not read before)" : ""}`, ...jobs] : []),
  ].join("\n");
}

type Filed = { job?: string; jobs?: string[]; quote?: string; text?: string; kind?: string; project?: boolean; against?: string };
export type Plan = {
  merge?: { keep?: string; drop?: string[]; text?: string }[];
  retire?: { id?: string; by?: string }[];
  conflict?: { mine?: string; new?: string }[];
  keys?: Record<string, string[]>;
  about?: Record<string, string[]>;
  kind?: Record<string, string>;
  learn?: Filed[];
  patterns?: Filed[];
  answers?: Filed[];
};

export type Seen = { space: SpaceId; shown: Task[]; mats: Map<string, JobLines>; fresh: Set<string>; learn: Set<string> };

const words = (v: unknown, max: number, len: number) =>
  (Array.isArray(v) ? v : [])
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.trim())
    .filter((x) => x && x.length <= len)
    .slice(0, max);

const keepConflicts = (l: MemoryConflict[]) => [...l.filter((c) => !c.done), ...l.filter((c) => c.done).slice(-40)];
const recordConflict = (space: SpaceId, c: Omit<MemoryConflict, "id" | "at" | "space">, at = Date.now()) =>
  setState("memoryConflicts", (l) => keepConflicts([...(l ?? []), { id: uid("c"), at, space, ...c, done: "mine" }]));
const askedBefore = (mine: string, text: string) => (state.memoryConflicts ?? []).some((c) => c.mine === mine && !!c.text && flat(c.text) === flat(text) && c.done !== "new");

export function applyPlan(plan: Plan, list: Memory[], seen: Seen) {
  const mine = new Map(list.map((m) => [m.id, m]));
  const live = (id?: string) => (id && typeof id === "string" ? mine.get(id) : undefined);
  const n = { merged: 0, retired: 0, learned: 0, keyed: 0, held: 0, dropped: 0 };
  const now = Date.now();
  const conflicts = () => state.memoryConflicts ?? [];
  const ask = (c: Omit<MemoryConflict, "id" | "at" | "space">) => {
    recordConflict(seen.space, c, now);
    n.held++;
  };
  const hold = (user: Memory, other: Memory) => {
    if (!userOwned(user) || userOwned(other) || other.invalidAt || user.invalidAt) return;
    if (conflicts().some((c) => c.mine === user.id && c.theirs === other.id)) return;
    retireMemory(other.id, undefined, "내 메모리와 달라서 내렸어요");
    ask({ mine: user.id, theirs: other.id });
  };
  for (const g of plan.merge ?? []) {
    const keep = live(g.keep);
    if (!keep) continue;
    for (const id of g.drop ?? []) {
      const d = live(id);
      if (!d || d.id === keep.id || d.invalidAt) continue;
      if (userOwned(d)) {
        if (d.echoOf === keep.id) continue;
        setState("memory", (m) => m.id === d.id, { echoOf: keep.id });
        if (!d.from) setState("memory", (m) => m.id === keep.id, (m) => ({ seen: (m.seen ?? 1) + 1, updatedAt: Math.max(now, m.updatedAt ?? 0) }));
        continue;
      }
      retireMemory(d.id, keep.id, "같은 기억과 합쳤어요");
      setState("memory", (m) => m.id === keep.id, (m) => {
        const sources = unionSources(m, d);
        return { seen: (m.seen ?? 1) + (d.seen ?? 1), updatedAt: Math.max(now, m.updatedAt ?? 0), ...(sources.length ? { sources } : {}) };
      });
      n.merged++;
    }
    const text = typeof g.text === "string" ? g.text.trim() : "";
    if (text && text.length <= 300 && text !== keep.text && !userOwned(keep)) setState("memory", (m) => m.id === keep.id, { text, updatedAt: now });
  }
  for (const r of plan.retire ?? []) {
    const old = live(r.id), by = live(r.by);
    if (!old || !by || old.invalidAt || old.id === by.id) continue;
    if (userOwned(old)) {
      hold(old, by);
      continue;
    }
    if (old.createdAt > by.createdAt) continue;
    retireMemory(old.id, by.id, "새 기억과 달라서 내렸어요");
    n.retired++;
  }
  for (const c of plan.conflict ?? []) {
    const user = live(c.mine), other = live(c.new);
    if (user && other && user.id !== other.id) hold(user, other);
  }
  for (const [id, v] of Object.entries(plan.keys ?? {})) {
    const k = words(v, 8, 24);
    if (live(id) && k.length) setState("memory", (m) => m.id === id, { keys: k }), n.keyed++;
  }
  for (const [id, v] of Object.entries(plan.about ?? {})) {
    const a = words(v, 3, 32);
    if (live(id)) setState("memory", (m) => m.id === id, { about: a.length ? a : undefined });
  }
  for (const [id, k] of Object.entries(plan.kind ?? {})) if (live(id) && KIND_IDS.has(k as MemoryKind)) setState("memory", (m) => m.id === id, { kind: k as MemoryKind });

  const file = (p: Filed, jobs: Task[]) => {
    const text = typeof p.text === "string" ? p.text.trim() : "";
    if (!text || text.length > 300) return;
    if (!grounded(p.quote, jobs.map((j) => seen.mats.get(j.id)!))) {
      n.dropped++;
      return;
    }
    const folders = new Set(jobs.map((j) => projectById(j.project, j.space)?.folder));
    const folder = folders.size === 1 ? [...folders][0] : undefined;
    const scope = p.project && folder ? "project" : "space";
    const kind = KIND_IDS.has(p.kind as MemoryKind) ? (p.kind as MemoryKind) : undefined;
    const sources = jobs.map((j) => j.id);
    const against = live(p.against);
    if (against && userOwned(against) && !against.invalidAt) {
      if (!askedBefore(against.id, text)) ask({ mine: against.id, text, kind, scope, project: scope === "project" ? folder : undefined, sources });
      return;
    }
    const before = state.memory.length;
    const id = addMemory(text, scope, {
      space: seen.space,
      project: folder,
      source: "ondra",
      kind,
      importance: 3,
      taskId: jobs[0].id,
      sources,
      by: "agent",
      quiet: true,
      replaces: against && !against.invalidAt ? against.id : undefined,
    });
    if (state.memory.length > before) n.learned++;
    if (against && id && state.memory.find((m) => m.id === against.id)?.invalidAt) n.retired++;
    if (id) for (const j of jobs) setState("journal", (e) => e.taskId === j.id, (e) => ({ learned: [...new Set([...(e.learned ?? []), id])] }));
  };
  const byId = new Map(seen.shown.map((t) => [t.id, t]));
  for (const l of plan.learn ?? []) {
    const job = typeof l.job === "string" ? byId.get(l.job) : undefined;
    if (job && seen.learn.has(job.id)) file(l, [job]);
  }
  for (const p of plan.patterns ?? []) {
    const ids = [...new Set([...(Array.isArray(p.jobs) ? p.jobs : []), ...(p.job ? [p.job] : [])])].filter((id): id is string => typeof id === "string" && byId.has(id));
    if (ids.length < MIN_EVIDENCE || !ids.some((id) => seen.fresh.has(id))) {
      n.dropped++;
      continue;
    }
    file(p, ids.map((id) => byId.get(id)!).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)));
  }
  for (const p of plan.answers ?? []) {
    const ids = [...new Set(Array.isArray(p.jobs) ? p.jobs : [])].filter((id): id is string => typeof id === "string" && byId.has(id));
    const answeredIn = (id: string) => (seen.mats.get(id)?.lines ?? []).filter(([k]) => k === "Answered");
    if (ids.length < MIN_ANSWERS || !ids.some((id) => seen.fresh.has(id)) || !grounded(p.quote, ids.map((id) => ({ id, head: "", lines: answeredIn(id) })))) {
      n.dropped++;
      continue;
    }
    file({ ...p, kind: "decision" }, ids.map((id) => byId.get(id)!).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0)));
  }
  return n;
}

function settleOpen() {
  const open = (state.memoryConflicts ?? []).filter((c) => !c.done);
  if (!open.length) return;
  for (const c of open) if (c.theirs) setState("memory", (m) => m.id === c.theirs, { why: "내 메모리와 달라서 내렸어요" });
  setState("memoryConflicts", (l) => keepConflicts((l ?? []).map((c) => (c.done ? c : { ...c, done: "mine" as const }))));
}

export async function tidyMemory(force = false, only?: SpaceId) {
  if (running() || !state.settings.learn) return;
  const last = state.memoryTidy;
  if (!force && last && Date.now() - last.at < EVERY_MS) return;
  const seen = new Set(last?.tasks ?? []);
  const cursor = last?.cursor ?? 0;
  let reached = cursor;
  setRunning(true);
  const total = { merged: 0, retired: 0, learned: 0, keyed: 0, held: 0, skills: 0 };
  const touched: string[] = [];
  let failed = 0;
  try {
    const notes = only ? (await findNotes()).filter((n) => n.space === only) : undefined;
    if (!notes || notes.length) await absorbNotes(notes).catch(() => 0);
    const mine = (m: Memory) => !only || placeOf(m) === only;
    for (const m of state.memory.filter((x) => isLive(x) && mine(x) && forgotten(x))) {
      retireMemory(m.id, undefined, "오래 안 써서 흐려졌어요");
      total.retired++;
    }
    const cited = state.memory.filter((x) => isLive(x) && mine(x) && x.cites?.length);
    if (cited.length) {
      const all = [...new Set(cited.flatMap((x) => x.cites!))];
      const ok = await pathsExist(all.map((p) => expand(p)));
      const exists = new Map(all.map((p, i) => [p, ok[i]]));
      for (const m of cited)
        if (m.cites!.every((p) => !exists.get(p))) {
          retireMemory(m.id, undefined, "가리키던 코드가 사라졌어요");
          total.retired++;
        }
    }
    for (const sp of ownSpaces().filter((s) => !only || s.id === only)) {
      const list = state.memory.filter((m) => isLive(m) && m.scope !== "global" && placeOf(m) === sp.id).slice(-160);
      const recent = state.tasks
        .filter((t) => t.space === sp.id && !t.parentId && !t.answer && t.finishedAt && (t.status === "done" || t.status === "failed"))
        .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
        .slice(0, WINDOW);
      const fresh = recent.filter((t) => (t.finishedAt ?? 0) > cursor && !seen.has(t.id));
      const learn = new Set(fresh.filter((t) => learnable(t, seen, cursor)).slice(0, 6).map((t) => t.id));
      const patterns = fresh.length > 0 && recent.length >= MIN_EVIDENCE;
      const answered = (t: Task) => (t.entries ?? []).some((e) => e.kind === "user" && /^".{4,300}" → /s.test(e.text));
      const answers = fresh.some(answered) && recent.filter(answered).length >= MIN_ANSWERS;
      const needs = learn.size || patterns || answers || list.some((m) => !m.keys?.length) || (force && list.length > 1);
      if (!needs) continue;
      const freshIds = new Set(fresh.map((t) => t.id));
      const given = jobsShown(patterns || answers ? recent : recent.filter((t) => learn.has(t.id)), freshIds, learn);
      try {
        const raw = await within(oneShot(sp.id, sp.folder, tidyPrompt(sp.id, list, given.text, learn.size > 0, patterns, answers)));
        const plan = (readFences(raw, "tidy").items[0] ?? {}) as Plan;
        const n = applyPlan(plan, list, { space: sp.id, shown: given.shown, mats: given.mats, fresh: freshIds, learn });
        for (const k of Object.keys(total) as (keyof typeof total)[]) if (k in n) total[k] += n[k as keyof typeof n];
        touched.push(...fresh.map((t) => t.id));
        for (const t of fresh) reached = Math.max(reached, t.finishedAt ?? 0);
      } catch {
        failed++;
      }
    }
    total.skills = await growSkills(only);
    const did = touched.length > 0 || Object.values(total).some(Boolean);
    if (!only || did) setState("memoryTidy", { at: only ? (last?.at ?? 0) : Date.now(), ...total, tasks: [...seen, ...touched].slice(-300), cursor: only ? cursor : reached });
    if (force && failed) toast(tr("정리하지 못했어요"), "bad", { label: tr("다시 시도"), run: () => void tidyMemory(true, only) });
    else if (force) {
      const parts = [total.skills && tr("스킬 {n}", { n: total.skills }), ...tidyParts(total)];
      toast(parts.length ? tr("메모리 정리 · {parts}", { parts: parts.filter(Boolean).join(" · ") }) : tr("정리할 메모리가 없어요"));
    }
  } finally {
    setRunning(false);
  }
}

function canGrow(m: Memory, linked: Memory[]): boolean {
  const name = (m.key ?? "").replace(/[^a-z0-9-]/g, "");
  return name.length >= 3 && (m.text.length >= 300 || linked.length >= 2);
}

async function growSkills(only?: SpaceId): Promise<number> {
  let made = 0;
  const taken = new Set(state.skills.map((s) => s.name));
  for (const m of state.memory.filter((x) => isLive(x) && x.scope !== "global" && (!only || placeOf(x) === only) && kindOf(x) === "procedure" && !x.skill && x.uses + (x.seen ?? 1) - 1 >= 3)) {
    const name = (m.key ?? "").replace(/[^a-z0-9-]/g, "").slice(0, 48);
    if (taken.has(name)) continue;
    const space = placeOf(m);
    const linked = (m.links ?? []).map((id) => state.memory.find((x) => x.id === id)).filter((x): x is Memory => !!x && isLive(x) && kindOf(x) === "procedure" && placeOf(x) === space);
    if (!canGrow(m, linked)) continue;
    const desc = m.text.split(/(?<=[.!?。]|요\.?)\s/)[0].replace(/\s+/g, " ").slice(0, 160);
    const text = [
      "---",
      `name: ${name}`,
      `description: ${desc}`,
      "---",
      "",
      `# ${desc}`,
      "",
      m.text,
      ...(linked.length ? ["", "## 함께 쓰는 것", ...linked.map((x) => `- ${x.text}`)] : []),
      ...(m.paths?.length ? ["", `파일: ${m.paths.join(", ")}`] : []),
      "",
    ].join("\n");
    try {
      const dir = await skillSave(name, text, false);
      setState("skills", (l) => [...l, { name, path: dir, description: desc, source: "ondra" as const, enabled: true, menu: false, ...(space ? { space } : {}) }]);
      setState("memory", (x) => x.id === m.id, { skill: name });
      taken.add(name);
      made++;
    } catch {
    }
  }
  return made;
}

const CHECK_RECENT_MS = 7 * 24 * 60 * 60_000;

export function checkReason(m: Memory, now = Date.now()): "rule" | "lesson" | undefined {
  if (!isLive(m) || m.checkTask || m.held || m.echoOf) return undefined;
  const k = kindOf(m);
  if (k === "rule" && userOwned(m) && m.hold && m.hold !== "none" && (m.hold === "guard" || m.holdProject)) return "rule";
  if (k === "lesson" && m.scope === "project" && m.project && now - (m.updatedAt ?? m.createdAt) < CHECK_RECENT_MS && sourcesOf(m).length >= MIN_EVIDENCE) return "lesson";
  return undefined;
}
export const wantsCheck = (m: Memory, now = Date.now()) => !!checkReason(m, now);
export const freshRule = (m: Memory, now = Date.now()) => !m.from && now - (m.updatedAt ?? m.createdAt) < CHECK_RECENT_MS;

const PLACES: Record<"repo" | "check" | "guard", string> = {
  repo: "It looks like everyone's (the repository).",
  check: "It looks like the user's own way, checked on finished work (a local check).",
  guard: "It looks like something the agent must not do (a guard that stops it before it runs).",
};

export const checkAsk = (rule: string, why: "rule" | "lesson" = "rule", jobs = 0, project = "", hold: "repo" | "check" | "guard" | undefined = undefined, memory = "") => {
  const id = memory ? `,"memory":"${memory}"` : "";
  return [
    why === "lesson"
      ? `The same trouble came up in ${jobs || MIN_EVIDENCE} different jobs in this project, and was written down as: "${rule}"`
      : `The user told their agent this rule: "${rule}"`,
    `Make it hold by itself so no one has to say it again. First decide whose rule it is and what can hold it.${hold ? ` ${PLACES[hold]} Change that only when reading the code shows it is wrong.` : ""}`,
    "- Everyone's: how this project's code, tests or product must behave, true for anyone who works on it or uses it. It goes into the repository, at the strongest place that works, in this order: the code's shape (delete the old way so the mistake can't be written), a type, a lint rule whose message names the fix (the project's linter config, or a small custom rule), a test, a step in the check or CI scripts the project already runs. Prose in AGENTS.md is the last resort, for what none of these can hold. Add one line to the rule list in AGENTS.md (or CLAUDE.md, whichever the repo has; make the list if there is none): the rule, then what holds it (the lint rule's name, the test file). It is a check, not a change anyone sees: once it is in and proven, send {\"type\":\"merge\",\"kind\":\"fix\"} with your done.",
    `- This user's own: their release or deploy steps, their tools and habits, what only they do in this project. Nothing goes into the repository (no file, no AGENTS.md line), since everyone else who clones it would be held to it: make it a local check on this Mac instead, a folder ${checksDir()}/<short-name>/ holding its script and a check.json {"rule":"…","project":"${project || "<the project folder>"}","run":"<the command, {dir} for the folder>","paths":["<repo-relative files it covers>"],"after":"<regex of a command it must run before>"${id}} (paths and after are optional; with neither it covers any code change). Later jobs in this project run it before they end. There is nothing to merge: just done.`,
    `- Something the agent must not do, visible in one command or edit before it runs: a guard on this Mac, a folder ${checksDir()}/<short-name>/ with guard.mjs, test.mjs and a check.json {"rule":"<the rule, one short sentence>","guard":{"tool":"bash|monitor"},"run":"node {dir}/guard.mjs","project":"${project}","blocks":"<a real thing it stops, one short plain line>","passes":"<a close, ordinary thing it lets through, one short plain line>"${id}} ("tool" is a regex of tool names: bash|monitor for commands, edit|write for files; "project":"" for every project; blocks and passes in the user's language). guard.mjs reads JSON on stdin {"cwd","tool","input":{"command" or "path"…}}. To stop the call it writes one line to stderr, in the user's language, saying what to do instead, and exits 2. Everything else exits 0, also when it can't tell (not a repository, unreadable input): stopping ordinary work is worse than missing a case. It runs before every such call, so: Node's own modules only, no network, done in well under a second. Read the real state when the rule depends on it (the branch of the repository the command runs in, following cd and git -C), not only the words of the command; words inside a quoted message are not commands.`,
    `  test.mjs builds what it needs in a temp folder, runs guard.mjs on at least 3 calls that break the rule and 5 ordinary ones close to them, and exits non-zero when one goes wrong. Run it as \`node ${checksDir()}/<short-name>/test.mjs\`; it must pass. Don't put "on" in check.json: Ondra shows the guard to the user and only their answer turns it on. Nothing to merge: just done.`,
    "- The check has to pass on the code as it is: fix the few places that break it. If many places break it, make it fail only on new ones (an allowlist of today's places, or a count that may only go down) and say how many are left.",
    "- Prove it: run it (and the project's own lint and tests) and show it passes, and that it fails on the mistake itself: the real place the user had to correct, put back for a moment, or a small bad example you don't keep.",
    "- A rule a machine can't check (taste, wording, how or when to ask, anything that needs judgement): change nothing and say why in one line with done.",
    "- A rule about how the agent talks to or works with the user (the language it answers in, its tone, when it asks) is the user's own preference that memory already holds, not this project's code: change nothing, even when this repository is the agent's own source, where a check would force one user's taste on everyone who uses it.",
    "- Leave the other folders in the checks folder alone.",
    "- Ondra started this by itself and the user doesn't know about it, so nobody is asked: no ask block. Decide yourself; when it isn't clear, change nothing and say why with done. What you couldn't check goes in unverified.",
  ].join("\n");
};

export async function growChecks(only?: SpaceId, now = Date.now()): Promise<number> {
  if (state.settings.ruleChecks === false) return 0;
  const busy = new Set(
    state.memory
      .filter((m) => m.checkTask)
      .map((m) => taskById(m.checkTask!))
      .filter((t) => t && t.status !== "done" && t.status !== "failed")
      .map((t) => t!.project ?? ""),
  );
  const wanted = state.memory.filter((x) => wantsCheck(x, now) && (!only || !placeOf(x) || placeOf(x) === only));
  for (const m of [...wanted.filter((x) => freshRule(x, now)), ...wanted.filter((x) => !freshRule(x, now)).sort(byWeight)]) {
    const space = placeOf(m) ?? only ?? ownSpaces()[0]?.id;
    if (!space) continue;
    const old = !freshRule(m, now);
    if (old && (sweepLeft("made", now) <= 0 || waitingCards() > 0 || busy.size > 0)) continue;
    const folder = m.holdProject ?? m.project;
    const project = folder ? projectFor(space, folder) : undefined;
    if ((folder && !project) || busy.has(project ?? "")) continue;
    if (old && m.hold !== "guard" && checkReason(m, now) === "rule") {
      if (m.offered) continue;
      offerRule(space, m, projectById(project, space)?.name);
    } else if (!(await makeCheck(m, space, now))) continue;
    if (old) countSweep("made", now);
    return 1;
  }
  return 0;
}

export async function makeCheck(m: Memory, at?: SpaceId, now = Date.now()): Promise<string | undefined> {
  const space = placeOf(m) ?? at ?? ownSpaces()[0]?.id;
  const reason = checkReason(m, now);
  const folder = m.holdProject ?? m.project;
  const project = space && folder ? projectFor(space, folder) : undefined;
  if (!space || !reason || (folder && !project)) return undefined;
  const { createTask } = await import("./tasks");
  const id = createTask({
    space,
    project,
    cwd: folder ?? spaceById(space).folder,
    title: tr("규칙을 자동 검사로 · {rule}", { rule: m.text.slice(0, 40) }),
    topic: tr("자동 검사"),
    ask: checkAsk(m.text, reason, sourcesOf(m).length, folder, m.hold === "none" ? undefined : m.hold, m.id),
    display: tr("같은 말을 또 하지 않게 이 규칙을 자동 검사로 만들어요: {rule}", { rule: m.text }),
    weight: "light",
    self: "check",
  });
  setState("memory", (x) => x.id === m.id, { checkTask: id });
  return id;
}

const byWeight = (a: Memory, b: Memory) => (b.seen ?? 1) - (a.seen ?? 1) || b.uses - a.uses || (b.importance ?? 3) - (a.importance ?? 3);

let ruleTimer: ReturnType<typeof setTimeout> | undefined;
const saidRules = new Set<string>();
export const RULE_WAIT_MS = 8_000;
export function ruleSaid(id: string | null | undefined) {
  const m = id ? state.memory.find((x) => x.id === id) : undefined;
  if (!m || !unsorted(m) || state.settings.ruleChecks === false) return;
  saidRules.add(m.id);
  clearTimeout(ruleTimer);
  ruleTimer = setTimeout(() => void holdSaid(), RULE_WAIT_MS);
}
export async function holdSaid() {
  const ids = [...saidRules];
  saidRules.clear();
  const list = state.memory.filter((m) => ids.includes(m.id) && unsorted(m));
  const first = ownSpaces()[0]?.id;
  for (const space of new Set(list.map((m) => placeOf(m) ?? first))) {
    if (!space) continue;
    await sortRules(space, list.filter((m) => (placeOf(m) ?? first) === space)).catch(() => 0);
    await growChecks(space);
  }
}

let sweeping = false;
export async function sweepRules() {
  if (sweeping || state.settings.ruleChecks === false || !state.settings.learn) return;
  sweeping = true;
  try {
    await settleChecks();
    const spaces = ownSpaces().map((s) => s.id);
    await sortOld(spaces);
    for (const s of spaces) if (await growChecks(s)) break;
  } finally {
    sweeping = false;
  }
}

export function startTidy() {
  settleOpen();
  const tick = () => {
    const busy = state.tasks.some((t) => t.status === "running") || state.captain.some((m) => m.pending);
    if (!busy && !document.hidden) void tidyMemory().then(sweepRules);
    else void settleChecks();
  };
  setTimeout(tick, 3 * 60_000);
  setInterval(tick, 10 * 60_000);
}

export const tidyParts = (x: { learned?: number; merged?: number; retired?: number; keyed?: number; held?: number }): string[] =>
  [
    x.learned && tr("새 메모리 {n}", { n: x.learned }),
    x.merged && tr("병합 {n}", { n: x.merged }),
    x.retired && tr("내림 {n}", { n: x.retired }),
    x.held && tr("내 것 유지 {n}", { n: x.held }),
    x.keyed && tr("관련어 {n}", { n: x.keyed }),
  ].filter((p): p is string => !!p);

export { kindLabel };
