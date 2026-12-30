import { fsDirs, fsMakeDir, ghPrChecks, ghRunList, ghPrList, ghPrMerge, ghPrReply, ghPrReview, ghPrView, ghRunLog, ghRunView, memoryFolder, revealPath, spaceEnv } from "../../lib/native";
import type { AppCall, AppPeer } from "../farApp";
import { lineOf } from "../../state/line";
import { instructionFiles } from "../../state/memoryBook";
import { addProject, ownSpaces, projectById, projectsIn, removeProject, renameProject, setState, spaceById, state, taskById, updateTask } from "../../state/store";
import type { Memory, ResultEntry, Routine } from "../../state/types";
import { absorbNotes, findNotes, notesPending } from "../absorb";
import { askBtw, btwList, clearSide, continueInSide, sendSide, stopSide } from "../aside";
import { isAutoPick } from "../../state/autoPick";
import { allSessions, continueSession, scan, sessionsIn, sources } from "../importer";
import { memoryHistory, restoreMemoryAt } from "../memgit";
import { addMemory, KINDS, removeMemory, restoreMemory, retireMemory, setMemory, updateMemory } from "../memory";
import { notesPath, readNotes } from "../notes";
import { pinResult, removeResults, restoreResults } from "../results";
import { checkPatch } from "../routinesPage";
import { removeRoutine, routineById, runRoutine, saveRoutine, snoozeAlarm } from "../routines";
import { mirrorPath, realPath, windowsHome } from "../farPaths";
import { engine, expand, tilde } from "../rpc";
import { refreshSuggestions } from "../suggest";
import { chooseAccount, gitEnv, pickSpaceModel } from "../tasks";
import { tidyMemory } from "../tidy";
import type { PullState } from "../pulls";

const bad = () => new Error("bad request");
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}
const text = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const own = (id: unknown): string => {
  need(typeof id === "string" && ownSpaces().some((s) => s.id === id));
  return id;
};
const ownProject = (id: unknown) => {
  const p = typeof id === "string" ? projectById(id) : undefined;
  need(p && !p.host);
  return p;
};
const ownMemory = (id: unknown) => {
  const m = state.memory.find((x) => x.id === id);
  need(m);
  return m.id;
};
const ownRoutine = (id: unknown): Routine => {
  const r = typeof id === "string" ? routineById(id) : undefined;
  need(r && ownSpaces().some((s) => s.id === r.space));
  return r;
};
const ownScope = (scope: unknown): string => {
  need(text(scope, 300));
  if (scope.startsWith("task:")) need(taskById(scope.slice(5)) && !taskById(scope.slice(5))!.host);
  else {
    need(scope.startsWith("main:"));
    const [space, project] = scope.slice(5).split("~");
    own(space);
    if (project && !project.startsWith("@")) ownProject(project);
  }
  return scope;
};
const jobHere = (id: unknown) => {
  const x = typeof id === "string" ? taskById(id) : undefined;
  need(x && !x.host);
  return x;
};
const envFor = async (space: unknown) => spaceEnv(spaceById(own(space)));
const prUrl = (url: unknown): string => {
  need(text(url, 500) && /^https:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/\d+/.test(url));
  return url;
};

const windows = (p: string) => /^[A-Za-z]:/.test(p);
const ofHere = (p: string) => (windowsHome(engine.info.home) ? (realPath(p, engine.info.home) ?? p) : p);
export function folderPath(path: string): string {
  const full = expand(ofHere(path || "~")).replace(/\\/g, "/");
  const drive = windows(full) ? full.slice(0, 2) : "";
  const parts: string[] = [];
  for (const p of full.slice(drive.length).split("/")) {
    if (!p || p === ".") continue;
    if (p === "..") parts.pop();
    else parts.push(p);
  }
  return `${drive}/${parts.join("/")}`;
}
async function dirs(path: string) {
  const at = folderPath(path);
  return { path: tilde(at), dirs: await fsDirs(at) };
}

export const workspaceCalls: Record<string, AppCall> = {
  dirs: (_p, path: string) => (need(text(path, 1000)), dirs(path)),
  makeDir: async (_p, path: string, name: string) => {
    need(text(path, 1000) && text(name, 120) && name.trim() && !/[\\/]/.test(name) && !/^\.+$/.test(name.trim()));
    const at = `${folderPath(path)}/${name.trim()}`;
    await fsMakeDir(at);
    return dirs(at);
  },
  addProject: (_p, space: string, folder: string) => {
    need(text(folder, 1000) && folder.trim());
    return addProject(own(space), folderPath(folder));
  },
  renameProject: (_p, id: string, name: string) => (need(text(name, 200)), renameProject(ownProject(id).id, name)),
  removeProject: (_p, id: string) => removeProject(ownProject(id).id),
  orderProjects: (_p, space: string, ids: string[]) => {
    own(space);
    need(Array.isArray(ids) && ids.length <= 2000 && ids.every((x) => text(x, 200)));
    const put = new Set(ids);
    setState("settings", "projectOrder", [...(state.settings.projectOrder ?? []).filter((x) => !put.has(x)), ...ids]);
  },
  fileJob: (_p, id: string, project: string) => {
    const x = taskById(id);
    const pr = ownProject(project);
    need(x && !x.host && x.space === pr.space);
    for (const j of lineOf(x)) updateTask(j.id, (y) => (y.project = pr.id));
  },

  pickAccount: (_p, space: string, account: string) => {
    const at = own(space);
    need(isAutoPick(account) || state.accounts.some((a) => a.id === account && a.space === at));
    setState("accountPick", (m) => ({ ...(m ?? {}), [at]: account }));
    if (state.modelPick?.[at]) setState("modelPick", at, undefined!);
  },
  pickModel: (_p, space: string, model: string, effort: string) => {
    const at = own(space);
    need(text(model, 200) && text(effort, 40));
    pickSpaceModel(at, chooseAccount(at, ""), model, effort);
  },

  removeResults: (_p, ids: string[]) => (need(Array.isArray(ids)), void removeResults(ids.map(String))),
  restoreResults: (_p, list: ResultEntry[]) => {
    need(Array.isArray(list) && list.length <= 500 && list.every((r) => r && text(r.id, 200) && text(r.title, 2000) && Array.isArray(r.answers)));
    for (const r of list) own(r.space);
    restoreResults(list);
  },
  pinResult: (_p, id: string, on: boolean) => pinResult(String(id), on === true),

  addMemory: (_p, words: string, scope: Memory["scope"], o: { space?: string; project?: string; kind?: Memory["kind"]; about?: string[] } = {}) => {
    need(text(words, 4000) && ["global", "space", "project"].includes(scope));
    need(o.kind === undefined || KINDS.some((k) => k.id === o.kind));
    return addMemory(words, scope, {
      quiet: true,
      ...(o.space ? { space: own(o.space) } : {}),
      ...(text(o.project, 1000) ? { project: ofHere(o.project) } : {}),
      ...(o.kind ? { kind: o.kind } : {}),
      ...(Array.isArray(o.about) ? { about: o.about.map(String).slice(0, 5) } : {}),
    });
  },
  removeMemory: (_p, id: string) => removeMemory(ownMemory(id)),
  updateMemory: (_p, id: string, words: string) => (need(text(words, 4000)), updateMemory(ownMemory(id), words)),
  setMemory: (_p, id: string, patch: Partial<Pick<Memory, "kind" | "pinned" | "importance" | "by" | "paths">>) => {
    need(patch && typeof patch === "object");
    const ok: typeof patch = {};
    if (patch.kind !== undefined) (need(KINDS.some((k) => k.id === patch.kind)), (ok.kind = patch.kind));
    if (patch.pinned !== undefined) ok.pinned = patch.pinned === true;
    if (patch.importance !== undefined) (need(Number.isInteger(patch.importance) && patch.importance >= 1 && patch.importance <= 5), (ok.importance = patch.importance));
    if (patch.by !== undefined) (need(patch.by === "user" || patch.by === "agent"), (ok.by = patch.by));
    if (patch.paths !== undefined) (need(Array.isArray(patch.paths) && patch.paths.length <= 50 && patch.paths.every((x) => text(x, 500))), (ok.paths = patch.paths));
    setMemory(ownMemory(id), ok);
  },
  retireMemory: (_p, id: string) => retireMemory(ownMemory(id)),
  restoreMemory: (_p, id: string) => restoreMemory(ownMemory(id)),
  tidyMemory: (_p, space: string) => void tidyMemory(true, own(space)).catch(() => {}),
  findNotes: async () => void (await findNotes()),
  absorbNotes: (_p, space: string) => {
    const at = own(space);
    void absorbNotes(notesPending().filter((n) => n.space === at)).catch(() => {});
  },
  memoryFiles: async (_p, space: string) => {
    const s = spaceById(own(space));
    const project: { project: string; files: string[] }[] = [];
    for (const x of projectsIn(s.id)) project.push({ project: x.folder, files: await instructionFiles(x.folder) });
    return { bySpace: [{ space: s.id, files: await instructionFiles(s.folder) }], byProject: project };
  },
  memoryHistory: () => memoryHistory(80),
  restoreMemoryAt: (_p, sha: string, space: string) => (need(text(sha, 64) && /^[0-9a-f]+$/.test(sha)), restoreMemoryAt(sha, own(space))),
  openMemory: async (_p, folder?: string) => {
    const dir = text(folder, 1000) && folder ? `${folderPath(folder)}/.ondra/memory` : await memoryFolder();
    if (dir) await revealPath(dir);
  },

  saveRoutine: (_p, id: string, patch: Partial<Routine>) => {
    const r = ownRoutine(id);
    need(patch && typeof patch === "object");
    saveRoutine(r.id, { ...checkPatch(r.space, !!r.alarm, patch), ...(patch.draft === false ? { draft: false } : {}) });
  },
  removeRoutine: (_p, id: string) => removeRoutine(ownRoutine(id).id),
  runRoutine: (_p, id: string) => runRoutine(ownRoutine(id).id, { manual: true }) ?? null,
  snoozeAlarm: (_p, id: string) => snoozeAlarm(ownRoutine(id).id),

  askBtw: (_p, scope: string, question: string, files: string[]) => {
    need(text(question, 100_000));
    const at = ownScope(scope);
    void askBtw(at, question, Array.isArray(files) ? files.map(String).slice(0, 20) : []);
    return btwList(at).slice(-1)[0]?.id;
  },
  sendSide: (_p, scope: string, words: string) => (need(text(words, 100_000)), void sendSide(ownScope(scope), words)),
  stopSide: (_p, scope: string) => stopSide(ownScope(scope)),
  clearSide: (_p, scope: string) => clearSide(ownScope(scope)),
  continueInSide: (_p, scope: string, question: string, answer: string) => (need(text(question, 100_000) && text(answer, 200_000)), continueInSide(ownScope(scope), question, answer)),
  suggest: (_p, space: string, project?: string) => refreshSuggestions(own(space), project ? ownProject(project).id : undefined),
  sessions: async (_p, space: string, project?: string) => {
    const at = own(space);
    if (!sources().length) await scan().catch(() => {});
    return sessionsIn(at, project ? ownProject(project).id : undefined).map((s) => ({ source: s.source, path: s.path, title: s.title, updatedAt: s.updatedAt, sourceName: s.sourceName }));
  },
  continueSession: (_p, space: string, path: string) => {
    const s = allSessions().find((x) => x.path === path);
    need(s);
    return continueSession(s, own(space), s.sourceName);
  },
  context: async (_p, agent: string, account: string) => {
    need(text(agent, 300) && text(account, 200));
    const [{ loadChat, loadJob }, { settingsSkills }] = await Promise.all([import("../../views/contextData"), import("../../views/Context")]);
    const job = agent.startsWith("t:") ? taskById(agent.slice(2)) : undefined;
    need(job ? !job.host : agent.startsWith("captain:") && ownScope(`main:${agent.slice(8)}`));
    const [d, skills] = await Promise.all([job ? loadJob(job.id) : loadChat(agent.slice(8), account), settingsSkills()]);
    return { ...d, skills };
  },
  ciChecks: async (_p, id: string, pr: string, repo?: string) => {
    const x = jobHere(id);
    return ghPrChecks(expand(x.worktree?.path ?? x.cwd ?? ""), String(pr), repo ? String(repo) : undefined, await gitEnv(x));
  },
  ciRun: async (_p, id: string, run: string, repo: string | undefined, fields: string) => {
    const x = jobHere(id);
    need(/^\d+$/.test(String(run)));
    return ghRunView(expand(x.worktree?.path ?? x.cwd ?? ""), String(run), repo ? String(repo) : undefined, String(fields), await gitEnv(x));
  },
  ciRuns: async (_p, id: string, workflow: string, repo?: string) => {
    const x = jobHere(id);
    return ghRunList(expand(x.worktree?.path ?? x.cwd ?? ""), String(workflow), repo ? String(repo) : undefined, await gitEnv(x));
  },
  notes: async (_p, project: string) => {
    const id = ownProject(project).id;
    return (await readNotes(id)) ? mirrorPath(notesPath(id), engine.info.home) : "";
  },

  prList: async (_p, space: string, which: PullState) => {
    const at = own(space);
    need(["open", "merged", "closed", "all"].includes(which));
    return ghPrList(projectsIn(at).filter((x) => !x.host).map((x) => expand(x.folder)), await envFor(at), which);
  },
  prView: async (_p, space: string, url: string) => ghPrView(prUrl(url), await envFor(space)),
  prReview: async (_p, space: string, url: string, review: Parameters<typeof ghPrReview>[1]) => (need(review && typeof review === "object"), ghPrReview(prUrl(url), review, await envFor(space))),
  prReply: async (_p, space: string, url: string, comment: number, body: string) => (need(Number.isFinite(comment) && text(body, 100_000)), ghPrReply(prUrl(url), comment, body, await envFor(space))),
  prMerge: async (_p, space: string, url: string, how: Parameters<typeof ghPrMerge>[1], sha: string) => (need(["squash", "merge", "rebase"].includes(how) && text(sha, 80)), ghPrMerge(prUrl(url), how, sha, await envFor(space))),
  runView: async (_p, space: string, run: string, repo: string, fields: string) => (need(/^\d+$/.test(run) && text(repo, 200) && text(fields, 200)), ghRunView("", run, repo, fields, await envFor(space))),
  runLog: async (_p, space: string, job: string, repo: string) => (need(/^\d+$/.test(String(job)) && text(repo, 200)), ghRunLog(String(job), repo, await envFor(space))),
};

export type { AppPeer };
