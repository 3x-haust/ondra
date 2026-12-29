import { Mark, openJobs, Working } from "./WorkTabs";
import { JobPeek, peekJob, peekProject } from "./JobPeek";
import { routineOf } from "../engine/routines";
import { messagesIn } from "../state/shared";
import { UpdateButton } from "../ui/UpdateButton";
import { switchSpace } from "../state/workspace";
import { MacBar } from "../ui/MacBar";
import { createEffect, createMemo, createRoot, createSignal, For, Match, onCleanup, Show, Switch, type JSX } from "solid-js";
import { inSpace, peek, put } from "../state/viewState";
import { taskDiff, discarded, endTime } from "../state/progress";
import { stale } from "../state/fold";
import { AGENT_CHAT, addProject, agentDecisions, decisionsIn, deviceSpaces, spaceById, moveProject, projectsShown, removeProject, renameProject, kidsOf, state, taskById, tasksShown, listed, agentListed, carriedOn, lineHead, allTasks, updateTask } from "../state/store";
import { agentName } from "../state/agentName";
import { mirror, splitProjectId, splitSpaceId } from "../state/mirror";
import { pickFolder, revealPath, revealLabel } from "../lib/native";
import { revealOn } from "../engine/far";
import { expand } from "../engine/rpc";
import { confirmAsk, ctxFor, onRename, openMenuAt, openTaskMenu, type MenuEntry } from "../ui/taskMenu";
import type { Project, Task } from "../state/types";
import { paneTyped, workTabs, goMain, hoverTask, openTask, hoverOn, setPaletteMode, setPaletteOpen, setSidebarHidden, openView, setView, showSidebar, sidebarAway, toast, view } from "../state/ui";
import { hideHostProject, showHostProject } from "../engine/hosts";
import { primaryKey, shortcutHint, type ShortcutId } from "../lib/shortcuts";
import { ago, compact, newTaskOpen, soon, taskTitle } from "../ui/bits";
import { drag, openInSplit, setSidebarDrop, sideDrop, startTaskDrag, type SideDrop } from "./PaneControls";
import { inPinOrder, pinOrder, placedAt, setPinOrder } from "../state/pins";
import { AgentFace } from "../ui/AgentFace";
import { Icon } from "../ui/Icon";
import { OndraMark } from "../ui/OndraMark";
import { Fold } from "../ui/Fold";
import { archiveTask, readLine, togglePin } from "../engine/tasks";
import { t as tr } from "../i18n";

export { bucket, needsYou } from "../state/needs";
import { bucket, needsYou, unseen, type Bucket } from "../state/needs";

function forkOrder(space: string): Task[] {
  const order: Bucket[] = ["you", "failed", "review", "work", "done"];
  return tasksShown(space as Task["space"])
    .filter((t) => !t.parentId && !t.answer && !t.agent)
    .sort((a, b) => order.indexOf(bucket(a)) - order.indexOf(bucket(b)) || (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));
}

export function changes(t: Task) {
  return taskDiff(t);
}


const openId = () => {
  const v = view();
  return v.name === "task" || v.name === "changes" ? v.id : undefined;
};
const openTop = () => {
  let t = openId() ? taskById(openId()!) : undefined;
  while (t?.parentId) t = taskById(t.parentId);
  return t?.id;
};
const openRoot = () => {
  let t = openTop() ? taskById(openTop()!) : undefined;
  return t && lineHead(t).id;
};

const followers = createRoot(() =>
  createMemo(() => {
    const m = new Map<string, Task[]>();
    for (const x of allTasks()) {
      const up = listed(x) || agentListed(x) ? carriedOn(x) : undefined;
      if (!up) continue;
      const l = m.get(up.id);
      if (l) l.push(x);
      else m.set(up.id, [x]);
    }
    return m;
  }),
);
function followUps(t: Task): Task[] {
  const by = followers();
  if (!by.has(t.id)) return [];
  const out: Task[] = [];
  const seen = new Set([t.id]);
  let ring = [t.id];
  while (ring.length) {
    const next: string[] = [];
    for (const id of ring)
      for (const x of by.get(id) ?? []) {
        if (seen.has(x.id)) continue;
        seen.add(x.id);
        out.push(x);
        next.push(x.id);
      }
    ring = next;
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}
const going = (t: Task) => t.status === "running" || t.status === "waiting" || t.status === "queued" || t.status === "paused";
const lineOf = (t: Task) => [t, ...followUps(t)];

const DONE_FOR = 10 * 60_000;
const ended = (t: Task) => (t.status === "done" && t.worktree?.state !== "open") || discarded(t);


export type GlyphKind = "failed" | "waiting" | "inreview" | "running" | "paused" | "queued" | "done" | "discarded";
export function glyphOf(x: Task): GlyphKind {
  const b = bucket(x);
  if (discarded(x)) return "discarded";
  if (x.status === "failed") return "failed";
  if (b === "you") return "waiting";
  if (b === "review") return "inreview";
  if (x.status === "running") return "running";
  if (x.status === "paused" || x.status === "queued") return x.status;
  return "done";
}
export function GlyphMark(props: { g: GlyphKind; class?: string }) {
  return (
    <span class={`sb-glyph ${props.g} ${props.class ?? ""}`} aria-hidden="true">
      <svg viewBox="0 0 16 16">
        <Switch fallback={<circle cx="8" cy="8" r="6" stroke-dasharray="2 2.7" />}>
          <Match when={props.g === "running"}><circle class="track" cx="8" cy="8" r="6" /><path class="turn" d="M8 2a6 6 0 0 1 6 6" /></Match>
          <Match when={props.g === "done"}><circle class="disc" cx="8" cy="8" r="7" /><path class="cut" d="m5.2 8.2 2 2 3.7-4.2" /></Match>
          <Match when={props.g === "failed"}><circle class="disc" cx="8" cy="8" r="7" /><path class="cut" d="m5.9 5.9 4.2 4.2m0-4.2-4.2 4.2" /></Match>
          <Match when={props.g === "waiting"}><circle class="disc" cx="8" cy="8" r="7" /><path class="cut" d="M8 4.8v3.6m0 2.7v.05" /></Match>
          <Match when={props.g === "inreview"}><circle cx="8" cy="8" r="6" /><path class="disc" d="M8 4.8a3.2 3.2 0 1 1-3.2 3.2H8Z" /></Match>
          <Match when={props.g === "paused"}><circle cx="8" cy="8" r="6" /><path d="M6.6 6.2v3.6m2.8-3.6v3.6" /></Match>
          <Match when={props.g === "discarded"}><circle cx="8" cy="8" r="6" /><path d="m3.9 12.1 8.2-8.2" /></Match>
        </Switch>
      </svg>
    </span>
  );
}
export function Glyph(props: { t: Task; class?: string }) {
  return <GlyphMark g={glyphOf(props.t)} class={props.class} />;
}

export function stateMeta(x: Task, kid = false): { text: string; tone: "bad" | "ask" | "review" | "idle" | "live" | "done" } {
  const b = bucket(x);
  if (discarded(x)) return { text: tr("버림"), tone: "idle" };
  if (x.status === "failed") return { text: tr("실패"), tone: "bad" };
  if (x.status === "waiting" || (b === "you" && !kid)) return { text: tr("응답 필요"), tone: "ask" };
  if (b === "review") return { text: tr("병합 필요"), tone: "review" };
  if (x.status === "queued") return { text: tr("대기"), tone: "idle" };
  if (x.status === "paused") return { text: tr("일시정지"), tone: "idle" };
  if (x.status === "running") return { text: x.startedAt ? (soon() - x.startedAt < 60_000 ? tr("방금") : compact(soon() - x.startedAt)) : "", tone: "live" };
  const pr = x.status === "done" && x.worktree?.state === "open" ? /\/pull\/(\d+)/.exec(x.worktree.pr ?? "")?.[1] : undefined;
  if (pr) return { text: `PR #${pr}`, tone: "done" };
  return { text: ago(endTime(x)), tone: "done" };
}

const isPinned = (t: Task) => lineOf(t).some((x) => x.pinned);
function setPin(t: Task, on: boolean) {
  if (!on) lineOf(t).forEach((x) => x.pinned && togglePin(x.id));
  else if (!isPinned(t)) togglePin(t.id);
}

function JobActs(props: { t: Task }) {
  const pinned = () => isPinned(props.t);
  const pin = () => (pinned() ? tr("고정 해제") : tr("고정"));
  const file = () => (props.t.archived ? tr("보관 해제") : tr("보관"));
  return (
    <span class="sb-acts">
      <Show when={!props.t.archived}>
        <span class="sb-act" classList={{ on: pinned() }} role="button" aria-pressed={pinned()} title={pin()} aria-label={pin()} onClick={(e) => (e.stopPropagation(), setPin(props.t, !pinned()))}>
          <Icon name="pin" size={14} fill={pinned()} />
        </span>
      </Show>
      <span class="sb-act" role="button" title={file()} aria-label={file()} onClick={(e) => (e.stopPropagation(), archiveTask(props.t.id, !props.t.archived))}>
        <Icon name="archive" size={14} />
      </span>
    </span>
  );
}

function Row(props: { t: Task; kid?: boolean; follow?: boolean; index: number }) {
  const t = () => props.t;
  const kids = () => [...kidsOf(t().id)].sort((a, b) => a.createdAt - b.createdAt);
  const ups = () => (props.kid || props.follow ? [] : followUps(t()));
  const nested = () => kids().length + ups().length;
  const open = () => fold(`t:${t().id}`);
  const setOpen = (v: boolean) => setFold(`t:${t().id}`, v);
  const holdsOpen = () => openId() !== t().id && (openTop() === t().id || (ups().length > 0 && openRoot() === t().id));
  const showKids = () =>
    open() ??
    (holdsOpen() ||
      kids().some((k) => k.status === "waiting" || k.status === "failed") ||
      ups().some((f) => !ended(f) || needsYou(f)));
  const liveUp = () => [...ups()].reverse().find(going);
  const face = () => (!showKids() && !going(t()) && liveUp()) || t();
  const foldTip = () => {
    if (showKids()) return tr("접기");
    if (!ups().length) return tr("서브에이전트 {n}개", { n: kids().length });
    if (!kids().length) return tr("이어진 작업 {n}개", { n: ups().length });
    return `${tr("이어진 작업 {n}개", { n: ups().length })} · ${tr("서브에이전트 {n}개", { n: kids().length })}`;
  };
  const tone = () => stateMeta(face(), props.kid).tone;
  const meta = () => (props.kid && tone() === "done" ? "" : stateMeta(face(), props.kid).text);
  return (
    <>
      <button
        class="sb-row"
        classList={{ [`tone-${tone()}`]: true, menu: ctxFor() === `task:${t().id}`, on: openId() === t().id || openId() === face().id, kid: props.kid, follow: props.follow, shut: ups().length > 0 && !showKids(), hot: hoverTask() === t().id, past: ended(t()) }}
        style={{ "--i": props.index }}
        data-task={t().id}
        onClick={(e) => (e.altKey || primaryKey(e) ? void openInSplit(face().id) : openTask(face().id))}
        onPointerDown={(e) => startTaskDrag(e, t().id)}
        {...hoverOn(() => (props.kid ? t().parentId! : t().id))}
        onContextMenu={(e) => {
          e.preventDefault();
          openTaskMenu(t().id, e);
        }}
        {...peekJob(face)}
      >
        <Show when={!((props.kid || props.follow) && glyphOf(face()) === "done")} fallback={<span class="sb-glyph sb-glyph-none" aria-hidden="true" />}>
          <Glyph t={face()} />
        </Show>
        <Show when={!props.kid && routineOf(t())}><Icon name="repeat" size={12} class="sb-rt" /></Show>
        <span class="sb-title">{taskTitle(t())}</span>
        <Show when={!props.kid && nested()}>
          <span
            class="sb-kids"
            classList={{ open: showKids() }}
            role="button"
            aria-expanded={showKids()}
            title={foldTip()}
            onClick={(e) => {
              e.stopPropagation();
              setOpen(!showKids());
            }}
          >
            {nested()}
            <Icon name="chevron" size={12} class="sb-kids-chev" />
          </span>
        </Show>
        <span class="sb-trail" classList={{ acts: !props.kid }}>
          <span class="sb-meta">
            <Show when={t().pinned && !props.kid}><Icon name="pin" size={12} class="sb-pin" fill /></Show>
            {meta()}
          </span>
          <Show when={!props.kid}>
            <JobActs t={t()} />
          </Show>
        </span>
      </button>
      <Show when={!props.kid && showKids() && kids().length}>
        <div class="sb-kid-list">
          <For each={kids()}>{(k, i) => <Row t={k} kid index={i()} />}</For>
        </div>
      </Show>
      <Show when={showKids() && ups().length}>
        <div class="sb-follow-list">
          <For each={ups()}>{(f, i) => <Row t={f} follow index={i()} />}</For>
        </div>
      </Show>
    </>
  );
}

function reveal(p: Project) {
  const far = splitProjectId(p.id);
  void (far ? revealOn(far.host, p.folder) : revealPath(expand(p.folder)));
}

function projectMenu(id: string): MenuEntry[] {
  const p = projectsShown(state.space).find((x) => x.id === id);
  if (!p) return [];
  const n = tasksShown(p.space).filter((t) => t.project === p.id && !t.parentId && !t.answer).length;
  const far = splitProjectId(p.id);
  if (far)
    return [
      { id: "open", label: tr("열기"), icon: "arrow", run: () => goMain(p.id) },
      { id: "new", label: tr("새 대화"), icon: "compose", run: () => void import("./MainView").then((m) => m.startNewTask(p.id)) },
      "sep",
      {
        id: "hide",
        label: tr("목록에서 숨기기"),
        icon: "eyeOff",
        run: () => {
          hideHostProject(far.host, far.id);
          toast(tr("{name} 프로젝트를 숨겼어요", { name: p.name }), "info", { label: tr("다시 보이기"), run: () => showHostProject(far.host, far.id) });
        },
      },
      { id: "finder", label: tr("그 기기에서 위치 보기"), icon: "folder", run: () => reveal(p) },
    ];
  return [
    { id: "open", label: tr("열기"), icon: "arrow", run: () => goMain(p.id) },
    { id: "new", label: tr("새 대화"), icon: "compose", run: () => void import("./MainView").then((m) => m.startNewTask(p.id)) },
    "sep",
    { id: "rename", label: tr("이름 바꾸기"), icon: "pencil", run: () => setRenamingProject(p.id) },
    { id: "finder", label: revealLabel(), icon: "folder", run: () => reveal(p) },
    "sep",
    {
      id: "remove",
      label: tr("목록에서 제거"),
      icon: "trash",
      danger: true,
      run: () =>
        confirmAsk({
          title: tr("{name} 프로젝트를 목록에서 제거할까요?", { name: p.name }),
          body: n ? tr("폴더와 작업 {n}개는 그대로 남아요", { n }) : tr("폴더는 그대로 남아요"),
          action: tr("제거"),
          danger: true,
          run: () => {
            const v = view();
            if (v.name === "main" && v.project === p.id) goMain();
            removeProject(p.id);
          },
        }),
    },
  ];
}
const [renamingProject, setRenamingProject] = createSignal<string | null>(null);

const [dragProj, setDragProj] = createSignal<{ id: string; to: number } | null>(null);
let dragFrom: { id: string; y: number; pointer: number } | undefined;
let justDragged = false;
function projDown(e: PointerEvent, id: string) {
  if (e.button !== 0 || renamingProject() === id) return;
  dragFrom = { id, y: e.clientY, pointer: e.pointerId };
}
function projMove(e: PointerEvent & { currentTarget: HTMLElement }) {
  if (!dragFrom || e.pointerId !== dragFrom.pointer) return;
  if (!dragProj()) {
    if (Math.abs(e.clientY - dragFrom.y) < 5) return;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  const id = dragFrom.id;
  const others = [...document.querySelectorAll<HTMLElement>(".sb-projects [data-project]")].filter((r) => r.dataset.project !== id);
  const to = others.filter((r) => {
    const b = r.getBoundingClientRect();
    return b.top + b.height / 2 < e.clientY;
  }).length;
  setDragProj({ id, to });
}
function projUp() {
  const d = dragProj();
  dragFrom = undefined;
  setDragProj(null);
  if (!d) return;
  justDragged = true;
  setTimeout(() => (justDragged = false), 0);
  moveProject(state.space, d.id, d.to);
}
function dropAt(id: string): "above" | "below" | undefined {
  const d = dragProj();
  if (!d || d.id === id) return undefined;
  const others = projectsShown(state.space).filter((x) => x.id !== d.id);
  if (others[d.to]?.id === id) return "above";
  if (d.to >= others.length && others[others.length - 1]?.id === id) return "below";
  return undefined;
}

const [renaming, setRenaming] = createSignal<string | null>(null);
export { renaming, setRenaming };
onRename((id) => setRenaming(id));

function rowKeys(e: KeyboardEvent) {
  const row = (e.target as HTMLElement).closest<HTMLElement>(".sb-row");
  if (!row || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const rows = [...document.querySelectorAll<HTMLElement>(".sidebar .sb-row")].filter((r) => r.offsetParent !== null);
    const next = rows[rows.indexOf(row) + (e.key === "ArrowDown" ? 1 : -1)];
    if (next) (e.preventDefault(), next.focus(), next.scrollIntoView({ block: "nearest" }));
    return;
  }
  const id = row.dataset.task;
  const proj = row.dataset.project;
  if (proj && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
    e.preventDefault();
    setFold(`p:${proj}`, e.key === "ArrowRight");
  } else if (e.key === "F2" && (id || proj)) {
    e.preventDefault();
    if (id) (openTask(id), setRenaming(id));
    else setRenamingProject(proj!);
  } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const at = new DOMRect(r.left + 24, r.top, 0, r.height);
    if (id) openTaskMenu(id, at, true);
    else if (proj) openMenuAt(`project:${proj}`, () => projectMenu(proj), at, true);
  }
}

const fold = (k: string): boolean | undefined => peek(inSpace(state.space, `fold/${k}`)) as boolean | undefined;
const setFold = (k: string, v: boolean) => put(inSpace(state.space, `fold/${k}`), v);
try {
  const old = JSON.parse(localStorage.getItem("ondra.sidebar.fold") ?? "null") as Record<string, boolean> | null;
  if (old) {
    for (const [k, v] of Object.entries(old)) {
      const m = /^([^:]+|h:[0-9a-f]{64}:[^:]+):(.+)$/.exec(k);
      if (m && typeof v === "boolean" && peek(inSpace(m[1], `fold/${m[2]}`)) === undefined) put(inSpace(m[1], `fold/${m[2]}`), v, { quiet: true });
    }
    localStorage.removeItem("ondra.sidebar.fold");
  }
} catch {
}

function Head(props: { id: string; label: string; count?: number; on?: boolean; shut?: boolean; children?: any }) {
  const shut = () => fold(props.id) ?? !!props.shut;
  return (
    <div class="sb-head" classList={{ on: !!props.on }} data-head={props.id}>
      <button class="sb-head-btn" classList={{ shut: shut() }} onClick={() => setFold(props.id, !shut())} aria-expanded={!shut()}>
        {props.label}
        <Icon name="chevron" size={12} class="sb-head-chev" />
        <Show when={shut() && props.count}><span class="sb-head-n">{props.count}</span></Show>
      </button>
      <span class="spacer" />
      {props.children}
    </div>
  );
}

function jobList(all: () => readonly Task[], inList: (t: Task) => boolean) {
  const every = createMemo(() => all().filter(inList));
  const latest = (t: Task) => Math.max(...lineOf(t).map((x) => x.startedAt ?? x.createdAt));
  const roots = createMemo(() =>
    every()
      .filter((t) => !carriedOn(t))
      .sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || latest(b) - latest(a)),
  );
  const underArchived = (t: Task) =>
    [t.follows, t.group].some((id) => {
      const p = id && id !== t.id ? taskById(id) : undefined;
      return !!p && p.archived && !p.parentId && p.space === t.space && p.project === t.project;
    });
  const inArchive = (t: Task) => !t.parentId && t.archived && inList({ ...t, archived: false }) && !underArchived(t);
  const archived = createMemo(() => all().filter(inArchive).sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt)));
  const old = (t: Task) => lineOf(t).every((x) => stale(x, soon()) || (!x.pinned && ended(x) && (x.finishedAt ?? x.createdAt) < soon() - DONE_FOR));
  const olds = createMemo(() => new Set(roots().filter(old).map((t) => t.id)));
  const isOld = (t: Task) => olds().has(t.id);
  const shown = createMemo(() => roots().filter((t) => !isOld(t)));
  return { every, roots, archived, isOld, shown, latest };
}

export function AgentJobs(props: { space: Task["space"]; empty: JSX.Element }) {
  const [showArchived, setShowArchived] = createSignal(false);
  const [many, setMany] = createSignal(20);
  const { roots, archived } = jobList(() => tasksShown(props.space), agentListed);
  const active = createMemo(() => roots().filter((t) => lineOf(t).some((x) => !ended(x))));
  const past = createMemo(() => roots().filter((t) => !active().includes(t)));
  return (
    <Show when={roots().length || archived().length} fallback={props.empty}>
      <Show when={active().length}>
        <section class="ag-group">
          <h2><span>{tr("하는 중")}</span></h2>
          <For each={active()}>{(t) => <AgentJob t={t} />}</For>
        </section>
      </Show>
      <Show when={past().length}>
        <section class="ag-group">
          <h2><span>{tr("끝난 일")}</span></h2>
          <For each={past().slice(0, many())}>{(t) => <AgentJob t={t} />}</For>
          <Show when={past().length > many()}>
            <button class="ag-row ag-more" onClick={() => setMany(many() + 20)}>{tr("더 보기")}</button>
          </Show>
        </section>
      </Show>
      <Show when={archived().length}>
        <section class="ag-group">
          <button class="ag-row ag-more" aria-expanded={showArchived()} onClick={() => setShowArchived(!showArchived())}>{tr("보관함 {n}개", { n: archived().length })}</button>
          <Show when={showArchived()}><For each={archived()}>{(t) => <AgentJob t={t} />}</For></Show>
        </section>
      </Show>
    </Show>
  );
}

export function AgentJob(props: { t: Task }) {
  const face = createMemo(() => faceOf(props.t));
  const where = () => projectsShown(props.t.space).find((p) => p.id === props.t.project)?.name;
  const said = () => (face().status === "running" ? "" : face().status === "done" ? face().summary : stateMeta(face()).text);
  return (
    <button
      class="ag-row"
      classList={{ menu: ctxFor() === `task:${face().id}` }}
      data-task={face().id}
      onClick={(e) => (e.altKey || primaryKey(e) ? void openInSplit(face().id) : openTask(face().id))}
      onContextMenu={(e) => (e.preventDefault(), openTaskMenu(face().id, e))}
    >
      <span class="ag-text">
        <b>{taskTitle(props.t)}</b>
        <Show when={[where(), said()].some(Boolean)}><span>{[where(), said()].filter(Boolean).join(" · ")}</span></Show>
      </span>
      <span class="wtab-end"><Mark t={face()} /></span>
    </button>
  );
}

function RailItem(props: { icon: string; label: string; keys?: ShortcutId; on?: boolean; busy?: boolean; ask?: boolean; onClick: () => void }) {
  return (
    <button class="sb-rail-btn" classList={{ on: !!props.on }} data-shortcut={props.keys} title={[props.label, props.keys && shortcutHint(props.keys)].filter(Boolean).join(" ")} aria-label={props.label} aria-current={props.on ? "page" : undefined} onClick={props.onClick}>
      <Icon name={props.icon} size={18} />
      <Show when={props.ask || props.busy}><i classList={{ ask: !!props.ask }} /></Show>
    </button>
  );
}

const URGENT = ["bad", "ask", "live", "review", "idle", "done"];
const urgency = (t: Task) => (unseen(t) ? URGENT.indexOf("review") + 0.5 : URGENT.indexOf(stateMeta(t).tone));

const lineShown = (t: Task) => lineOf(t).filter((x) => x === t || !x.archived);
const faceOf = (t: Task) => lineShown(t).sort((a, b) => urgency(a) - urgency(b))[0];
const held = (t: Task) => t.id === openRoot() || lineOf(t).some((x) => openJobs().has(x.id) || needsYou(x) || unseen(x) || x.status === "running");

function ChatJobs(props: { jobs: Task[]; where?: boolean }) {
  const [many, setMany] = createSignal(5);
  const rows = createMemo<Task[]>(() => props.jobs.filter((t, i) => i < many() || held(t)), [], { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });
  return (
    <div class="sb-talks">
      <For each={rows()}>{(t) => <TalkRow t={t} where={props.where} />}</For>
      <Show when={props.jobs.length > rows().length}>
        <button class="sb-older" onClick={() => setMany(many() + 20)}>{tr("더 보기")}</button>
      </Show>
    </div>
  );
}

function TalkRow(props: { t: Task; where?: boolean; drop?: "above" | "below" }) {
  let el!: HTMLButtonElement;
  const line = createMemo(() => lineShown(props.t));
  const face = createMemo(() => faceOf(props.t));
  const target = () => (needsYou(face()) || face().status === "running" || unseen(face()) ? face() : line()[line().length - 1]);
  const on = () => openRoot() === props.t.id;
  createEffect(() => {
    if (!on()) return;
    const box = el.closest(".sb-scroll")?.getBoundingClientRect();
    const me = el.getBoundingClientRect();
    if (box && (me.bottom < box.top || me.top > box.bottom)) el.scrollIntoView({ block: "nearest" });
  });
  return (
    <button
      ref={el}
      class="sb-row sb-talk"
      classList={{ on: on(), menu: ctxFor() === `task:${target().id}`, lifted: drag()?.id === props.t.id, "drop-above": props.drop === "above", "drop-below": props.drop === "below" }}
      aria-current={on() ? "page" : undefined}
      data-task={target().id}
      data-root={props.t.id}
      {...peekJob(target, () => taskTitle(props.t))}
      onClick={(e) => (e.altKey || primaryKey(e) ? void openInSplit(target().id) : openTask(target().id))}
      onPointerDown={(e) => startTaskDrag(e, props.t.id, target().id)}
      onContextMenu={(e) => (e.preventDefault(), openTaskMenu(target().id, e))}
    >
      <span class="wtab-name">{taskTitle(props.t)}</span>
      <Show when={props.where && projectOf(props.t)}>{(p) => <span class="sb-where">{p().name}</span>}</Show>
      <span class="sb-trail acts">
        <span class="sb-meta"><span class="wtab-end"><Mark t={face()} /></span></span>
        <JobActs t={props.t} />
      </span>
    </button>
  );
}

const projectOf = (t: Task) => projectsShown(t.space).find((p) => p.id === t.project);

const dayStart = (back = 0) => { const d = new Date(soon()); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back).getTime(); };
function Activity(props: { jobs: Task[]; latest: (t: Task) => number }) {
  const groups = createMemo(() => {
    const out: Record<"ask" | "live" | "fresh" | "today" | "yesterday" | "older", Task[]> = { ask: [], live: [], fresh: [], today: [], yesterday: [], older: [] };
    for (const t of props.jobs) {
      const f = faceOf(t);
      const at = Math.max(endTime(f), props.latest(t));
      const k = needsYou(f) ? "ask" : f.status === "running" || f.status === "queued" ? "live" : unseen(f) ? "fresh" : at >= dayStart() ? "today" : at >= dayStart(1) ? "yesterday" : "older";
      out[k].push(t);
    }
    return out;
  });
  const LABEL = [["ask", "확인할 일"], ["live", "진행 중"], ["fresh", "새 결과"], ["today", "오늘"], ["yesterday", "어제"], ["older", "이전"]] as const;
  return (
    <For each={LABEL}>
      {([k, label]) => (
        <Show when={groups()[k].length}>
          <Head id={`act-${k}`} label={tr(label)} count={groups()[k].length}>
            <Show when={k === "fresh"}>
              <button class="icon-btn xs" title={tr("모두 읽음")} aria-label={tr("모두 읽음")} onClick={() => groups().fresh.forEach((t) => lineOf(t).forEach((x) => unseen(x) && readLine(x.id)))}>
                <Icon name="check" size={14} />
              </button>
            </Show>
          </Head>
          <Fold open={!fold(`act-${k}`)} class="sb-recent">
            <ChatJobs jobs={groups()[k]} where />
          </Fold>
        </Show>
      )}
    </For>
  );
}
export const activityOn = () => !!peek(inSpace(state.space, "activity"));
export const toggleActivity = () => (showSidebar(), put(inSpace(state.space, "activity"), !activityOn()));

export function Sidebar() {
  const { roots, archived, latest } = jobList(() => tasksShown(state.space), listed);
  const filed = (t: Task) => !!t.project && projectsShown(state.space).some((p) => p.id === t.project);
  const pins = createMemo(() => inPinOrder(roots().filter(isPinned), pinOrder(state.space)));
  const loose = createMemo(() => roots().filter((t) => !filed(t) && !isPinned(t)));
  const recentFirst = () => peek(inSpace(state.space, "projectSort")) === "recent";
  const projects = createMemo(() => {
    const list = projectsShown(state.space);
    if (!recentFirst()) return list;
    const at = new Map(list.map((p) => [p.id, Math.max(0, ...roots().filter((t) => t.project === p.id).map(latest))]));
    return [...list].sort((a, b) => at.get(b.id)! - at.get(a.id)!);
  });
  const sortMenu = (): MenuEntry[] => [
    { id: "own", label: tr("직접 정한 순서"), icon: "sort", checked: !recentFirst(), run: () => put(inSpace(state.space, "projectSort"), "own") },
    { id: "recent", label: tr("최근 순"), icon: "clock", checked: recentFirst(), run: () => put(inSpace(state.space, "projectSort"), "recent") },
  ];
  const pinSpot = (i: number): "above" | "below" | undefined => {
    const d = sideDrop();
    if (d?.kind !== "pin") return undefined;
    const rest = pins().filter((t) => t.id !== drag()?.id);
    const at = rest.findIndex((t) => t.id === pins()[i].id);
    return at < 0 ? undefined : d.to === at ? "above" : d.to === rest.length && at === rest.length - 1 ? "below" : undefined;
  };
  setSidebarDrop({
    at: (id, x, y): SideDrop | null => {
      const box = document.querySelector<HTMLElement>(".sb-scroll");
      const t = roots().find((r) => r.id === id);
      const b = box?.getBoundingClientRect();
      if (!box || !t || !b || x < b.left || x > b.right || y < b.top || y > b.bottom || activityOn()) return null;
      const head = box.querySelector("[data-head='projects']")?.getBoundingClientRect();
      if (head && y < head.top) {
        const rows = [...box.querySelectorAll<HTMLElement>(".sb-pins [data-root]")].filter((r) => r.dataset.root !== id);
        return { kind: "pin", to: rows.filter((r) => { const q = r.getBoundingClientRect(); return q.top + q.height / 2 < y; }).length };
      }
      const over = [...box.querySelectorAll<HTMLElement>("[data-block]")].find((r) => { const q = r.getBoundingClientRect(); return y >= q.top && y <= q.bottom; })?.dataset.block;
      if (over && !filed(t) && !t.host && !projectsShown(state.space).find((p) => p.id === over)?.host) return { kind: "project", id: over };
      return isPinned(t) ? { kind: "unpin" } : null;
    },
    drop: (id, to) => {
      const t = roots().find((r) => r.id === id);
      if (!t) return;
      if (to.kind === "project") return void lineOf(t).forEach((x) => updateTask(x.id, (y) => (y.project = to.id)));
      if (to.kind === "unpin") return setPin(t, false);
      setPinOrder(state.space, placedAt(pins().map((x) => x.id), id, to.to));
      setPin(t, true);
    },
  });
  onCleanup(() => setSidebarDrop(undefined));
  const onMain = () => view().name === "main" && !curProject() && !newTaskOpen();
  const waitingDraft = () => !newTaskOpen() && workTabs().some((x) => Object.entries(x.layout.panes).some(([id, p]) => !!p.draft && paneTyped(id)));
  const mainBusy = () => messagesIn(state.space).some((m) => !m.project && m.pending);
  const running = () => roots().filter((t) => t.status === "running" && !discarded(t)).length;
  const farAgent = () => { const far = splitSpaceId(state.space); return far ? mirror.hosts[far.host]?.agent : undefined; };
  const agentChat = () => messagesIn(state.space).filter((m) => m.project === AGENT_CHAT);
  const agentJobs = () => tasksShown(state.space).filter((x) => x.agent);
  const agentJobOpen = () => {
    const v = view();
    let job = v.name === "task" ? taskById(v.id) : undefined;
    while (job?.parentId) job = taskById(job.parentId);
    return !!job?.agent;
  };
  const agentShown = () => !!(splitSpaceId(state.space) ? farAgent()?.on : state.settings.agent?.on) || agentChat().length > 0 || agentJobs().length > 0;
  const agentBusy = () => agentChat().some((m) => m.pending) || agentJobs().some((x) => x.status === "running");
  const agentAsks = () => agentDecisions(state.space).length;
  const curProject = () => (view().name === "main" ? (view() as { project?: string }).project : undefined);
  const tabs = () => deviceSpaces();
  const theirs = () => !!spaceById(state.space)?.host;
  const addFolder = async () => {
    const dir = await pickFolder(tr("프로젝트 폴더 선택"));
    if (!dir) return;
    const id = addProject(state.space, dir);
    goMain(id);
  };
  return (
    <aside class="sidebar" onKeyDown={rowKeys}>
      <nav class="sb-rail" data-tauri-drag-region>
        <Show when={agentShown()}>
          <button
            class="sb-rail-btn sb-agent"
            classList={{ on: view().name === "agent" || agentJobOpen() }}
            title={agentName()}
            aria-label={agentAsks() ? `${agentName()} · ${tr("물어보는 중 {n}개", { n: agentAsks() })}` : agentName()}
            aria-current={view().name === "agent" ? "page" : undefined}
            onClick={() => openView({ name: "agent" })}
          >
            <AgentFace size={26} act={agentBusy() ? "work" : undefined} />
            <Show when={agentAsks()}><i class="ask" /></Show>
          </button>
        </Show>
        <RailItem icon="canvas" label={tr("캔버스")} keys="board" on={view().name === "board"} onClick={() => openView({ name: "board" })} />
        <RailItem icon="memory" label={tr("메모리")} keys="memory" on={view().name === "memory"} onClick={() => openView({ name: "memory" })} />
        <RailItem icon="inbox" label={tr("결과물")} keys="results" on={view().name === "results"} onClick={() => openView({ name: "results" })} />
        <RailItem icon="pr" label={tr("PR과 이슈")} on={view().name === "prs"} onClick={() => openView({ name: "prs" })} />
        <RailItem icon="phone" label={tr("디바이스")} keys="devices" on={view().name === "devices"} onClick={() => openView({ name: "devices" })} />
        <span class="spacer" data-tauri-drag-region />
        <RailItem icon="gear" label={tr("설정")} keys="settings" onClick={() => setView({ name: "settings" })} />
      </nav>
      <div class="sb-col">
      <div class="sb-top" data-tauri-drag-region>
        <span class="spacer" data-tauri-drag-region />
        <button class="icon-btn" classList={{ on: activityOn() }} data-shortcut="activity" title={`${tr("활동 보기")} ${shortcutHint("activity")}`} aria-label={tr("활동 보기")} aria-pressed={activityOn()} onClick={toggleActivity}>
          <Icon name="filter" size={16} />
        </button>
        <button class="icon-btn" data-shortcut="search" title={`${tr("검색")} ${shortcutHint("search")}`} aria-label={tr("검색")} onClick={() => { setPaletteMode("all"); setPaletteOpen(true); }}>
          <Icon name="search" size={16} />
        </button>
        <button class="icon-btn" data-shortcut="sidebar" title={`${tr("사이드바 접기")} ${shortcutHint("sidebar")}`} aria-label={tr("사이드바 접기")} onClick={() => setSidebarHidden(true)}>
          <Icon name="panelLeft" size={16} />
        </button>
      </div>
      <Show when={tabs().length > 1}>
      <div class="space-seg" style={{ "grid-template-columns": `repeat(${Math.min(3, tabs().length)}, minmax(0, 1fr))` }}>
        <For each={tabs()}>
          {(s) => (
            <button classList={{ on: state.space === s.id }} onClick={() => switchSpace(s.id)} data-shortcut={`sp-${s.id}`} aria-pressed={state.space === s.id}>
              <span class="space-name">{tr(s.label)}</span>
              <Show when={s.id !== state.space && decisionsIn(s.id).length}><i class="space-alert" /></Show>
            </button>
          )}
        </For>
      </div>
      </Show>

      <div
        class="sb-scroll"
        ref={(el) => {
          let frame = 0;
          const mark = () =>
            void (frame ||= requestAnimationFrame(() => {
              frame = 0;
              el.classList.toggle("past", el.scrollTop > 2);
              el.classList.toggle("more", el.scrollTop + el.clientHeight < el.scrollHeight - 4);
            }));
          el.addEventListener("scroll", mark, { passive: true });
          const ro = new ResizeObserver(mark);
          ro.observe(el);
          const mo = new MutationObserver(mark);
          mo.observe(el, { childList: true, subtree: true });
          onCleanup(() => (ro.disconnect(), mo.disconnect(), cancelAnimationFrame(frame)));
        }}
      >
        <div class="sb-start">
          <button class="sb-row sb-home" classList={{ on: onMain() }} aria-current={onMain() ? "page" : undefined} data-shortcut="main" onMouseDown={(e) => e.preventDefault()} onClick={() => goMain()}>
            <span class="sb-home-ic"><OndraMark size={20} /></span>
            <span class="sb-title">{tr("메인")}</span>
            <Show when={running() > 1}><span class="sb-live">{running()}</span></Show>
            <Show when={mainBusy() || running()}><span class="wtab-end"><Working /></span></Show>
          </button>
          <button class="sb-new" classList={{ on: !!newTaskOpen() && view().name === "main", draft: waitingDraft() }} data-shortcut="newTab" aria-label={tr("새 대화")} title={`${waitingDraft() ? tr("쓰던 대화 이어 쓰기") : tr("새 대화")} ${shortcutHint("newTab")}`} onClick={() => void import("./MainView").then((m) => m.startNewTask())}>
            <Icon name="compose" size={18} />
          </button>
        </div>
        <Show when={!activityOn()} fallback={<Activity jobs={roots()} latest={latest} />}>
        <Fold open={pins().length > 0 || (sideDrop()?.kind === "pin" && !pins().length)}>
          <Head id="pins" label={tr("고정")} count={pins().length}>
            <button class="icon-btn xs" title={tr("고정된 새 대화")} aria-label={tr("고정된 새 대화")} onClick={() => void import("./MainView").then((m) => m.startNewTask(undefined, undefined, true))}>
              <Icon name="compose" size={14} />
            </button>
          </Head>
          <Fold open={!fold("pins")}>
            <div class="sb-pins sb-recent" classList={{ "drop-here": sideDrop()?.kind === "pin" && !pins().length }}>
              <For each={pins()}>{(t, i) => <TalkRow t={t} drop={pinSpot(i())} />}</For>
            </div>
          </Fold>
        </Fold>
        <Head id="projects" label={tr("프로젝트")} count={projectsShown(state.space).length}>
          <Show when={projectsShown(state.space).length > 1}>
            <button class="icon-btn xs" title={tr("정렬")} aria-label={tr("정렬")} onClick={(e) => openMenuAt("projects:sort", sortMenu, e.currentTarget.getBoundingClientRect(), e.detail === 0)}>
              <Icon name="sort" size={14} />
            </button>
          </Show>
          <Show when={projectsShown(state.space).length && !theirs()}>
            <button class="icon-btn xs" title={tr("프로젝트 추가")} aria-label={tr("프로젝트 추가")} onClick={() => void addFolder()}>
              <Icon name="plus" size={14} />
            </button>
          </Show>
        </Head>
        <Fold open={!fold("projects")}>
        <div class="sb-projects">
          <For
            each={projects()}
            fallback={
              <Show when={!theirs()}>
              <button class="sb-row sb-proj sb-add" onClick={() => void addFolder()}>
                <Icon name="plus" size={16} class="sb-main-ic" />
                <span class="sb-title">{tr("프로젝트 추가")}</span>
              </button>
              </Show>
            }
          >
            {(p) => {
              const busy = () => messagesIn(state.space).some((m) => m.project === p.id && m.pending);
              const jobs = createMemo(() => roots().filter((t) => t.project === p.id && !isPinned(t)));
              const every = () => roots().filter((t) => t.project === p.id);
              const all = () => jobs().length;
              const lively = createMemo<boolean>((was) => was || curProject() === p.id || jobs().some(held), false);
              const open = () => fold(`p:${p.id}`) ?? lively();
              const face = () => jobs().map(faceOf).sort((a, b) => urgency(a) - urgency(b))[0];
              return (
                <div class="sb-block" classList={{ "drop-in": ((d) => d?.kind === "project" && d.id === p.id)(sideDrop()) }} data-block={p.id}>
                  <button
                    class="sb-row sb-proj"
                    classList={{ on: curProject() === p.id && !newTaskOpen(), has: all() > 0, open: open(), menu: ctxFor() === `project:${p.id}`, away: !!p.host && mirror.hosts[p.host]?.status !== "ok", dragging: dragProj()?.id === p.id, "drop-above": dropAt(p.id) === "above", "drop-below": dropAt(p.id) === "below" }}
                    data-project={p.id}
                    {...peekProject(
                      () => ({ project: p, jobs: every().length, waiting: every().filter((t) => needsYou(faceOf(t))).length, reveal: () => reveal(p), rename: p.host ? undefined : () => setRenamingProject(p.id) }),
                      () => renamingProject() === p.id || !!dragProj(),
                    )}
                    onPointerDown={(e) => !recentFirst() && projDown(e, p.id)}
                    onMouseDown={(e) => renamingProject() !== p.id && e.preventDefault()}
                    onPointerMove={projMove}
                    onPointerUp={projUp}
                    onPointerCancel={projUp}
                    onClick={() => { if (justDragged || renamingProject() === p.id) return; setFold(`p:${p.id}`, !(open() && curProject() === p.id && !newTaskOpen())); goMain(p.id); }}
                    aria-expanded={all() ? open() : undefined}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openMenuAt(`project:${p.id}`, () => projectMenu(p.id), e);
                    }}
                  >
                    <span class="sb-proj-ic">
                      <Icon name={open() && all() ? "folderOpen" : "folder"} size={16} />
                    </span>
                    <Show when={renamingProject() === p.id} fallback={
                      <span class="sb-title">{p.name}</span>
                    }>
                      <input
                        class="sb-rename"
                        value={p.name}
                        aria-label={tr("이름 바꾸기")}
                        ref={(el) => setTimeout(() => (el.focus(), el.select()), 0)}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation();
                          if (e.key === "Enter" && !e.isComposing) (renameProject(p.id, e.currentTarget.value), setRenamingProject(null));
                          else if (e.key === "Escape") setRenamingProject(null);
                        }}
                        onBlur={(e) => renamingProject() === p.id && (renameProject(p.id, e.currentTarget.value), setRenamingProject(null))}
                      />
                    </Show>
                    <span class="sb-trail acts">
                      <span class="sb-meta">
                        <Show when={busy()} fallback={<Show when={!open() && face()}>{(t) => <span class="wtab-end"><Mark t={t()} /></span>}</Show>}>
                          <span class="wtab-end"><Working /></span>
                        </Show>
                      </span>
                      <span class="sb-acts">
                        <span
                          class="sb-act"
                          role="button"
                          title={tr("더보기")}
                          aria-label={tr("더보기")}
                          onClick={(e) => {
                            e.stopPropagation();
                            openMenuAt(`project:${p.id}`, () => projectMenu(p.id), e.currentTarget.getBoundingClientRect());
                          }}
                        >
                          <Icon name="more" size={14} />
                        </span>
                        <span class="sb-act" role="button" title={tr("새 대화")} aria-label={tr("새 대화")} onClick={(e) => (e.stopPropagation(), void import("./MainView").then((m) => m.startNewTask(p.id)))}>
                          <Icon name="compose" size={14} />
                        </span>
                      </span>
                    </span>
                  </button>
                  <Show when={all()}>
                    <Fold open={open()}>
                      <ChatJobs jobs={jobs()} />
                    </Fold>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
        </Fold>

        <Show when={loose().length}>
          <Head id="recent" label={tr("최근")} count={loose().length}>
            <button class="icon-btn xs" title={tr("새 대화")} aria-label={tr("새 대화")} onClick={() => void import("./MainView").then((m) => m.startNewTask(""))}>
              <Icon name="compose" size={14} />
            </button>
          </Head>
          <Fold open={!fold("recent")} class="sb-recent">
            <ChatJobs jobs={loose()} />
          </Fold>
        </Show>

        <Show when={archived().length}>
          <Head id="jobs" shut label={tr("보관함")} count={archived().length} />
          <Fold open={fold("jobs") === false}>
            <div class="sb-list"><For each={archived()}>{(t, i) => <Row t={t} index={i()} />}</For></div>
          </Fold>
        </Show>
        </Show>
      </div>
      <div class="sb-foot">
        <MacBar />
        <UpdateButton />
      </div>
      </div>
      <JobPeek />
    </aside>
  );
}

export function SidebarToggle() {
  const waiting = () => forkOrder(state.space).filter((t) => !t.archived && (bucket(t) === "you" || bucket(t) === "failed")).length;
  return (
    <Show when={sidebarAway()}>
      <UpdateButton />
      <button class="icon-btn sb-show" data-shortcut="sidebar" title={`${tr("사이드바 펼치기")} ${shortcutHint("sidebar")}`} aria-label={tr("사이드바 펼치기")} onClick={showSidebar}>
        <Icon name="panelLeft" size={16} />
        <Show when={waiting()}><i class="sb-show-dot" /></Show>
      </button>
    </Show>
  );
}

export function stepFork(space: string, dir: 1 | -1): Task | undefined {
  const list = forkOrder(space).filter((t) => bucket(t) !== "done");
  if (!list.length) return undefined;
  const i = list.findIndex((t) => t.id === openRoot());
  return list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length];
}
export function nextWaiting(space: string): Task | undefined {
  const list = forkOrder(space).filter(needsYou);
  const i = list.findIndex((t) => t.id === openRoot());
  return list[(i + 1) % Math.max(1, list.length)];
}
