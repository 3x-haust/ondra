import { androidSdkGet, androidSdkStatus, bridgeReply, onEvent, pathsExist } from "../lib/native";
import { homeDir, isAgentChat, projectById, state, taskById } from "../state/store";
import type { Memory, MemoryKind, Task } from "../state/types";
import { addMemory, chatMemories, isLive, KINDS, kindLabel, kindOf, markUsed, memorySearchTerms, pathMatches, recall, retireMemory, userOwned } from "./memory";
import { searchJournal } from "./journal";
import { memoriesFor } from "./prompts";
import { expand } from "./rpc";
import { prepareQuery } from "./vectors";
import { pushNote } from "./tasks";
import { callerOf, jobLine, meaningText, readJob, sameSpace, searchJobs, tellJob, visibleJobs } from "./jobs";
import { textSimilarity } from "./vectors";

type Call = { op?: string; worker?: string; args?: Record<string, unknown> };
const KIND_IDS = new Set<string>(KINDS.map((k) => k.id));

const view = (m: Memory) => ({
  id: m.id,
  key: m.key,
  kind: kindLabel(kindOf(m)),
  text: m.text,
  where: m.scope === "project" ? `project ${m.project}` : m.scope === "global" ? "everywhere" : "this space",
  ...((m.seen ?? 1) > 1 ? { seen: m.seen } : {}),
  ...(userOwned(m) ? { by: "user" } : {}),
  ...(m.paths?.length ? { paths: m.paths } : {}),
  ...(m.cites?.length ? { cites: m.cites } : {}),
  ...(m.skill ? { skill: m.skill } : {}),
  date: new Date(m.updatedAt ?? m.createdAt).toISOString().slice(0, 10),
});

function pool(t: Task | undefined): Memory[] {
  return t ? memoriesFor(t.space, homeDir(t), t.reach) : [];
}

function mainPool(worker: string | undefined): Memory[] {
  const who = callerOf(worker);
  if (!who?.chat) return [];
  if (!who.project || isAgentChat(who.chat)) return chatMemories(who.space);
  const folder = projectById(who.project, who.space)?.folder;
  return folder ? chatMemories(who.space, folder) : [];
}

async function dropStale(list: Memory[], retire: boolean): Promise<Memory[]> {
  const cited = list.filter((m) => m.cites?.length);
  if (!cited.length) return list;
  const all = [...new Set(cited.flatMap((m) => m.cites!))];
  const ok = await pathsExist(all.map((p) => expand(p)));
  const exists = new Map(all.map((p, i) => [p, ok[i]]));
  const stale = new Set(cited.filter((m) => m.cites!.every((p) => !exists.get(p))).map((m) => m.id));
  if (retire) for (const id of stale) retireMemory(id, undefined, "가리키던 코드가 사라졌어요");
  return list.filter((m) => !stale.has(m.id));
}

const words = (v: unknown, n: number, len = 32) => (Array.isArray(v) ? v.map(String).map((x) => x.trim()).filter((x) => x && x.length <= len).slice(0, n) : undefined);
const keyOf = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 64) || undefined : undefined);

const shown = new Map<string, Set<string>>();

export async function handle(c: Call): Promise<unknown> {
  const t = c.worker ? taskById(c.worker) : undefined;
  const a = c.args ?? {};
  if (c.op?.startsWith("job")) return jobOp(c.op, c.worker, a);
  if (c.op === "discord") return (await import("./discordHands")).discordHands(c.worker, a);
  if (c.op === "android_sdk") {
    if (a.get === "adb" || a.get === "emulator") await androidSdkGet(a.get);
    return androidSdkStatus(a.full === true);
  }
  if (c.op === "drawing") return (await import("./drawings")).drawingHands(a);
  if (c.op === "app") return (await import("./appActions")).appHands(c.worker, a);
  if (c.op === "services") {
    const space = t?.space ?? (c.worker?.startsWith("captain:") ? c.worker.slice(8).replace(/^sim\d*:/, "").split("~")[0] : undefined);
    if (!space || c.worker?.startsWith("captain:sim")) return { error: "only main or a job can reach its space's services" };
    return (await import("./services")).servicesHands(space, a);
  }
  if (c.op === "settings_read" || c.op === "settings_write") {
    if (!t && !c.worker?.startsWith("captain:")) return { error: "only main or a job can reach the settings" };
    const { readSettings, writeSettings } = await import("./appSettings");
    const space = t?.space ?? c.worker!.slice(8).split("~")[0];
    if (c.op === "settings_read") return { settings: await readSettings(space) };
    const changes = a.changes && typeof a.changes === "object" ? (a.changes as Record<string, unknown>) : null;
    return changes ? { results: await writeSettings(changes, space) } : { error: "changes is empty" };
  }
  if (!t && c.op?.startsWith("memory_") && c.op !== "memory_search") return c.op === "memory_paths" ? { rules: [] } : { error: "only a job can change memory" };
  switch (c.op) {
    case "memory_search": {
      const query = String(a.query ?? "").trim();
      if (!query) return { error: "query is empty" };
      const limit = Math.min(20, Math.max(1, Number(a.limit) || 8));
      const list = t ? pool(t) : mainPool(c.worker);
      if (!t && !list.length) return { results: [], total: 0 };
      const { text, ...phrases } = t ? { text: query } : memorySearchTerms(query);
      if (!text) return { error: "Include a search term along with the phrases to exclude." };
      await prepareQuery(text);
      const find = (skip?: Set<string>) => dropStale(recall(list, text, { max: limit, budget: t ? 6000 : Math.max(6000, limit * 450), links: !!t, anyAge: !t, skip, ...phrases }), !!t);
      const seen = new Set(Array.isArray(a.seen) ? a.seen.map(String) : []);
      const fresh = await find(seen);
      const hits = fresh.length || !seen.size ? fresh : await find();
      if (!t) return { results: hits.map(view), total: list.length };
      markUsed(hits.map((m) => m.id));
      const journal = (state.journal ?? []).filter((j) => j.space === t.space && j.taskId !== t.id);
      const jobs = searchJournal(journal, query, 3).map((j) => ({
        job: j.title,
        date: new Date(j.at).toISOString().slice(0, 10),
        outcome: j.outcome,
        text: j.text.slice(0, 500),
      }));
      return { results: hits.map(view), past_jobs: jobs.length ? jobs : undefined, total: list.length };
    }
    case "memory_save": {
      const text = String(a.text ?? "").trim();
      if (!text || text.length > 600) return { error: "text must be 1–600 characters" };
      const scope = a.scope === "global" || a.scope === "space" ? "space" : "project";
      let refused = "";
      const root = t ? expand(homeDir(t)) : "";
      const cites = words(a.cites, 6, 400)?.map((p) => (p.startsWith("/") || p.startsWith("~") || !root ? p : `${root}/${p.replace(/^\.\//, "")}`));
      if (cites?.length) {
        const ok = await pathsExist(cites.map((p) => expand(p)));
        if (!ok.some(Boolean)) return { error: "none of the cited files exist — check the code first" };
      }
      const id = addMemory(text, scope, {
        space: t!.space,
        project: scope === "project" ? homeDir(t!) : undefined,
        kind: KIND_IDS.has(String(a.kind)) ? (a.kind as MemoryKind) : undefined,
        importance: typeof a.importance === "number" ? Math.min(5, Math.max(1, Math.round(a.importance))) : undefined,
        replaces: typeof a.replaces === "string" ? a.replaces : undefined,
        key: keyOf(a.key),
        paths: words(a.paths, 8, 120),
        cites,
        about: words(a.about, 3),
        keys: words(a.keys, 8),
        taskId: t?.id,
        by: "agent",
        quiet: true,
        onRefuse: (why) => (refused = why),
      });
      if (id && t) pushNote(t.id, `메모리에 저장 · ${text.slice(0, 120)}`);
      return id ? { saved: id, ...(refused ? { note: refused } : {}) } : { error: refused || "nothing saved" };
    }
    case "memory_forget": {
      const id = String(a.id ?? "");
      const m = state.memory.find((x) => x.id === id && isLive(x));
      if (!m) return { error: "no such memory" };
      if (!pool(t).includes(m)) return { error: "not this job's memory" };
      if (userOwned(m)) return { error: "that is the user's own memory; tell the user instead" };
      retireMemory(id, undefined, String(a.why ?? "일하다 틀린 걸 알았어요").slice(0, 200));
      return { retired: id };
    }
    case "memory_paths": {
      const file = String(a.path ?? "").trim();
      if (!file || !t) return { rules: [] };
      const root = expand(homeDir(t));
      const abs = file.startsWith("/") ? file : `${root}/${file.replace(/^\.\//, "")}`;
      const seen = shown.get(t.id) ?? new Set<string>();
      shown.set(t.id, seen);
      const rules = pool(t).filter((m) => !seen.has(m.id) && pathMatches(m, abs, m.project ? expand(m.project) : root));
      for (const m of rules) seen.add(m.id);
      markUsed(rules.map((m) => m.id));
      return { rules: rules.map((m) => ({ id: m.id, text: m.text, paths: m.paths })) };
    }
  }
  return { error: `unknown op ${c.op}` };
}

async function jobOp(op: string, worker: string | undefined, a: Record<string, unknown>): Promise<unknown> {
  const who = callerOf(worker);
  if (!who) return { error: "only a job or main can look up jobs" };
  switch (op) {
    case "jobs_search": {
      const query = String(a.query ?? "").trim().slice(0, 300);
      const pool = query ? visibleJobs(who).sort((x, y) => (y.finishedAt ?? y.createdAt) - (x.finishedAt ?? x.createdAt)).slice(0, 300) : [];
      const sims = pool.length ? await textSimilarity(query, pool.map((j) => ({ id: `job:${j.id}`, text: meaningText(j) }))) : new Map<string, number>();
      const byJob = new Map([...sims].map(([k, v]) => [k.slice(4), v]));
      const r = searchJobs(who, query, { status: typeof a.status === "string" ? a.status : undefined, project: typeof a.project === "string" ? a.project : undefined, limit: Number(a.limit) || undefined, sims: byJob });
      if (r.error) return { error: r.error };
      return { lines: r.hits.map((j) => jobLine(j)), total: r.total };
    }
    case "job_read": {
      const j = taskById(String(a.id ?? ""));
      if (!j || !visibleJobs(who).includes(j)) return { error: `no job ${String(a.id ?? "")} in this space (find it with jobs_search)` };
      return { text: readJob(who, j, { messages: Number(a.messages) || undefined }) };
    }
    case "job_thread": {
      if (!who.task) return { error: "only a webhook job can open its own thread" };
      const { openJobThread } = await import("./discord");
      return openJobThread(who.task, typeof a.name === "string" ? a.name : "").catch((e) => ({ error: String(e) }));
    }
    case "job_tell": {
      const j = taskById(String(a.id ?? ""));
      if (j && !sameSpace(who, j)) return { error: "that job is in another space; it can't be messaged from here" };
      const r = tellJob(who, String(a.id ?? ""), String(a.message ?? ""), { now: a.now === true });
      return r.ok ? { result: r.line, id: r.taskId } : { error: r.line };
    }
  }
  return { error: `unknown op ${op}` };
}

let started = false;
export function startBridge() {
  if (started) return;
  started = true;
  void onEvent<{ id: number; call: Call }>("bridge:call", ({ id, call }) => {
    void handle(call)
      .catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
      .then((v) => bridgeReply(id, JSON.stringify(v ?? null)));
  });
}
