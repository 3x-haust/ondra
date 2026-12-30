import { onEvent, artifactsList, farPiece, farPut, farReal, farStat, fsFiles, fsGrep, fsRead, fsWrite, ghIssue, ghIssues, ghPrView, gitChanges, gitCommit, gitFileAt, gitMerged, gitPr, gitPush, openInEditor, ptyClose, ptyOpen, ptyResize, ptyWrite, reverseTrace, revealPath, spaceEnv, type Env } from "../lib/native";
import { homeDir, ownSpaces, spaceById, state } from "../state/store";
import type { Memory, Project, Task } from "../state/types";
import { allowedPath, capText, cleanRoots, mentions, mirrorPath, normPath, realPath, repoPath, tooWide, under, windowsHome } from "./farPaths";
import { engine, expand } from "./rpc";
import { addMemory, isLive, removeMemory, updateMemory } from "./memory";
import { skillsFor } from "./skillMenu";
import { gitEnv, prOf } from "./tasks";

export interface FarPeer {
  conn: number;
  device: string;
  watch: Set<string>;
  sees: (t: Task) => boolean;
  all?: boolean;
  opens?: (space: string) => boolean;
  send: (data: Record<string, unknown>) => void;
}

const MAX_TEXT = 3 << 20;
const MAX_PIECE = 512 << 10;
const MAX_PTYS = 6;

const home = () => engine.info.home;
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "");
const fail = (why: string): never => {
  throw new Error(why);
};
const NOT_THERE = "그 기기에서 열 수 없는 위치예요";

const myTask = (p: FarPeer, id: unknown): Task => {
  const t = state.tasks.find((x) => x.id === id);
  return t && p.sees(t) ? t : fail("그 작업이 이 기기에 없어요");
};
const myProject = (p: FarPeer, id: unknown): Project => {
  const pr = (state.projects ?? []).find((x) => x.id === id);
  return pr && p.watch.has(pr.id) ? pr : fail("그 프로젝트가 이 기기에 없어요");
};

export function rootsFor(p: FarPeer): string[] {
  const dirs: (string | undefined)[] = [];
  for (const pr of state.projects ?? []) if (p.watch.has(pr.id)) dirs.push(pr.folder);
  const data = engine.info.dataDir;
  for (const t of state.tasks) {
    if (!p.sees(t)) continue;
    dirs.push(t.cwd);
    const w = t.worktree;
    if (w) dirs.push(...[w.path, w.repo].map((root) => w.sub ? `${root}/${w.sub}` : root));
    if (data) dirs.push(`${data}/artifacts/${safeId(t.id)}`);
  }
  if (data) dirs.push(`${data}/attachments/remote`);
  return cleanRoots(dirs, home());
}

function named(p: FarPeer, abs: string): boolean {
  if (!/\/[^/]*[^/.]\.[A-Za-z0-9]+$/.test(abs)) return false;
  const win = windowsHome(home());
  const native = win ? abs.replace(/\//g, "\\") : abs;
  const textNames = (text: string) => mentions(text, abs) || (win && mentions(text, native));
  for (const t of state.tasks) {
    if (!p.sees(t)) continue;
    if (t.shot && normPath(t.shot, home()) === abs) return true;
    for (const e of t.entries) {
      const hit =
        e.kind === "tool" ? !!e.tool.image && normPath(e.tool.image, home()) === abs
        : e.kind === "text" ? textNames(e.text)
        : e.kind === "block" ? mentions(JSON.stringify(e.block), abs) || (win && mentions(JSON.stringify(e.block), JSON.stringify(native).slice(1, -1)))
        : false;
      if (hit) return true;
    }
  }
  return false;
}

function pickedTargets(p: FarPeer, abs: string): Set<string> {
  const targets = new Set<string>();
  const routed = state.captain.filter((m) => m.pickedFiles?.some((f) => f.path === abs));
  for (const t of state.tasks) {
    if (!p.sees(t)) continue;
    for (const f of t.pickedFiles ?? []) if (f.path === abs) targets.add(f.real);
    for (const m of routed) {
      if (!m.routes?.some((r) => (r.kind === "append" || r.kind === "new") && r.taskId === t.id)) continue;
      const native = windowsHome(home()) ? abs.replace(/\//g, "\\") : abs;
      if (!t.entries.some((e) => e.kind === "user" && (mentions(e.text, abs) || mentions(e.text, native)))) continue;
      for (const f of m.pickedFiles!) if (f.path === abs) targets.add(f.real);
    }
  }
  return targets;
}

async function reach(p: FarPeer, path: unknown, files = false): Promise<string> {
  if (!home() || typeof path !== "string") fail(NOT_THERE);
  const abs = normPath(path as string, home()) ?? fail(NOT_THERE);
  if (p.all) return realPath((await farReal([abs]))[0], home()) ?? fail(NOT_THERE);
  const roots = rootsFor(p);
  const inProject = allowedPath(abs, roots, home());
  const picks = files && !inProject ? pickedTargets(p, abs) : undefined;
  const oneFile = files && !inProject && named(p, abs);
  if (!inProject && !oneFile && !picks?.size) return fail(NOT_THERE);
  const [real, ...rootsReal] = (await farReal([abs, ...roots])).map((r) => realPath(r, home()));
  if (!real) return fail(NOT_THERE);
  if (inProject && rootsReal.some((r) => r && !tooWide(r, home()) && under(real, r))) return real;
  const sameName = real === abs || (!windowsHome(home()) && /^\/(tmp|var)\//.test(abs) && real === `/private${abs}`);
  if (picks?.has(real) || (oneFile && sameName)) {
    const st = await farStat(real);
    if (st && !st.dir) return real;
  }
  return fail(NOT_THERE);
}

const envOf = async (dir: string): Promise<Env> => {
  const projects = state.projects ?? [];
  const folders = projects.map((x) => normPath(x.folder, home()) ?? "");
  const reals = (await farReal(folders).catch(() => folders)).map((r) => realPath(r, home()));
  const pr = projects.find((_, i) => [reals[i], folders[i]].some((root) => root && under(dir, root)));
  const space = pr?.space ?? state.space;
  return spaceEnv(spaceById(space)).catch(() => []);
};

const memoryOf = (pr: Project): Memory[] => state.memory.filter((m) => m.scope === "project" && !!m.project && expand(m.project) === expand(pr.folder) && isLive(m));
const sentMemory = (m: Memory) => ({ id: m.id, text: m.text, kind: m.kind, pinned: m.pinned, by: m.by, updatedAt: m.updatedAt ?? m.createdAt });

const ptys = new Map<string, { conn: number; id: string; out: string; timer?: ReturnType<typeof setTimeout>; send: FarPeer["send"] }>();
const ptyKey = (conn: number, id: string) => `far-${conn}-${String(id).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40)}`;
const FLUSH_MS = 40;
const MAX_OUT = 256 << 10;
function flushPty(key: string) {
  const x = ptys.get(key);
  if (!x) return;
  x.timer = undefined;
  if (!x.out) return;
  const data = x.out;
  x.out = "";
  x.send({ t: "pty", id: x.id, data });
}
let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  void onEvent<{ id: string; data: string }>("pty:data", (e) => {
    const x = ptys.get(e.id);
    if (!x) return;
    x.out += e.data;
    if (x.out.length > MAX_OUT * 4) x.out = `\r\n\x1b[2m[…]\x1b[0m\r\n${x.out.slice(-MAX_OUT)}`;
    if (x.out.length > MAX_OUT) flushPty(e.id);
    else x.timer ??= setTimeout(() => flushPty(e.id), FLUSH_MS);
  });
  void onEvent<{ id: string; code: number | null }>("pty:exit", (e) => {
    const x = ptys.get(e.id);
    if (!x) return;
    flushPty(e.id);
    clearTimeout(x.timer);
    ptys.delete(e.id);
    x.send({ t: "pty", id: x.id, exit: e.code ?? null });
  });
}

export function farClosed(conn: number) {
  for (const [key, x] of ptys) {
    if (x.conn !== conn) continue;
    clearTimeout(x.timer);
    ptys.delete(key);
    void ptyClose(key).catch(() => {});
  }
}

export function farMsg(p: FarPeer, msg: Record<string, unknown>) {
  const key = ptyKey(p.conn, String(msg.id ?? ""));
  if (!ptys.has(key)) return;
  if (msg.t === "pty-in" && typeof msg.data === "string") void ptyWrite(key, msg.data.slice(0, 64 << 10)).catch(() => {});
  else if (msg.t === "pty-size") void ptyResize(key, Number(msg.cols) || 80, Number(msg.rows) || 24).catch(() => {});
}

async function shellPlace(p: FarPeer, at: string | { space?: string; project?: string }): Promise<{ dir: string; env: Env }> {
  if (typeof at === "string") {
    const t = myTask(p, at);
    return { dir: expand(homeDir(t) || t.cwd), env: await gitEnv(t) };
  }
  const pr = at?.project ? myProject(p, at.project) : undefined;
  const space = ownSpaces().find((s) => s.id === (pr?.space ?? at?.space));
  if (!space || !p.opens?.(space.id)) return fail(NOT_THERE);
  return { dir: expand(pr?.folder || space.folder || "~"), env: await spaceEnv(space).catch(() => []) };
}

type Fn = (p: FarPeer, ...a: never[]) => unknown;
const FAR: Record<string, Fn> = {
  "far.files": async (p, dir: string) => fsFiles(await reach(p, dir), true),
  "far.read": async (p, path: string) => fsRead(await reach(p, path, true)),
  "far.grep": async (p, dir: string, q: string) => fsGrep(await reach(p, dir), String(q ?? ""), true),
  "far.write": async (p, path: string, text: string, expect?: number) => fsWrite(await reach(p, path), String(text ?? ""), typeof expect === "number" ? expect : undefined),
  "far.stat": async (p, path: string) => farStat(await reach(p, path, true)),
  "far.piece": async (p, path: string, offset: number, len: number) => farPiece(await reach(p, path, true), Math.max(0, Number(offset) || 0), Math.min(MAX_PIECE, Math.max(0, Number(len) || MAX_PIECE))),
  "far.changes": async (p, dir: string, base?: string, counts?: boolean) => {
    const c = await gitChanges(await reach(p, dir), typeof base === "string" ? base : undefined, true);
    if (counts === true) return { ...c, patch: "" };
    const { text, cut } = capText(c.patch ?? "", MAX_TEXT);
    return { ...c, patch: text, cut };
  },
  "far.fileAt": async (p, dir: string, rev: string | null, path: string) => {
    const f = await gitFileAt(await reach(p, dir), typeof rev === "string" ? rev : null, repoPath(path, home()) ?? fail(NOT_THERE), true);
    if (f.text === null) return f;
    const { text, cut } = capText(f.text, MAX_TEXT);
    return { ...f, text, cut: f.cut || cut };
  },
  "far.merged": async (p, repo: string, branch: string, into: string | undefined, base: string) => {
    const m = await gitMerged(await reach(p, repo), String(branch), typeof into === "string" ? into : undefined, String(base), true);
    if (!m) return m;
    const { text, cut } = capText(m.changes.patch ?? "", MAX_TEXT);
    return { ...m, changes: { ...m.changes, patch: text, cut } };
  },
  "far.artifacts": async (p, id: string) => (await artifactsList(myTask(p, id).id)).map((f) => ({ ...f, path: mirrorPath(f.path, home()) })),
  "far.trace": async (p, id: string, from: number) => {
    const r = await reverseTrace(myTask(p, id).id, Math.max(0, Number(from) || 0));
    const { text, cut } = capText(r.text, 1 << 20);
    return cut ? { text, end: (Number(from) || 0) + new TextEncoder().encode(text).length } : r;
  },
  "far.reveal": async (p, path: string) => revealPath(await reach(p, path, true)),
  "far.editor": async (p, path: string) => openInEditor(await reach(p, path)),
  "far.ghIssues": async (p, dir: string, q: string) => {
    const d = await reach(p, dir);
    return ghIssues(d, String(q ?? ""), await envOf(d));
  },
  "far.ghIssue": async (p, dir: string, n: number) => {
    const d = await reach(p, dir);
    return ghIssue(d, Number(n), await envOf(d));
  },
  "far.prView": async (p, id: string) => {
    const t = myTask(p, id);
    const pr = prOf(t) ?? fail("PR 없음");
    return ghPrView(pr.url, await gitEnv(t));
  },
  "far.commit": async (p, id: string) => {
    const t = myTask(p, id);
    return gitCommit(expand(t.cwd), t.title, await gitEnv(t));
  },
  "far.push": async (p, id: string) => {
    const t = myTask(p, id);
    return gitPush(expand(t.cwd), await gitEnv(t));
  },
  "far.pr": async (p, id: string) => {
    const t = myTask(p, id);
    return gitPr(expand(t.cwd), t.title, `${t.ask}\n\n— Ondra`, await gitEnv(t));
  },
  "far.upload": (_p, name: string, offset: number, data: string) => farPut("upload", String(name), Math.max(0, Number(offset) || 0), String(data ?? "")),
  "far.ptyOpen": async (p, id: string, at: string | { space?: string; project?: string }, cols: number, rows: number) => {
    const place = await shellPlace(p, at);
    const key = ptyKey(p.conn, id);
    if (!ptys.has(key) && [...ptys.values()].filter((x) => x.conn === p.conn).length >= MAX_PTYS) fail("터미널이 너무 많이 열려 있어요");
    listen();
    ptys.set(key, { conn: p.conn, id: String(id), out: "", send: p.send });
    try {
      await ptyOpen(key, place.dir, null, [], place.env, Number(cols) || 80, Number(rows) || 24);
    } catch (e) {
      ptys.delete(key);
      throw e;
    }
    return true;
  },
  "far.ptyClose": (p, id: string) => {
    const key = ptyKey(p.conn, id);
    const x = ptys.get(key);
    if (!x) return;
    clearTimeout(x.timer);
    ptys.delete(key);
    return ptyClose(key);
  },
  "far.skills": (p, o: { task?: string; project?: string; space?: string }) => {
    const space = ownSpaces().some((s) => s.id === o?.space) && p.opens?.(o!.space!) ? o.space! : o?.task ? myTask(p, o.task).space : o?.project ? myProject(p, o.project).space : state.space;
    return skillsFor(space);
  },
  "far.memList": (p, project: string) => memoryOf(myProject(p, project)).map(sentMemory),
  "far.memAdd": (p, o: { project?: string; task?: string; text: string }) => {
    const text = String(o?.text ?? "").trim().slice(0, 4000);
    if (!text) return null;
    if (o.task) {
      const t = myTask(p, o.task);
      return addMemory(text, "project", { project: homeDir(t), space: t.space, quiet: true });
    }
    const pr = myProject(p, o.project);
    return addMemory(text, "project", { project: pr.folder, space: pr.space, quiet: true });
  },
  "far.memEdit": (p, project: string, id: string, text: string) => {
    const m = memoryOf(myProject(p, project)).find((x) => x.id === id) ?? fail("그 메모리가 없어요");
    updateMemory(m.id, String(text ?? "").slice(0, 4000));
  },
  "far.memForget": (p, project: string, id: string) => {
    const m = memoryOf(myProject(p, project)).find((x) => x.id === id) ?? fail("그 메모리가 없어요");
    removeMemory(m.id);
  },
};

export function farCall(p: FarPeer, fn: string): ((...a: unknown[]) => unknown) | undefined {
  const f = Object.prototype.hasOwnProperty.call(FAR, fn) ? FAR[fn] : undefined;
  return f && (async (...a: unknown[]) => (f as (p: FarPeer, ...a: unknown[]) => unknown)(p, ...a));
}
