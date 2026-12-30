import { createSignal } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { expand } from "../engine/rpc";
import { parsePrView, type PrView } from "../engine/prView";
import { parsePulls, type MergeWay, type PrReview, type PullRow, type PullState } from "../engine/pulls";
import { ghPrList, ghPrMerge, ghPrReply, ghPrReview, ghPrView, ghRunLog, ghRunView, spaceEnv } from "../lib/native";
import { askApp, hostOfSpace } from "./shelf";
import { projectsIn, spaceById } from "./store";
import type { SpaceId } from "./types";

interface List { rows?: PullRow[]; at: number; busy: boolean; err: string }
interface One { v?: PrView; at: number; busy: boolean; err: string }
const [lists, setLists] = createStore<Record<string, List>>({});
const [ones, setOnes] = createStore<Record<string, One>>({});
const WAIT = 90_000;
const none = { at: 0, busy: false, err: "" };
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const [viewers, setViewers] = createStore<Record<string, string>>({});
export const viewerIn = (space: SpaceId) => viewers[space] ?? "";

const slot = (space: SpaceId, which: PullState) => (which === "open" ? space : `${space}/${which}`);
export const pullsIn = (space: SpaceId, which: PullState = "open"): List => lists[slot(space, which)] ?? none;
export const rowOf = (url: string): PullRow | undefined => {
  for (const l of Object.values(lists)) for (const r of l.rows ?? []) if (r.url === url) return r;
};
const [stacks, setStacks] = createStore<Record<string, string[]>>({});
export const stackIn = (space: SpaceId): string[] => stacks[space] ?? [];
export const stackPull = (space: SpaceId, url: string) => stackIn(space).includes(url) || setStacks(space, [...stackIn(space), url]);
export function unstackPull(space: SpaceId, url: string): string | undefined {
  const i = stackIn(space).indexOf(url);
  const rest = stackIn(space).filter((x) => x !== url);
  setStacks(space, rest);
  return rest[Math.min(i, rest.length - 1)];
}
export const [pullWide, setPullWide] = createSignal(false);
export const pullAt = (url: string): One => ones[url] ?? none;
export const pullTitle = (url: string): string => {
  if (ones[url]?.v) return ones[url].v!.title;
  return rowOf(url)?.title ?? `#${url.split("/").pop()}`;
};
export const pullEnv = async (space: SpaceId): Promise<[string, string][]> => {
  const s = spaceById(space);
  return s ? spaceEnv(s) : [];
};

export async function loadPulls(space: SpaceId, which: PullState = "open") {
  const at = slot(space, which);
  if (pullsIn(space, which).busy) return;
  setLists(at, { ...pullsIn(space, which), busy: true });
  try {
    const host = hostOfSpace(space);
    const raw = host ? await askApp<string>(host, "prList", [space, which], WAIT) : await ghPrList(projectsIn(space).filter((p) => !p.host).map((p) => expand(p.folder)), await pullEnv(space), which);
    const got = raw ? parsePulls(raw) : undefined;
    if (got?.me) setViewers(space, got.me);
    setLists(at, reconcile({ rows: got?.rows ?? [], at: Date.now(), busy: false, err: "" }, { key: "url" }));
  } catch (e) {
    setLists(at, { ...pullsIn(space, which), at: Date.now(), busy: false, err: textOf(e) });
  }
}

export async function fetchPull(space: SpaceId, url: string): Promise<PrView | undefined> {
  const host = hostOfSpace(space);
  const raw = host ? await askApp<string>(host, "prView", [space, url], WAIT) : await ghPrView(url, await pullEnv(space));
  return raw ? parsePrView(raw) : undefined;
}

export async function sendReview(space: SpaceId, url: string, review: PrReview) {
  const host = hostOfSpace(space);
  return host ? askApp<string>(host, "prReview", [space, url, review], WAIT) : ghPrReview(url, review, await pullEnv(space));
}
export async function sendReply(space: SpaceId, url: string, comment: number, body: string) {
  const host = hostOfSpace(space);
  return host ? askApp<string>(host, "prReply", [space, url, comment, body], WAIT) : ghPrReply(url, comment, body, await pullEnv(space));
}
export async function mergePull(space: SpaceId, url: string, how: MergeWay, sha: string) {
  const host = hostOfSpace(space);
  return host ? askApp<string>(host, "prMerge", [space, url, how, sha], WAIT) : ghPrMerge(url, how, sha, await pullEnv(space));
}
export async function readRun(space: SpaceId, run: string, repo: string, fields: string) {
  const host = hostOfSpace(space);
  return host ? askApp<string>(host, "runView", [space, run, repo, fields], WAIT) : ghRunView("", run, repo, fields, await pullEnv(space));
}
export async function readRunLog(space: SpaceId, job: string, repo: string) {
  const host = hostOfSpace(space);
  return host ? askApp<string>(host, "runLog", [space, job, repo], WAIT) : ghRunLog(job, repo, await pullEnv(space));
}

export const showPull = (url: string, v: PrView) => setOnes(url, { v, at: Date.now(), busy: false, err: "" });

export async function loadPull(space: SpaceId, url: string) {
  if (pullAt(url).busy) return;
  setOnes(url, { ...pullAt(url), busy: true });
  try {
    const v = await fetchPull(space, url);
    if (v) showPull(url, v);
    else setOnes(url, { ...pullAt(url), at: Date.now(), busy: false, err: "empty" });
  } catch (e) {
    setOnes(url, { ...pullAt(url), at: Date.now(), busy: false, err: textOf(e) });
  }
}
