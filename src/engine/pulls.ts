import type { DiffFile, Line } from "../ui/diffModel";

export type MergeWay = "squash" | "merge" | "rebase";
export type Verdict = "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
export type Side = "LEFT" | "RIGHT";
export interface LineNote { path: string; side: Side; line: number; body: string }
export interface PrReview { commit_id: string; event: Verdict; body: string; comments: LineNote[] }
export type PullGroup = "review" | "mine" | "rest";
export interface PullRow {
  url: string;
  number: number;
  title: string;
  repo: string;
  author: string;
  at: number;
  draft: boolean;
  conflict: boolean;
  add: number;
  del: number;
  decision: string;
  checks: "" | "ok" | "bad" | "run";
  group: PullGroup;
  ways: MergeWay[];
  folder?: string;
  labels: { name: string; color: string }[];
  state: "OPEN" | "CLOSED" | "MERGED";
  madeAt: number;
}

const ROLLUP: Record<string, PullRow["checks"]> = { SUCCESS: "ok", FAILURE: "bad", ERROR: "bad", PENDING: "run", EXPECTED: "run" };
const WRITERS = new Set(["ADMIN", "MAINTAIN", "WRITE"]);

export function parsePulls(raw: string): { me: string; rows: PullRow[] } {
  const j = JSON.parse(raw);
  const data = j.list?.data ?? {};
  const folders: Record<string, string> = j.repos ?? {};
  const seen = new Set<string>();
  const rows: PullRow[] = [];
  for (const group of ["review", "mine", "rest"] as const) {
    for (const p of data[group]?.nodes ?? []) {
      if (!p?.url || seen.has(p.url)) continue;
      seen.add(p.url);
      const repo = p.repository ?? {};
      const writes = WRITERS.has(repo.viewerPermission);
      const ways: [MergeWay, boolean][] = [["squash", repo.squashMergeAllowed], ["merge", repo.mergeCommitAllowed], ["rebase", repo.rebaseMergeAllowed]];
      rows.push({
        url: p.url,
        number: p.number,
        title: p.title ?? "",
        repo: repo.nameWithOwner ?? "",
        author: p.author?.login ?? "",
        at: Date.parse(p.updatedAt) || 0,
        draft: !!p.isDraft,
        conflict: p.mergeable === "CONFLICTING",
        add: p.additions ?? 0,
        del: p.deletions ?? 0,
        decision: p.reviewDecision ?? "",
        checks: ROLLUP[p.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state] ?? "",
        group,
        ways: writes ? ways.filter(([, ok]) => ok).map(([w]) => w) : [],
        folder: folders[repo.nameWithOwner],
        labels: p.labels?.nodes ?? [],
        state: p.state ?? "OPEN",
        madeAt: Date.parse(p.createdAt) || 0,
      });
    }
  }
  return { me: data.viewer?.login ?? "", rows };
}

export const spotOf = (path: string, l: Line): string => (l.kind === "del" ? `${path}:LEFT:${l.old}` : `${path}:RIGHT:${l.new}`);
export const noteSpot = (n: Pick<LineNote, "path" | "side" | "line">): string => `${n.path}:${n.side}:${n.line}`;
export const spotsIn = (files: DiffFile[]): Set<string> => new Set(files.flatMap((f) => f.hunks.flatMap((h) => h.lines.map((l) => spotOf(f.path, l)))));

export function reviewOf(sha: string, files: DiffFile[], notes: LineNote[], text: string, event: Verdict): PrReview {
  const here = spotsIn(files);
  const lost = notes.filter((n) => !here.has(noteSpot(n))).map((n) => `\`${n.path}:${n.line}\`\n${n.body}`);
  return { commit_id: sha, event, body: [text.trim(), ...lost].filter(Boolean).join("\n\n"), comments: notes.filter((n) => here.has(noteSpot(n))).map(({ path, side, line, body }) => ({ path, side, line, body })) };
}

export const canSend = (event: Verdict, text: string, notes: number): boolean => (event === "APPROVE" ? true : event === "COMMENT" ? !!text.trim() || notes > 0 : !!text.trim());

export function printOf(f: DiffFile): string {
  let h = 5381;
  for (const x of f.hunks) for (const l of x.lines) if (l.kind !== "ctx") for (const c of `${l.kind}${l.text}\n`) h = ((h * 33) ^ c.codePointAt(0)!) >>> 0;
  return `${f.status}${h.toString(36)}`;
}

export type Wait = "bad" | "conflict" | "ask" | "draft" | "you" | "run" | "wait" | "ready" | "ok";
export function waitOf(r: Pick<PullRow, "checks" | "conflict" | "decision" | "draft" | "group"> & { state?: string }): Wait | undefined {
  if (r.state && r.state !== "OPEN") return undefined;
  if (r.checks === "bad") return "bad";
  if (r.conflict) return "conflict";
  if (r.decision === "CHANGES_REQUESTED") return "ask";
  if (r.draft) return "draft";
  if (r.group === "review") return "you";
  if (r.checks === "run") return "run";
  if (r.decision === "REVIEW_REQUIRED") return "wait";
  if (r.decision === "APPROVED") return "ready";
  return r.checks === "ok" ? "ok" : undefined;
}

export type PullState = "open" | "closed" | "merged" | "all";
export type PullSort = "ready" | "blocked" | "updated" | "newest" | "oldest" | "largest" | "smallest";
export interface PullFilter { state: PullState; who: "all" | "review" | "mine"; checks: "" | "ok" | "bad" | "run"; author: string; labels: string[] }
export const NO_FILTER: PullFilter = { state: "open", who: "all", checks: "", author: "", labels: [] };
export const filtersOn = (f: PullFilter): number => (f.state !== "open" ? 1 : 0) + (f.who !== "all" ? 1 : 0) + (f.checks ? 1 : 0) + (f.author ? 1 : 0) + f.labels.length;

export function narrowPulls(rows: PullRow[], f: PullFilter, words: string): PullRow[] {
  const q = words.trim().toLowerCase();
  return rows.filter(
    (r) =>
      (f.who === "all" || r.group === f.who) &&
      (!f.checks || r.checks === f.checks) &&
      (!f.author || r.author === f.author) &&
      f.labels.every((l) => r.labels.some((x) => x.name === l)) &&
      (!q || `${r.title} ${r.repo} #${r.number} ${r.author} ${r.labels.map((l) => l.name).join(" ")}`.toLowerCase().includes(q)),
  );
}

const READY: Record<Wait, number> = { ready: 0, ok: 1, you: 2, wait: 3, run: 4, ask: 5, bad: 6, conflict: 7, draft: 8 };
const onMe = (r: PullRow): number => {
  const w = waitOf(r);
  if (w === "you" || r.group === "review") return 0;
  if (r.group !== "mine") return 3;
  return w === "bad" || w === "conflict" || w === "ask" ? 1 : 2;
};
const size = (r: PullRow) => r.add + r.del;
const ORDER: Record<PullSort, (a: PullRow, b: PullRow) => number> = {
  ready: (a, b) => READY[waitOf(a) ?? "wait"] - READY[waitOf(b) ?? "wait"],
  blocked: (a, b) => onMe(a) - onMe(b),
  updated: () => 0,
  newest: (a, b) => b.madeAt - a.madeAt,
  oldest: (a, b) => a.madeAt - b.madeAt,
  largest: (a, b) => size(b) - size(a),
  smallest: (a, b) => size(a) - size(b),
};
export const sortPulls = (rows: PullRow[], by: PullSort): PullRow[] => [...rows].sort((a, b) => ORDER[by](a, b) || b.at - a.at);
