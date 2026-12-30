import { awaitsMerge } from "../state/needs";
import { feedbackCommands } from "../ui/Feedback";
import { Fold } from "../ui/Fold";
import { createEffect, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { Portal } from "solid-js/web";
import { tabsEnd } from "../state/panes";
import { decisionFor, homeDir, projectById, taskById } from "../state/store";
import { kept, ofJob } from "../state/viewState";
import type { Shell, Task } from "../state/types";
import { addMemory } from "../engine/memory";
import { artifacts, loadArtifacts } from "../state/artifacts";
import { BtwCard, btwCommand, drawCommand, plusFor, skillCommands } from "../ui/Aside";
import { paneCount, goMain, hadTab, inPane, openChanges, openPanel as showTool, panelOpen, panelTab, setAgentShells, setView, toast, windowFront, type PanelTab } from "../state/ui";
import { sendSide } from "../engine/aside";
import { shortcutHint } from "../lib/shortcuts";
import { expand, isAlive } from "../engine/rpc";
import { nowText } from "../engine/describe";
import { rememberPickedFiles } from "../engine/pickedFiles";
import { farError, farMemAdd, HostCtx, listFiles, sendFiles } from "../engine/far";
import { discarded, endTime, pausedAt, planCount, taskDiff, workedMs } from "../state/progress";
import { askMerge, autoRouted, modelPool, pickFor, rawStats, prOf, renameTask, finishTask, readLine, stopTask, resumeTask, startTask, setTaskAccount, setTaskModel, setTaskPermission, steerQueued, dropQueued, editQueued, moveQueued, tell, decide } from "../engine/tasks";
import { agoIn, compact, IssueTag, now, statusLabel, taskTitle } from "../ui/bits";
import { DecisionCard } from "../ui/DecisionCard";
import { Composer } from "../ui/Composer";
import { Icon } from "../ui/Icon";
import { PlanList } from "../ui/PlanList";
import { ProjectBadge } from "../ui/ProjectBadge";
import { ModelPicker, usePop, PermissionPicker } from "../ui/ModelPicker";
import { effortFor } from "../engine/models";
import { StatusLine } from "../ui/Usage";
import { HostStatus, hostAccount, hostState, remoteModels } from "../ui/ComputerPicker";
import { mirror } from "../state/mirror";
import { reconnect } from "../engine/hosts";
import { liveVerb, Transcript } from "../ui/Transcript";
import { Glyph, renaming, setRenaming, SidebarToggle } from "./Sidebar";
import { TaskMenuPanel } from "../ui/taskMenu";
import { t as tr } from "../i18n";
import { upFrom } from "./WorkTabs";
import { PaneControls, PanelButton } from "./PaneControls";
import { usePaneFocused, usePaneShown } from "../state/panes";
import { Empty } from "../ui/kit";


function MoreMenu(props: { id: string }) {
  const [open, setOpen] = usePop();
  return (
    <div style={{ position: "relative" }}>
      <button
        class="icon-btn"
        classList={{ on: open() }}
        title={tr("더 보기")}
        aria-label={tr("더 보기")}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open());
        }}
      >
        <Icon name="more" size={16} />
      </button>
      <Show when={open()}>
        <TaskMenuPanel id={props.id} done={() => setOpen(false)} style={{ top: "36px", right: "0" }} />
      </Show>
    </div>
  );
}

function TodoList(props: { t: Task }) {
  return <PlanList t={props.t} />;
}

function Tray(props: { t: Task; changes: boolean; made: number; bg: Shell[]; open: (tab: PanelTab) => void }) {
  const [todos, setTodos] = kept(() => ofJob(props.t.id, "todos"), false);
  const diff = () => taskDiff(props.t);
  const plan = () => props.t.plan.length > 0 && props.t.status !== "done";
  const count = () => planCount(props.t.plan);
  const cmds = () => props.bg.map((s) => s.command.replace(/\s*&\s*$/, ""));
  return (
    <div class="tray-box keep">
      <Show when={plan()}>
        <Fold open={todos()}>
          <TodoList t={props.t} />
        </Fold>
      </Show>
      <div class="tray">
        <Show when={props.changes}>
          <button class="tray-seg" title={tr("변경")} onClick={() => openChanges(props.t.id)}>
            <Icon name="diff" size={14} />
            <b>{tr("변경")}</b>
            <Show when={diff().add}><span class="add">+{diff().add}</span></Show>
            <Show when={diff().del}><span class="del">−{diff().del}</span></Show>
          </button>
        </Show>
        <Show when={plan()}>
          <button class="tray-seg" classList={{ on: todos() }} title={tr("할 일")} aria-expanded={todos()} onClick={() => setTodos(!todos())}>
            <Icon name="list" size={14} />
            <b>{tr("할 일")}</b>
            <span class="num">{count().label}</span>
            <Icon name="chevron" size={12} class={`todos-chev ${todos() ? "on" : ""}`} />
          </button>
        </Show>
        <Show when={props.made}>
          <button class="tray-seg" onClick={() => props.open("artifacts")}>
            <Icon name="inbox" size={14} />
            <b>{tr("결과물 {n}개", { n: props.made })}</b>
          </button>
        </Show>
        <Show when={props.bg.length}>
          <button class="tray-seg bg" title={cmds().join("\n")} onClick={() => (props.open("terminal"), setAgentShells(true))}>
            <Icon name="terminal" size={14} />
            <code>{cmds()[0]}</code>
            <Show when={cmds().length > 1}><span class="num">+{cmds().length - 1}</span></Show>
            <span>{tr("실행 중|bg")}</span>
          </button>
        </Show>
      </div>
    </div>
  );
}

function Queued(props: { t: Task }) {
  const [editing, setEditing] = createSignal<{ id: string; text: string } | null>(null);
  const save = () => {
    const e = editing();
    if (!e) return;
    setEditing(null);
    if (props.t.queue?.some((q) => q.id === e.id)) editQueued(props.t.id, e.id, e.text);
  };
  createEffect(() => {
    const e = untrack(editing);
    if (e && !props.t.queue?.some((q) => q.id === e.id)) (setEditing(null), setDraft(e.text));
  });
  const [dragging, setDragging] = createSignal<string | null>(null);
  let list!: HTMLDivElement;
  const drag = (e: PointerEvent, qid: string) => {
    if (e.button !== 0 || (props.t.queue?.length ?? 0) < 2) return;
    e.preventDefault();
    setDragging(qid);
    const move = (ev: PointerEvent) => {
      const rows = [...list.querySelectorAll<HTMLElement>(":scope > .queued-row")];
      const at = rows.findIndex((r) => ev.clientY < r.getBoundingClientRect().top + r.offsetHeight / 2);
      const to = at < 0 ? rows.length - 1 : at;
      const from = props.t.queue?.findIndex((q) => q.id === qid) ?? -1;
      if (from >= 0 && to !== from) moveQueued(props.t.id, qid, to > from ? to - 1 + (at < 0 ? 1 : 0) : to);
    };
    const end = () => {
      setDragging(null);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  return (
    <div class="queued" ref={list} classList={{ sorting: !!dragging() }}>
      <For each={props.t.queue}>
        {(q) => (
          <Show
            when={editing()?.id === q.id}
            fallback={
              <div class="queued-row" classList={{ lifted: dragging() === q.id }}>
                <span
                  class="queued-grip"
                  classList={{ on: (props.t.queue?.length ?? 0) > 1 }}
                  title={(props.t.queue?.length ?? 0) > 1 ? tr("끌어서 순서 바꾸기") : undefined}
                  onPointerDown={(e) => drag(e, q.id)}
                >
                  <Icon name="handoff" size={13} />
                  <Icon name="dots" size={13} />
                </span>
                <span class="queued-text" title={q.text} onDblClick={() => setEditing({ id: q.id, text: q.text })}>{q.text}</span>
                <div class="queued-acts">
                  <button class="queued-steer" onClick={() => steerQueued(props.t.id, q.id)}>
                    <Icon name="send" size={12} />
                    {tr("지금 보내기")}
                  </button>
                  <button class="icon-btn sm" title={tr("수정")} onClick={() => setEditing({ id: q.id, text: q.text })}><Icon name="pencil" size={13} /></button>
                  <button class="icon-btn sm" title={tr("삭제")} onClick={() => dropQueued(props.t.id, q.id)}><Icon name="trash" size={13} /></button>
                </div>
              </div>
            }
          >
            <div class="queued-row editing">
              <Icon name="pencil" size={13} />
              <textarea
                class="queued-edit"
                rows={1}
                value={editing()!.text}
                ref={(el) =>
                  queueMicrotask(() => {
                    el.focus();
                    el.setSelectionRange(el.value.length, el.value.length);
                    el.style.height = "auto";
                    el.style.height = `${el.scrollHeight}px`;
                  })
                }
                onInput={(e) => {
                  const el = e.currentTarget;
                  setEditing({ id: q.id, text: el.value });
                  el.style.height = "auto";
                  el.style.height = `${el.scrollHeight}px`;
                }}
                onKeyDown={(e) => {
                  if (e.isComposing) return;
                  if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), save());
                  else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setEditing(null));
                }}
                onBlur={save}
              />
              <div class="queued-acts on">
                <button class="icon-btn sm" title={`${tr("저장")} (⏎)`} onMouseDown={(e) => e.preventDefault()} onClick={save}><Icon name="check" size={13} /></button>
                <button class="icon-btn sm" title={`${tr("취소")} (esc)`} onMouseDown={(e) => e.preventDefault()} onClick={() => setEditing(null)}><Icon name="x" size={13} /></button>
              </div>
            </div>
          </Show>
        )}
      </For>
    </div>
  );
}
function setDraft(text: string) {
  const el = inPane<HTMLTextAreaElement>(".view .dock textarea, .dock textarea");
  if (!el) return;
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
}

function useCrumbFit(deps: () => unknown) {
  const [level, setLevel] = createSignal<0 | 1 | 2>(0);
  let head: HTMLElement | undefined;
  let full = 0;
  let text = 0;
  const check = () => {
    if (!head) return;
    const proj = head.querySelector<HTMLElement>(".crumbs > .crumb-proj");
    const sep = head.querySelector<HTMLElement>(".crumbs > .crumb-sep");
    const title = head.querySelector<HTMLElement>(".crumbs > h1");
    const spacer = head.querySelector<HTMLElement>(":scope > .spacer");
    if (!proj || !title || !spacer) return;
    const gap = parseFloat(getComputedStyle(proj.parentElement!).columnGap) || 0;
    if (level() === 0) {
      const badge = proj.querySelector<HTMLElement>(".pbadge");
      const cs = getComputedStyle(proj);
      full = proj.offsetWidth + (parseFloat(cs.marginLeft) || 0) + (parseFloat(cs.marginRight) || 0) + (sep?.offsetWidth ?? 0) + gap * 2;
      text = full - (badge ? badge.offsetWidth + (parseFloat(cs.columnGap) || 0) : 0);
    }
    if (!full) return;
    const cut = Math.max(0, title.scrollWidth - title.clientWidth - 1);
    const room = [full, text, 0][level()] + spacer.offsetWidth - cut;
    setLevel(full <= room ? 0 : text <= room ? 1 : 2);
  };
  const later = () => requestAnimationFrame(check);
  const ro = new ResizeObserver(later);
  onCleanup(() => ro.disconnect());
  createEffect(on(deps, () => (setLevel(0), later()), { defer: true }));
  const ref = (el: HTMLElement) => {
    head = el;
    ro.observe(el);
    queueMicrotask(() => el.querySelectorAll(":scope > .spacer").forEach((x) => ro.observe(x)));
  };
  return [level, ref] as const;
}

function remember(t: Task, text: string) {
  if (!t.host) return void addMemory(text, "project", { project: homeDir(t) });
  void farMemAdd(t.host, { task: t.id, text }).then(
    (id) => id && toast(tr("그 기기의 메모리에 저장 · {text}", { text: text.trim().slice(0, 200) })),
    (e) => toast(farError(e), "bad"),
  );
}

export function TaskView(props: { id: string }) {
  const t = () => taskById(props.id);
  const focused = usePaneFocused();
  const shown = usePaneShown();
  const mine = () => panelOpen() && focused();
  return (
    <Show when={t()} fallback={<Empty>{tr("삭제된 작업")}</Empty>}>
      {(task) => {
        const decision = () => decisionFor(task().id);
        const answering = () => ((d) => (d && !d.ui ? d : undefined))(decision());
        const bg = () => task().shells.filter((s) => !s.endedAt && (s.background || task().status !== "running"));
        createEffect(on(() => task().unread && shown() && windowFront(), (u) => u && readLine(task().id)));
        const ready = () => task().worktree?.state === "open" && (task().status === "done" || task().status === "paused" || task().status === "failed");
        const diff = () => taskDiff(task());
        const openPanel = (tab: PanelTab) => showTool(tab);
        onMount(() => {
          const x = task();
          if (isAlive(`t:${x.id}`)) void rawStats(`t:${x.id}`);
          if (!panelOpen() || !focused() || hadTab(x.id)) return;
          if (x.status === "done" && x.worktree?.state === "open" && panelTab() === "flow") showTool("changes");
          else if (x.browser && x.shot && x.status === "running" && panelTab() === "flow") showTool("browser");
        });
        void loadArtifacts(task().id);
        const strips = () => {
          const out: JSX.Element[] = [];
          const far = task().host;
          if (far && mirror.hosts[far]?.status !== "ok")
            out.push(
              <button class="strip strip-far" onClick={() => reconnect(far)}>
                <i class={`cn-dot is-${mirror.hosts[far]?.status ?? "connecting"}`} aria-hidden="true" />
                <b>{hostState(far)}</b>
                <span class="rest muted">{tr("그 기기에서는 작업이 계속 돌고 있을 수 있어요")}</span>
                <span class="strip-act"><Icon name="refresh" size={12} />{tr("다시 연결")}</span>
              </button>,
            );
          if (task().status === "paused" && !discarded(task()))
            out.push(
              <div class="strip paused-strip">
                <Glyph t={task()} />
                <b>{tr("일시정지")}</b>
                <button class="strip-act" onClick={() => resumeTask(task().id)}><Icon name="play" size={12} />{tr("다시 시작")}</button>
                <span class="rest" />
                <button class="btn sm ghost" onClick={() => finishTask(task().id)}>{tr("끝내기")}</button>
              </div>,
            );
          const pr = prOf(task());
          if (ready() && pr)
            out.push(
              <div class="strip keep">
                <Icon name="branch" size={14} />
                <button class="link-btn" onClick={() => openPanel("pr")}>PR #{pr.n}</button>
                <span class="rest" />
              </div>,
            );
          const changes = !pr && task().worktree?.state === "open" && diff().files.length > 0 && !(mine() && panelTab() === "changes");
          const made = artifacts[task().id] ?? [];
          const shown = made.length && !(mine() && panelTab() === "artifacts") ? made.length : 0;
          if (changes || shown || bg().length || (task().plan.length && task().status !== "done"))
            out.push(<Tray t={task()} changes={changes} made={shown} bg={bg()} open={openPanel} />);
          if (task().queue?.length) out.push(<Queued t={task()} />);
          return out.length ? out : undefined;
        };
        const step = () => {
          const x = task();
          const cur = x.plan.find((p) => p.state === "now");
          return liveVerb(x) ?? cur?.text ?? (nowText(x.now) || tr(statusLabel[x.status]));
        };
        const [crumbFit, headRef] = useCrumbFit(() => [task().title, task().status, task().project, task().worktree?.state, renaming()]);
        const solo = () => paneCount() < 2;
        const toMerge = async () => {
          if (!decision()) await askMerge(task().id);
          requestAnimationFrame(() => inPane<HTMLButtonElement>(".dock .decision-chip")?.focus());
        };
        const chips = () => (
          <>
            <Show when={awaitsMerge(task()) && decision()?.kind !== "merge"}>
              <button class="status-chip unmerged" onClick={() => void toMerge()}><Glyph t={task()} />{tr("병합 필요")}</button>
            </Show>
            <Show when={discarded(task())}>
              <span class="status-chip discarded">
                <Glyph t={task()} />
                {tr("버림")}
                <span class="faint" aria-hidden="true">·</span>
                <span class="faint">{agoIn(endTime(task()))}</span>
              </span>
            </Show>
            <Show when={task().status === "done" && !discarded(task()) && !awaitsMerge(task())}>
              <span class="status-chip done">
                <Icon name="check" size={12} />
                {task().worktree?.state === "merged" ? tr("병합됨") : tr("완료")}
                <span class="faint" aria-hidden="true">·</span>
                <span class="faint">{agoIn(endTime(task()))}</span>
              </span>
            </Show>
            <Show when={task().status !== "done" && !discarded(task())}>
              <span class={`status-chip ${task().status}`}>
                <Glyph t={task()} />
                <Show when={task().status === "running"} fallback={tr(statusLabel[task().status])}>
                  <span class="chip-step" title={step()}>{step()}</span>
                  <Show when={task().plan.length}>
                    <span class="faint chip-todo" aria-hidden="true">·</span>
                    <span class="chip-todo">{tr("할 일 {done}/{all}", { done: planCount(task().plan).done, all: task().plan.length })}</span>
                  </Show>
                </Show>
                <Show when={task().status === "running" && task().startedAt}>
                  <span class="faint chip-time" aria-hidden="true">·</span>
                  <span class="faint chip-time">{compact(workedMs(task(), now()))}</span>
                </Show>
                <Show when={pausedAt(task())}>
                  {(at) => (
                    <>
                      <span class="faint" aria-hidden="true">·</span>
                      <span class="faint">{agoIn(at())}</span>
                    </>
                  )}
                </Show>
              </span>
            </Show>
            <Show when={task().status === "done" && !discarded(task()) && task().worktree?.state !== "merged" && task().unverified?.length}>
              <span class="status-chip unverified" title={task().unverified!.join("\n")}>{tr("{n}개 확인 안 됨", { n: task().unverified!.length })}</span>
            </Show>
          </>
        );
        const actions = () => (
            <div class="head-actions">
              <MoreMenu id={task().id} />
              <PanelButton />
              <PaneControls />
            </div>
        );
        const head = () => (
          <header class="head task-head" classList={{ "crumb-text": crumbFit() === 1, "crumb-tight": crumbFit() === 2 }} ref={headRef} data-tauri-drag-region>
            <SidebarToggle />
            <nav class="crumbs" data-tauri-drag-region>
              <Show when={upFrom(task())}>
                {(u) => (
                  <>
                    <button class="icon-btn sm crumb-back" title={u().title} aria-label={tr("{name}(으)로 돌아가기", { name: u().title })} onClick={() => u().go()}>
                      <Icon name="chevron" size={14} />
                    </button>
                  </>
                )}
              </Show>
              <Show when={!task().parentId && task().project ? projectById(task().project!, task().space) : undefined}>
                {(p) => (
                  <>
                    <button class="crumb-proj" onClick={() => goMain(p().id)}>
                      <ProjectBadge name={p().name} />
                      <span>{p().name}</span>
                    </button>
                    <span class="crumb-sep">/</span>
                  </>
                )}
              </Show>
              <Show
                when={renaming() === task().id}
                fallback={<h1 title={taskTitle(task())} onDblClick={() => setRenaming(task().id)}>{taskTitle(task())}</h1>}
              >
                <input
                  class="title-edit"
                  value={task().title}
                  ref={(el) => setTimeout(() => (el.focus(), el.select()), 0)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.isComposing) (renameTask(task().id, e.currentTarget.value), setRenaming(null));
                    else if (e.key === "Escape") (e.stopPropagation(), setRenaming(null));
                  }}
                  onBlur={(e) => (renameTask(task().id, e.currentTarget.value), setRenaming(null))}
                />
              </Show>
              <IssueTag t={task()} />
            </nav>
            {chips()}
            <span class="spacer" data-tauri-drag-region />
            {actions()}
          </header>
        );
        const chat = (
          <>
            <Transcript
              task={task()}
              agentId={task().id}
              footer={
                <>
                  <Show when={decision()?.kind !== "merge" && decision()}>{(d) => <div class="thread-ask"><DecisionCard d={d()} showTask={false} ownBelow /></div>}</Show>
                </>
              }
            />
            <div class="dock">
              <div class="dock-inner">
                <Show when={decision()?.kind === "merge" && decision()}>{(d) => <div class="ask-dock"><DecisionCard d={d()} showTask={false} dock ownBelow /></div>}</Show>
                <Show when={task().status === "failed" && task().error}>
                  <div class="notice bad">
                    <Icon name="alert" size={16} />
                    <div class="notice-body"><b>{tr("작업 실패")}</b><p class="selectable">{task().error}</p></div>
                    <button class="btn primary sm" onClick={() => resumeTask(task().id)}><Icon name="refresh" size={14} />{tr("다시 시도")}</button>
                  </div>
                </Show>
                <Composer
                  id="task-input"
                  draftKey={`task:${task().id}`}
                  top={<><BtwCard scope={`task:${task().id}`} />{strips()}</>}
                  plus={plusFor({})}
                  status={task().host ? <HostStatus place={{ host: task().host! }} account={task().accountId} space={task().space} running={task().status === "running"} agent={`t:${task().id}`} shells={bg().length ? 0 : task().shells.filter((s) => !s.endedAt).length} onAccount={(id) => setTaskAccount(task().id, id)} /> : <StatusLine
                  accountId={task().accountId}
                  space={task().space}
                  running={task().status === "running"}
                  onAccount={(id) => setTaskAccount(task().id, id)}
                  agent={`t:${task().id}`}
                  shells={bg().length ? 0 : task().shells.filter((s) => !s.endedAt).length}
                />}
                  files={() => listFiles(task().host, expand(task().cwd)).catch(() => [])}
                  upload={task().host ? (f) => sendFiles(task().host!, f) : undefined}
                  commands={[
                    btwCommand(() => `task:${task().id}`),
                    ...feedbackCommands(),
                    { name: "side", desc: tr("사이드 채팅 열기"), keys: shortcutHint("side"), icon: "message", run: (a) => (showTool("side"), a.trim() && void sendSide(`task:${task().id}`, a)) },
                    { name: "flow", desc: tr("작업 흐름 열기"), keys: shortcutHint("flow"), icon: "branch", run: () => showTool("flow") },
                    { name: "changes", desc: tr("변경 사항 열기"), keys: shortcutHint("changes"), icon: "diff", run: () => showTool("changes") },
                    { name: "files", desc: tr("파일 열기|panel"), keys: shortcutHint("files"), icon: "file", run: () => showTool("files") },
                    { name: "terminal", desc: tr("터미널 열기"), keys: shortcutHint("terminal"), icon: "shell", run: () => showTool("terminal") },
                    { name: "browser", desc: tr("브라우저 열기"), keys: shortcutHint("browser"), icon: "globe", run: () => showTool("browser") },
                    ...(task().status === "running" || task().status === "waiting" ? [{ name: "pause", desc: tr("일시정지|action"), icon: "pause", run: () => stopTask(task().id) }] : []),
                    ...(task().status === "paused" ? [{ name: "resume", desc: tr("다시 시작"), icon: "play", run: () => resumeTask(task().id) }] : []),
                    ...(task().status === "failed" ? [{ name: "retry", desc: tr("다시 시도"), icon: "play", run: () => resumeTask(task().id) }] : []),
                    ...(task().status === "queued" ? [{ name: "start", desc: tr("지금 시작"), icon: "play", run: () => void startTask(task().id) }] : []),
                    ...(task().status !== "done" ? [{ name: "done", desc: tr("완료로 표시"), icon: "flag", run: () => finishTask(task().id) }] : []),
                    { name: "rename", desc: tr("이름 바꾸기"), icon: "pencil", run: (a) => a.trim() && renameTask(task().id, a) },
                    { ...drawCommand(() => task().id), desc: tr("작업 흐름 그림") },
                    { name: "ask", desc: tr("권한: {name}", { name: tr("매번 묻기") }), icon: "lock", run: () => void setTaskPermission(task().id, "ask") },
                    { name: "auto", desc: tr("권한: {name}", { name: tr("자동 판단") }), icon: "bolt", run: () => void setTaskPermission(task().id, "auto") },
                    { name: "full", desc: tr("권한: {name}", { name: tr("전체 권한") }), icon: "shield", run: () => void setTaskPermission(task().id, "full") },
                    { name: "remember", desc: task().project && projectById(task().project!, task().space) ? tr("프로젝트 메모리에 저장") : tr("메모리에 저장"), icon: "memory", run: (a) => a.trim() && remember(task(), a) },
                    { name: "memory", desc: tr("메모리 열기"), icon: "memory", run: () => setView({ name: "memory" }) },
                    { name: "settings", desc: tr("설정 열기"), keys: shortcutHint("settings"), icon: "gear", run: () => setView({ name: "settings" }) },
                    ...skillCommands(() => ({ task: task().id, space: task().space }), task().host ? { host: task().host!, task: task().id } : undefined),
                  ]}
                  placeholder={answering() ? tr("다른 답 입력") : task().status === "running" ? tr("작업 중에 말하기") : task().status === "queued" || task().status === "waiting" ? tr("메시지 보내기|input") : tr("이어서 말하기")}
                  left={<PermissionPicker value={task().permission ?? "auto"} onChange={(p) => void setTaskPermission(task().id, p)} />}
                  onSend={(m, picked) => {
                    void rememberPickedFiles("task", task().id, picked);
                    return answering() ? void decide(answering()!.id, m) : tell(task().id, m, { now: true });
                  }}
                  onQueue={answering() || task().status === "running" ? (m, picked) => {
                    void rememberPickedFiles("task", task().id, picked);
                    return answering() ? void decide(answering()!.id, m) : tell(task().id, m);
                  } : undefined}
                  running={task().status === "running"}
                  onStop={() => stopTask(task().id)}
                  right={
                    <>
                    <ModelPicker
                      up
                      remote={task().host ? remoteModels(hostAccount({ host: task().host! }, task().space, task().accountId)) : undefined}
                      accountId={task().accountId}
                      accounts={!task().host && task().status !== "running" && task().status !== "waiting" && autoRouted(task()) ? modelPool(task().space, pickFor(task())) : undefined}
                      model={task().model ?? ""}
                      thinking={task().thinking || (task().host ? hostAccount({ host: task().host! }, task().space, task().accountId)?.effort : effortFor(task().accountId, task().model)) || ""}
                      onChange={(m, th) => void setTaskModel(task().id, m, th)}
                    />
                    </>
                  }
                />
              </div>
            </div>
          </>
        );
        return (
          <HostCtx.Provider value={() => task().host}>
            <div class="view task-view">
              <Show when={solo() && renaming() !== task().id && tabsEnd()} fallback={head()}>
                {(end) => <Portal mount={end()}><div class="solo-head">{chips()}{actions()}</div></Portal>}
              </Show>
              {chat}
            </div>
          </HostCtx.Provider>
        );
      }}
    </Show>
  );
}
