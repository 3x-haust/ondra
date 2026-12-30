import { createContext, useContext } from "solid-js";
import { createStore } from "solid-js/store";
import {
  artifactsList,
  farCached,
  farPiece,
  farPut,
  farStat,
  fileSrc,
  pageSrc,
  fsFiles,
  fsGrep,
  fsRead,
  fsWrite,
  gitChanges,
  gitFileAt,
  gitMerged,
  openInEditor,
  reverseTrace,
  revealPath,
  type ArtifactFile,
  type FarStat,
  type FileAt,
  type FileText,
  type GitChanges,
  type Merged,
} from "../lib/native";
import { asHostPath, cacheName, pageRefs, resolveRef, scanKind, siteName, uploadName, uploadBase } from "./farPaths";
import { askHost, askThrough, onPeerKind, tellHost } from "./hosts";
import { engine } from "./rpc";
import { t } from "../i18n";

export type Where = string | undefined;

export const HostCtx = createContext<() => Where>(() => undefined);
export const useHost = () => useContext(HostCtx);

export const there = (p: string) => asHostPath(p, engine.info.home);

export function onMac<T>(host: Where, fn: string, args: unknown[], here: () => Promise<T>): Promise<T> {
  return host ? askHost<T>(host, fn, args) : here();
}

export type Cut = { cut?: boolean };

export const listFiles = (host: Where, dir: string) => onMac<string[]>(host, "far.files", [there(dir)], () => fsFiles(dir));
export const readText = (host: Where, path: string) => onMac<FileText>(host, "far.read", [there(path)], () => fsRead(path));
export const writeText = (host: Where, path: string, text: string, expect?: number) => onMac<number>(host, "far.write", [there(path), text, expect], () => fsWrite(path, text, expect));
export const statOf = (host: Where, path: string) => onMac<FarStat | null>(host, "far.stat", [there(path)], () => farStat(path));
export const grepFiles = (host: Where, dir: string, q: string) =>
  onMac<{ path: string; line: number; text: string }[]>(host, "far.grep", [there(dir), q], () => fsGrep(dir, q));
export const changesIn = (host: Where, dir: string, base?: string, counts = false) =>
  onMac<GitChanges & Cut>(host, "far.changes", [there(dir), base ?? null, counts], () => gitChanges(dir, base));
export const fileAtRev = (host: Where, dir: string, rev: string | null, path: string) => onMac<FileAt>(host, "far.fileAt", [there(dir), rev, path], () => gitFileAt(dir, rev, path));
export const mergedIn = (host: Where, repo: string, branch: string, into: string | undefined, base: string) =>
  onMac<(Merged & { changes: Cut }) | null>(host, "far.merged", [there(repo), branch, into ?? null, base], () => gitMerged(repo, branch, into, base));
export const artifactsOf = (host: Where, id: string) => onMac<ArtifactFile[]>(host, "far.artifacts", [id], () => artifactsList(id));
export const traceOf = (host: Where, id: string, from: number) => onMac<{ text: string; end: number }>(host, "far.trace", [id, from], () => reverseTrace(id, from));
export const revealOn = (host: Where, path: string) => onMac<void>(host, "far.reveal", [there(path)], () => revealPath(path)).catch(() => {});
export const editorOn = (host: Where, path: string) => onMac<void>(host, "far.editor", [there(path)], () => openInEditor(path)).catch(() => {});

export function farError(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  return /^unknown: far\./.test(s) ? t("그 기기의 Ondra를 업데이트해야 볼 수 있어요") : s.includes("|") ? s : t(s);
}

const MAX_MEDIA = 48 << 20;
const PIECE = 512 << 10;

const [local, setLocal] = createStore<Record<string, { path?: string; big?: boolean }>>({});
const looked = new Map<string, { at: number; seen: number; wait: number; busy?: boolean }>();
let ticking: ReturnType<typeof setInterval> | undefined;

async function fetchTo(host: string, path: string, name: string, size: number, kind: "cache" | "site" | "attachment" = "cache", modified?: number): Promise<string> {
  let out = "";
  const ask = kind === "attachment" ? askThrough : askHost;
  for (let off = 0; off < size || off === 0; ) {
    const p = await ask<{ data: string; size: number; modified: number }>(host, "far.piece", [there(path), off, PIECE]);
    const n = Math.floor((p.data.length * 3) / 4) - (p.data.endsWith("==") ? 2 : p.data.endsWith("=") ? 1 : 0);
    if (kind === "attachment" && (p.size !== size || p.modified !== modified || off + n > size || (!n && off < size))) throw new Error("전송 중 파일이 바뀌었거나 복사가 끊겼어요");
    out = await farPut(kind, name, off, p.data);
    if (!n) break;
    off += n;
  }
  return out;
}

async function look(host: string, path: string, key: string) {
  const l = looked.get(key)!;
  l.busy = true;
  l.at = Date.now();
  try {
    const st = await askHost<FarStat | null>(host, "far.stat", [there(path)]);
    if (!st || st.dir) return;
    if (st.size > MAX_MEDIA) return void setLocal(key, { big: true });
    const name = cacheName(host, path, st.modified);
    l.wait = local[key]?.path?.endsWith(name) ? Math.min(l.wait * 2, 60_000) : 4000;
    let file = await farCached(name);
    if (file && (await farStat(file))?.size !== st.size) file = null;
    file ??= await fetchTo(host, path, name, st.size);
    if (local[key]?.path !== file) setLocal(key, { path: file });
  } catch {
  } finally {
    l.busy = false;
  }
}

export async function fetchFile(host: string, path: string): Promise<string | undefined> {
  const st = await askThrough<FarStat | null>(host, "far.stat", [there(path)]).catch(() => null);
  if (!st || st.dir || st.sensitive) return undefined;
  const name = cacheName(host, path, st.modified);
  let file = await farCached(name);
  if (file && (await farStat(file))?.size !== st.size) file = null;
  return file ?? (await fetchTo(host, path, name, st.size, "attachment", st.modified));
}

export function localCopy(path: string, host: Where): string {
  if (!host || !path) return path;
  const key = `${host}|${path}`;
  const l = looked.get(key) ?? { at: 0, seen: 0, wait: 4000 };
  l.seen = Date.now();
  looked.set(key, l);
  if (!l.busy && Date.now() - l.at > l.wait) void look(host, path, key);
  ticking ??= setInterval(() => {
    for (const [k, x] of looked) {
      if (Date.now() - x.seen > 30_000) continue;
      const i = k.indexOf("|");
      if (!x.busy && Date.now() - x.at > x.wait) void look(k.slice(0, i), k.slice(i + 1), k);
    }
  }, 4000);
  return local[key]?.path ?? "";
}

export const tooBig = (path: string, host: Where) => !!host && !!local[`${host}|${path}`]?.big;

export function srcOf(path: string, host: Where): string {
  if (!host) return fileSrc(path);
  const p = localCopy(path, host);
  return p ? fileSrc(p) : "";
}

const SITE_FILES = 400;
const SITE_BYTES = 200 << 20;
const SCAN_MAX = 4 << 20;

interface Site {
  path?: string;
  got: Map<string, { mark: string; file: string }>;
  page?: number;
  busy?: boolean;
  at: number;
  seen: number;
  wait: number;
}
const [sites, setSites] = createStore<Record<string, { path?: string; v: number; big?: boolean }>>({});
const siteState = new Map<string, Site>();
let siteTick: ReturnType<typeof setInterval> | undefined;

async function syncSite(host: string, page: string, s: Site): Promise<boolean> {
  let changed = false;
  let bytes = 0;
  const seen = new Set<string>([page]);
  const queue = [page];
  const one = async (path: string) => {
    const st = await askHost<FarStat | null>(host, "far.stat", [there(path)]).catch(() => null);
    if (!st || st.dir || st.size > MAX_MEDIA || bytes + st.size > SITE_BYTES) return;
    bytes += st.size;
    const mark = `${st.modified}:${st.size}`;
    const name = siteName(host, path);
    const cached = s.got.get(path);
    let file = cached?.mark === mark ? cached.file : undefined;
    if (file && (await farStat(file))?.size !== st.size) file = undefined;
    if (!file) {
      file = await fetchTo(host, path, name, st.size, "site").catch(() => undefined);
      if (!file) return;
      s.got.set(path, { mark, file });
      changed = true;
    }
    if (path === page) s.path = file;
    const kind = scanKind(path);
    if (!kind || st.size > SCAN_MAX) return;
    const text = (await fsRead(file).catch(() => null))?.text;
    if (!text) return;
    const dir = path.slice(0, path.lastIndexOf("/"));
    for (const r of pageRefs(text, kind)) {
      const next = resolveRef(dir, r);
      if (next && !seen.has(next) && seen.size < SITE_FILES) (seen.add(next), queue.push(next));
    }
  };
  await one(queue.shift()!);
  if (!s.path) return false;
  const work = async () => {
    for (let x = queue.shift(); x !== undefined; x = queue.shift()) await one(x);
  };
  await Promise.all([work(), work(), work(), work()]);
  return changed;
}

async function lookSite(host: string, page: string, key: string) {
  const s = siteState.get(key)!;
  s.busy = true;
  s.at = Date.now();
  try {
    const st = await askHost<FarStat | null>(host, "far.stat", [there(page)]);
    if (!st || st.dir) return;
    if (st.size > MAX_MEDIA) return void setSites(key, { v: 0, big: true });
    if (s.page === st.modified && s.path) return void (s.wait = Math.min(s.wait * 2, 60_000));
    s.wait = 4000;
    const changed = await syncSite(host, page, s);
    s.page = st.modified;
    if (s.path && (changed || sites[key]?.path !== s.path)) setSites(key, { path: s.path, v: Date.now() });
  } catch {
  } finally {
    s.busy = false;
  }
}

export function pageSrcOf(path: string, host: Where): string {
  if (!host || !path) return pageSrc(path);
  path = there(path);
  const key = `${host}|${path}`;
  const s: Site = siteState.get(key) ?? { got: new Map(), at: 0, seen: 0, wait: 4000 };
  s.seen = Date.now();
  siteState.set(key, s);
  if (!s.busy && Date.now() - s.at > s.wait) void lookSite(host, path, key);
  siteTick ??= setInterval(() => {
    for (const [k, x] of siteState) {
      if (Date.now() - x.seen > 30_000) continue;
      const i = k.indexOf("|");
      if (!x.busy && Date.now() - x.at > x.wait) void lookSite(k.slice(0, i), k.slice(i + 1), k);
    }
  }, 4000);
  const x = sites[key];
  return x?.path ? `${pageSrc(x.path)}?v=${x.v}` : "";
}
export const pageTooBig = (path: string, host: Where) => !!host && !!sites[`${host}|${there(path)}`]?.big;

const MAX_UPLOAD = 100 << 20;

export async function sendFiles(host: string, files: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const f of files) {
    const st = await farStat(f);
    const base = uploadBase(f, engine.info.home);
    if (!st) throw new Error(t("파일이 없어요 · {name}", { name: base }));
    if (st.dir) throw new Error(t("폴더는 다른 기기에 보낼 수 없어요 · {name}", { name: base }));
    if (st.size > MAX_UPLOAD) throw new Error(t("파일이 너무 커요 · {name}", { name: base }));
    const name = uploadName(base, Date.now(), Math.random().toString(36).slice(2, 8));
    let at = "";
    for (let off = 0; off < st.size || off === 0; ) {
      const p = await farPiece(f, off, PIECE);
      at = await askHost<string>(host, "far.upload", [name, off, p.data], 60_000);
      const n = Math.floor((p.data.length * 3) / 4) - (p.data.endsWith("==") ? 2 : p.data.endsWith("=") ? 1 : 0);
      if (!n) break;
      off += n;
    }
    out.push(at);
  }
  return out;
}


export interface TermIO {
  listen: (data: (s: string) => void, exit: (code: number | null) => void) => () => void;
  open: (cols: number, rows: number) => Promise<void>;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  close: () => void;
}

const terms = new Map<string, { data: (s: string) => void; exit: (code: number | null) => void }>();
let hearing = false;
function hear() {
  if (hearing) return;
  hearing = true;
  onPeerKind("pty", (host, d) => {
    const x = terms.get(`${host}|${String(d.id)}`);
    if (!x) return;
    if ("exit" in d) x.exit(typeof d.exit === "number" ? d.exit : null);
    else if (typeof d.data === "string") x.data(d.data);
  });
  onPeerKind("@closed", (host) => {
    for (const [k, x] of terms) if (k.startsWith(`${host}|`)) x.exit(null);
  });
}

export function farTerm(host: string, task: string, id: string): TermIO {
  hear();
  const key = `${host}|${id}`;
  let typed = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sizeTimer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    if (typed) tellHost(host, { t: "pty-in", id, data: typed });
    typed = "";
  };
  return {
    listen: (data, exit) => {
      terms.set(key, { data, exit: (c) => (terms.delete(key), exit(c)) });
      return () => terms.delete(key);
    },
    open: (cols, rows) => askHost<boolean>(host, "far.ptyOpen", [id, task, cols, rows]).then(() => {}),
    write: (d) => {
      typed += d;
      timer ??= setTimeout(flush, 8);
    },
    resize: (cols, rows) => {
      clearTimeout(sizeTimer);
      sizeTimer = setTimeout(() => tellHost(host, { t: "pty-size", id, cols, rows }), 120);
    },
    close: () => {
      flush();
      terms.delete(key);
      void askHost(host, "far.ptyClose", [id]).catch(() => {});
    },
  };
}

export interface FarMemory { id: string; text: string; kind?: string; pinned?: boolean; by?: string; updatedAt?: number }
export const farMemList = (host: string, project: string) => askHost<FarMemory[]>(host, "far.memList", [project]);
export const farMemAdd = (host: string, o: { project?: string; task?: string; text: string }) => askHost<string | null>(host, "far.memAdd", [o]);
export const farMemEdit = (host: string, project: string, id: string, text: string) => askHost<void>(host, "far.memEdit", [project, id, text]);
export const farMemForget = (host: string, project: string, id: string) => askHost<void>(host, "far.memForget", [project, id]);
