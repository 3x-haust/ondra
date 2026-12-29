import { discarded } from "./progress";
import { kidsOf, listed } from "./store";
import type { Task } from "./types";

export type Bucket = "you" | "failed" | "review" | "work" | "done";

export function bucket(t: Task): Bucket {
  if (discarded(t)) return "done";
  const kids = kidsOf(t.id);
  if (t.status === "waiting" || kids.some((k) => k.status === "waiting")) return "you";
  if (t.status === "failed" || (t.status !== "done" && kids.some((k) => k.status === "failed"))) return "failed";
  if (t.status === "done") return awaitsMerge(t) ? "review" : "done";
  return "work";
}
export const awaitsMerge = (t: Task) => t.status === "done" && t.worktree?.state === "open" && !t.worktree.kept && !t.worktree.pr;
export const needsYou = (t: Task) => !t.archived && !t.agent && (bucket(t) === "you" || bucket(t) === "failed" || bucket(t) === "review");

const RECENT = 3 * 24 * 3_600_000;
export const unseen = (t: Task) => !!t.unread && t.status === "done" && listed(t) && !discarded(t) && (t.finishedAt ?? 0) > Date.now() - RECENT;
