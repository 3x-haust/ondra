import { createSignal, Show } from "solid-js";
import type { Status, Task, ToolKind } from "../state/types";
import { linkMenu, openLink } from "./links";
import { lang, t } from "../i18n";
import { cutTitle } from "../engine/describe";

export const statusLabel: Record<Status, string> = {
  running: "진행 중",
  waiting: "응답 필요",
  queued: "대기",
  done: "완료",
  paused: "일시정지",
  failed: "실패",
};

export const priorityLabel = ["긴급", "높음", "보통", "낮음"] as const;

export function IssueTag(props: { t: Task }) {
  return (
    <Show when={props.t.issue}>
      {(i) => (
        <span
          class="issue-tag"
          role="link"
          title={t("GitHub에서 #{n} 열기", { n: i().n })}
          onClick={(e) => (e.stopPropagation(), void openLink(i().url, { event: e }))}
          onContextMenu={linkMenu(i().url)}
        >
          #{i().n}
        </span>
      )}
    </Show>
  );
}

export { newTaskOpen, setNewTaskOpen } from "../state/ui";

export function titleOf(text: string, max = 80): string {
  return cutTitle((text.split("\n").find((l) => l.trim()) ?? text).trim(), max);
}

export const taskTitle = (x: Task) => (x.lens ? t(x.title) : x.title);

export function endedAt(x: Task): number | undefined {
  const w = x.worktree?.state;
  const at = w === "merged" ? x.mergedAt : w === "discarded" ? x.discardedAt : undefined;
  return at ?? x.finishedAt;
}

const [tick, setTick] = createSignal(Date.now());
setInterval(() => setTick(Date.now()), 1000);
export const now = tick;
export const soon = tick;

const locale = () => (lang() === "en" ? "en-US" : "ko-KR");

export function short(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("{n}초", { n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return t("{n}분", { n: m });
  return t("{h}시간 {m}분", { h: Math.floor(m / 60), m: m % 60 });
}

export function long(ms: number) {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return t("{n}초", { n: Math.max(1, sec) });
  const m = Math.round(sec / 60);
  if (m < 60) return t("{n}분", { n: m });
  return m % 60 ? t("{h}시간 {m}분", { h: Math.floor(m / 60), m: m % 60 }) : t("{n}시간", { n: m / 60 });
}

export function ago(at?: number) {
  if (!at) return "";
  const m = Math.max(0, Math.floor((soon() - at) / 60_000));
  if (m < 1) return t("방금");
  if (m < 60) return t("{n}분 전", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("{n}시간 전", { n: h });
  const d = Math.floor(h / 24);
  if (d === 1) return t("어제|ago");
  return d < 30 ? t("{n}일 전", { n: d }) : new Date(at).toLocaleDateString(locale(), { month: "short", day: "numeric" });
}

export function agoIn(at?: number) {
  const s = ago(at);
  return s === t("방금") ? t("방금|inline") : s;
}

export function midTrim(s: string, max: number) {
  if (s.length <= max) return s;
  const tail = Math.ceil((max - 1) * 0.6);
  return `${s.slice(0, max - 1 - tail)}…${s.slice(s.length - tail)}`;
}

export function tokens(n: number) {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function compact(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 1) return t("방금 시작");
  if (m < 60) return t("{n}분째", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("{n}시간째", { n: h });
  return t("{n}일째", { n: Math.floor(h / 24) });
}

export function clock(at: number) {
  return new Date(at).toLocaleTimeString(locale(), { hour: "numeric", minute: "2-digit" });
}

export function stamp(at: number) {
  const d = new Date(at);
  const time = clock(at);
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(locale(), { month: lang() === "en" ? "short" : "long", day: "numeric" })} ${time}`;
}

export function ctxShare(used: number, of: number) {
  const p = of ? (used / of) * 100 : 0;
  return p <= 0 ? "0%" : p < 1 ? "<1%" : `${Math.round(p)}%`;
}

export const TOOL_VERB: Record<ToolKind, [string, string]> = {
  read: ["읽는 중", "읽음"],
  search: ["찾는 중", "찾음"],
  edit: ["수정 중", "수정함"],
  write: ["만드는 중", "만듦"],
  bash: ["실행 중", "실행함"],
  browser: ["브라우저 쓰는 중", "브라우저 씀"],
  desktop: ["앱 조작 중", "앱 조작함"],
  test: ["테스트 중", "테스트 돌림"],
  other: ["도구 쓰는 중", "도구 씀"],
};
