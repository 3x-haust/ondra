import { createMemo, createRoot } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { onMac, there } from "../engine/far";
import { expand } from "../engine/rpc";
import { createTask } from "../engine/tasks";
import { ghIssue, ghIssues, spaceEnv } from "../lib/native";
import { mirroredTasks } from "./mirror";
import { projectById, projectsShown, spaceById, state } from "./store";
import type { SpaceId, Task } from "./types";

export type IssueState = "open" | "closed" | "all";
export interface IssuePlace {
  dir: string;
  space: SpaceId;
  project?: string;
  host?: string;
}
export interface IssueRow extends IssuePlace {
  url: string;
  number: number;
  title: string;
  repo: string;
  author: string;
  owners: string[];
  at: number;
  open: boolean;
  labels: { name: string; color: string }[];
}
export interface IssueNote {
  who: string;
  body: string;
  at: number;
}
export interface IssueFull {
  body: string;
  notes: IssueNote[];
}
interface List { rows?: IssueRow[]; at: number; busy: boolean; err: string }
interface One { v?: IssueFull; busy: boolean; err: string }
const [lists, setLists] = createStore<Record<string, List>>({});
const [ones, setOnes] = createStore<Record<string, One>>({});
const none = { at: 0, busy: false, err: "" };
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const QUERY: Record<IssueState, string> = { open: "is:open", closed: "is:closed sort:updated-desc", all: "sort:updated-desc" };
const AT_ONCE = 4;

export const isIssue = (url: string) => /\/issues\/\d+/.test(url);
export const issueKey = (places: IssuePlace[], which: IssueState) => `${places.map((p) => `${p.host ?? ""}:${p.dir}`).join("|")}/${which}`;
export const issuesAt = (key: string): List => lists[key] ?? none;
export const issueRow = (url: string): IssueRow | undefined => {
  for (const l of Object.values(lists)) for (const r of l.rows ?? []) if (r.url === url) return r;
};
export const issueAt = (url: string): One => ones[url] ?? none;

export const issuePlaces = (space: SpaceId): IssuePlace[] => {
  const seen = new Set<string>();
  const all: IssuePlace[] = projectsShown(space).map((p) => ({ dir: expand(p.folder), space: p.space, project: p.id, host: p.host }));
  const home = spaceById(space).folder;
  return (all.length || !home ? all : [{ dir: expand(home), space, host: spaceById(space).host }]).filter((p) => {
    const k = `${p.host ?? ""}:${p.dir}`;
    return !seen.has(k) && seen.add(k);
  });
};

export function parseIssues(raw: string, place: IssuePlace): IssueRow[] {
  type Raw = { url?: string; number: number; title?: string; state?: string; updatedAt?: string; author?: { login?: string }; assignees?: { login: string }[]; labels?: { name: string; color?: string }[] };
  return (JSON.parse(raw || "[]") as Raw[]).flatMap((i) =>
    i.url
      ? [{
          ...place,
          url: i.url,
          number: i.number,
          title: i.title ?? "",
          repo: i.url.split("/").slice(3, 5).join("/"),
          author: i.author?.login ?? "",
          owners: (i.assignees ?? []).map((a) => a.login),
          at: Date.parse(i.updatedAt ?? "") || 0,
          open: i.state !== "CLOSED",
          labels: (i.labels ?? []).map((l) => ({ name: l.name, color: l.color ?? "" })),
        }]
      : [],
  );
}

const envOf = (space: SpaceId) => spaceEnv(spaceById(space)).catch(() => []);

export async function loadIssues(places: IssuePlace[], which: IssueState) {
  const key = issueKey(places, which);
  if (issuesAt(key).busy) return;
  setLists(key, { ...issuesAt(key), busy: true });
  const found: IssueRow[][] = places.map(() => []);
  const errs: string[] = [];
  const left = places.map((p, i) => [p, i] as const);
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, places.length) }, async () => {
      for (let next = left.shift(); next; next = left.shift()) {
        const [p, i] = next;
        try {
          found[i] = parseIssues(await onMac(p.host, "far.ghIssues", [there(p.dir), QUERY[which]], async () => ghIssues(p.dir, QUERY[which], await envOf(p.space))), p);
        } catch (e) {
          errs.push(textOf(e));
        }
      }
    }),
  );
  const rows = [...new Map(found.flat().map((r) => [r.url, r])).values()].sort((a, b) => b.at - a.at);
  const err = errs.length === places.length ? (errs[0] ?? "") : "";
  setLists(key, reconcile({ rows: err ? issuesAt(key).rows : rows, at: Date.now(), busy: false, err }, { key: "url" }));
}

const readIssue = async (r: IssueRow): Promise<IssueFull> => {
  const raw = await onMac(r.host, "far.ghIssue", [there(r.dir), r.number], async () => ghIssue(r.dir, r.number, await envOf(r.space)));
  const j = JSON.parse(raw) as { body?: string; comments?: { author?: { login: string }; body: string; createdAt?: string }[] };
  return { body: j.body ?? "", notes: (j.comments ?? []).map((c) => ({ who: c.author?.login ?? "", body: c.body, at: Date.parse(c.createdAt ?? "") || 0 })) };
};

export async function loadIssue(r: IssueRow) {
  if (issueAt(r.url).busy) return;
  setOnes(r.url, { ...issueAt(r.url), busy: true, err: "" });
  try {
    setOnes(r.url, { v: await readIssue(r), busy: false, err: "" });
  } catch (e) {
    setOnes(r.url, { ...issueAt(r.url), busy: false, err: textOf(e) });
  }
}

const jobs = createRoot(() =>
  createMemo(() => {
    const m = new Map<string, Task>();
    for (const t of [...state.tasks, ...mirroredTasks()]) if (t.issue && !t.archived) m.set(t.issue.url, t);
    return m;
  }),
);
export const jobOfIssue = (url: string) => jobs().get(url);

export async function workOnIssue(r: IssueRow): Promise<string> {
  const body = issueAt(r.url).v?.body ?? (await readIssue(r).then((x) => x.body).catch(() => ""));
  return createTask({
    space: r.space,
    title: r.title,
    topic: projectById(r.project)?.name ?? "",
    ask: [`GitHub 이슈 #${r.number} 해결: ${r.title}`, r.url, "", body.trim() || "(본문 없음)"].join("\n"),
    cwd: r.dir,
    project: r.project,
    display: `#${r.number} ${r.title}`,
    isolate: state.settings.isolate,
    issue: { n: r.number, url: r.url, title: r.title },
  });
}

export const matchIssue = (r: IssueRow, words: string) => {
  const q = words.trim().toLowerCase();
  return !q || [r.title, `#${r.number}`, r.repo, r.author, ...r.labels.map((l) => l.name)].some((x) => x.toLowerCase().includes(q));
};
export function groupIssues(rows: IssueRow[], me: string, working: (url: string) => boolean): { label: string; rows: IssueRow[] }[] {
  const at = (r: IssueRow) => (!r.open ? 3 : working(r.url) ? 0 : me && r.owners.includes(me) ? 1 : 2);
  return ["작업 중|issue", "내가 맡은 이슈", "다른 이슈", "닫힌 이슈"].map((label, i) => ({ label, rows: rows.filter((r) => at(r) === i) })).filter((g) => g.rows.length);
}
