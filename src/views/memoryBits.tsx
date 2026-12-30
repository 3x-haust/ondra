import { awaitsMerge } from "../state/needs";
import { Show } from "solid-js";
import { userOwned } from "../engine/memory";
import { taskById } from "../state/store";
import { bookJournal, bookPath, bookSpaces } from "../state/memoryBook";
import { discarded } from "../state/progress";
import type { JournalEntry, Memory } from "../state/types";
import { Icon } from "../ui/Icon";
import { lang, t } from "../i18n";

export const tilde = (p: string) => p.replace(/^\/Users\/[^/]+/, "~");
export const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;

export const OUTCOME: Record<Outcome, string> = { done: "완료", failed: "실패", stopped: "중단", review: "병합 필요", discarded: "버림" };
export type Outcome = JournalEntry["outcome"] | "review" | "discarded";
export function outcomeOf(e: JournalEntry): Outcome {
  const task = taskById(e.taskId);
  if (task && discarded(task)) return "discarded";
  if (e.outcome !== "done") return e.outcome;
  return task && awaitsMerge(task) ? "review" : "done";
}

export { agoIn } from "../ui/bits";

export function stampOf(at: number) {
  const d = new Date(at);
  const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return d.toLocaleString(lang() === "en" ? "en-US" : "ko-KR", { year, month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

export function citePath(m: Memory, c: string) {
  if (c.startsWith("/") || c.startsWith("~")) return bookPath(c);
  const root = m.project ? bookPath(m.project) : m.space ? bookPath(bookSpaces().find((s) => s.id === m.space)?.folder ?? "") : "";
  return root ? `${root.replace(/\/$/, "")}/${c.replace(/^\.\//, "")}` : c;
}

export function learnedIn(m: Memory): JournalEntry | undefined {
  const list = bookJournal();
  return list.find((e) => e.learned?.includes(m.id)) ?? (m.taskId ? list.find((e) => e.taskId === m.taskId) : undefined);
}

export function Badges(props: { m: Memory; globs?: boolean; cites?: boolean }) {
  const m = () => props.m;
  return (
    <span class="mb">
      <Show when={m().paths?.length}>
        <span class="mb-i mb-path" title={m().paths!.join("\n")}>
          <Icon name="route" size={12} />
          <Show when={props.globs}><span class="mb-glob">{m().paths![0]}{m().paths!.length > 1 ? ` +${m().paths!.length - 1}` : ""}</span></Show>
        </span>
      </Show>
      <Show when={m().skill}><span class="mb-i" title={`${t("스킬")} · ${m().skill}`}><Icon name="skill" size={12} /></span></Show>
      <Show when={props.cites && m().cites?.length}><span class="mb-i" title={m().cites!.join("\n")}><Icon name="file" size={12} /></span></Show>
      <Show when={userOwned(m())}><span class="mb-i mb-user" title={t("직접 쓴 메모리")} aria-label={t("직접 쓴 메모리")} role="img"><Icon name="lock" size={12} /></span></Show>
    </span>
  );
}
