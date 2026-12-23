import { awaitsMerge } from "../state/needs";
import { AlarmLine, RoutineCard } from "./Routines";
import { GuardCard } from "./GuardCard";
import { idleRun } from "../engine/routines";
import { feedbackCommands } from "../ui/Feedback";
import { nowText, stepParts, type StepKind } from "../engine/describe";
import { skillAsk } from "../ui/Aside";
import { holdScroll, keepBottom, toBottomSent } from "../ui/stick";
import { inSpace, kept, peek, put } from "../state/viewState";
import { AnsweredCard, answerOf, DecisionCard } from "../ui/DecisionCard";
import { chooseAccount, createTask, decide, finishTask, modelPool, NO_ACCOUNT, pickSpaceModel } from "../engine/tasks";
import { createEffect, createMemo, createResource, createRoot, onCleanup, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { accountById, accountsIn, addProject, allDecisions, allTasks, decisionFor, projectById, projectsShown, tasksShown, repoHome, setState, spaceById, kidsOf, state, taskById } from "../state/store";
import { ProjectBadge } from "../ui/ProjectBadge";
import { switchSpace } from "../state/workspace";
import { discarded } from "../state/progress";
import { fsFiles, pickFolder } from "../lib/native";
import { rememberPickedFiles } from "../engine/pickedFiles";
import { HostCtx, listFiles, sendFiles, srcOf } from "../engine/far";
import { splitProjectId } from "../state/mirror";
import { jobShot, resultOfTask } from "../engine/results";
import { expand, tilde } from "../engine/rpc";
import type { CaptainMessage, Decision, Status, Task } from "../state/types";
import { closePane, focusId, focusPane, hoverTask, inPane, jumpMsg, layout, newTaskOpen, openPanel, openTask, paneCount, paneDraft, paneState, panelOpen, hoverOn, setJumpMsg, setNewTaskOpen, setPaneDraft, setPaneView, setView, splitPane, toast, view, type Draft, type View, previewFile } from "../state/ui";
import { usePane, usePaneFocused, useView } from "../state/panes";
import { chatKey, editMain, inChat, mainDraft, mainThought, resetMain, STEP_MARK, stopMain, throwThought, warmMain } from "../engine/captain";
import { messagesIn } from "../state/shared";
import { addMemory } from "../engine/memory";
import { BtwCard, btwCommand, plusFor, skillCommands } from "../ui/Aside";
import type { Command } from "../ui/Composer";
import { petWords } from "./PetSettings";
import { sendSide, sideHere } from "../engine/aside";
import { allSessions, continueSession } from "../engine/importer";
import { engine } from "../engine/rpc";
import { agoIn, compact, endedAt, midTrim, now, short, soon, statusLabel, titleOf } from "../ui/bits";
import { BlockView } from "../ui/Blocks";
import { Composer, hasDraft } from "../ui/Composer";
import { Icon } from "../ui/Icon";
import { Markdown } from "../ui/Markdown";
import { ModelPicker, PermissionPicker, usePop } from "../ui/ModelPicker";
import { effortFor } from "../engine/models";
import { offers } from "../engine/modelList";
import { isAutoPick } from "../state/autoPick";
import { notesPath, notesVersion, readNotes } from "../engine/notes";
import { MsgActions, UserMsg } from "../ui/MsgActions";
import { StatusLine, UsageLine } from "../ui/Usage";
import { HostModel, HostStatus, chosenComputer, hostAccount, type Place } from "../ui/ComputerPicker";

const hostPick = (p: Place) => {
  const a = hostAccount(p, state.space);
  return p.model && a?.models.includes(p.model) ? { model: p.model, thinking: p.thinking } : p.thinking ? { thinking: p.thinking } : {};
};
import { noModifiers, primaryKey, shortcutHint } from "../lib/shortcuts";
import { refreshSuggestions, suggestionsFor, suggestLoading } from "../engine/suggest";
import { Glyph, GlyphMark, SidebarToggle, stateMeta, type GlyphKind } from "./Sidebar";
import { openAddAccount } from "./Settings";
import { t, t as tr } from "../i18n";
import { PaneControls, PanelButton } from "./PaneControls";
import { taskContextMenu } from "../ui/taskMenu";

function withName(key: string, name: string) {
  const [a, b = ""] = t(key).split("{task}");
  return (
    <>
      {a}
      <b>{name}</b>
      {b}
    </>
  );
}

function fill(text: string) {
  const el = inPane<HTMLTextAreaElement>("#main-input");
  if (!el) return;
  el.value = text;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.focus();
  el.setSelectionRange(text.length, text.length);
}

export const onItsOwn = (m: CaptainMessage) => !!(m.after || m.up);
export function handed(m: CaptainMessage): { taskId: string; relayed: boolean }[] {
  const out: { taskId: string; relayed: boolean }[] = [];
  for (const r of m.routes ?? []) {
    if ((r.kind !== "new" && r.kind !== "append") || out.some((x) => x.taskId === r.taskId)) continue;
    out.push({ taskId: r.taskId, relayed: r.kind === "append" });
  }
  return out;
}
export const shows = (m: CaptainMessage) =>
  !!m.error || !!m.reply?.trim() || (m.routes ?? []).some((r) => r.kind === "new" || r.kind === "append" || r.kind === "stop" || r.kind === "remember" || r.kind === "routine" || r.kind === "alarm" || r.kind === "guard" || (r.kind === "answer" && (!!r.text.trim() || r.blocks.length > 0)));

function doingNow(x: Task): string {
  const s = (x.intent || x.plan.find((p) => p.state === "now")?.text || nowText(x.now) || "").trim();
  return s && s !== x.title ? s : "";
}
const oneLine = (s?: string) => (s ?? "").replace(/\s+/g, " ").trim();

function closingOf(t: Task): { text: string; blocks: Extract<Task["entries"][number], { kind: "block" }>["block"][] } {
  const e = t.entries;
  let end = e.length;
  while (end > 0 && (e[end - 1].kind === "note" || e[end - 1].kind === "turn")) end--;
  let i = end;
  while (i > 0 && (e[i - 1].kind === "text" || e[i - 1].kind === "block")) i--;
  const tail = e.slice(i, end);
  const text = tail.flatMap((x) => (x.kind === "text" && x.text.trim() ? [x.text.trim()] : [])).join("\n\n");
  const blocks = tail.flatMap((x) => (x.kind === "block" ? [x.block] : []));
  if (t.digest) return { text: t.digest.text, blocks };
  return { text: text || (blocks.length ? "" : (t.result ?? "").trim()), blocks };
}

function JobRow(props: { taskId: string; relayed: boolean; live: boolean; active?: boolean; full?: boolean }) {
  const task = () => taskById(props.taskId);
  return (
    <Show when={task()}>
      {(x) => {
        const meta = () => stateMeta(x());
        const over = () => x().status === "done" && !discarded(x());
        const result = () => (over() ? resultOfTask(x().id) : undefined);
        const shot = () => (props.live && over() && !props.full ? jobShot(x()) : undefined);
        const word = () => (meta().tone === "bad" || meta().tone === "ask" || meta().tone === "review" || meta().tone === "idle" ? meta().text : "");
        const detail = () => {
          if (!props.live) return "";
          const t = x();
          if (t.status === "failed") return oneLine(t.error).slice(0, 200);
          if (t.status === "waiting") return oneLine(decisionFor(t.id)?.question ?? nowText(t.now));
          if (t.status === "done") return discarded(t) ? "" : oneLine(t.digest?.line ?? t.summary);
          if (t.status === "running") return oneLine(doingNow(t));
          return "";
        };
        const line = () => {
          const sent = props.relayed && (!props.live || meta().tone === "live" || x().status === "queued");
          return [sent ? t("전달함|row") : "", detail()].filter(Boolean).join(" · ");
        };
        const open = (e: MouseEvent) => {
          const r = result();
          const v: View = r ? { name: "results", id: r.id } : { name: "task", id: x().id };
          if (e.altKey || primaryKey(e)) splitPane("right", { view: v });
          else setView(v);
        };
        const row = (
          <button
            class={`job-row tone-${meta().tone}`}
            classList={{ active: props.active, past: !props.live }}
            onClick={open}
            {...hoverOn(() => x().id)}
            title={props.relayed ? `${t("{task}에 전달했어요", { task: x().title })}` : x().title}
          >
            <Glyph t={x()} />
            <span class="job-title">{x().title}</span>
            <Show when={line()}>
              <span class="job-detail">{line()}</span>
            </Show>
            <Show when={props.live && word()}>
              <span class="job-word">{word()}</span>
            </Show>
            <Show when={shot()}>{(p) => <img class="job-shot" src={srcOf(p(), x().host)} alt="" loading="lazy" />}</Show>
          </button>
        );
        const closing = createMemo(() => (props.full && props.live && over() ? closingOf(x()) : undefined));
        return (
          <>
            {row}
            <Show when={closing()?.text || closing()?.blocks.length ? closing() : undefined}>
              {(c) => (
                <div class="job-result">
                  <Show when={c().text}><Markdown class="msg-text" text={c().text} /></Show>
                  <Show when={c().blocks.length}>
                    <div class="blocks"><For each={c().blocks}>{(b) => <BlockView block={b} task={x()} />}</For></div>
                  </Show>
                </div>
              )}
            </Show>
          </>
        );
      }}
    </Show>
  );
}

const STEP_ICON: Record<StepKind, string> = { jobs: "list", web: "globe", read: "read", search: "search", shell: "shell" };

function StepRow(props: { text: string; live?: boolean; tail?: string }) {
  const p = () => stepParts(props.text);
  return (
    <span class="step-row">
      <Icon name={p().kind ? STEP_ICON[p().kind!] : "check"} size={14} />
      <span class="step-verb" classList={{ shimmer: !!props.live }}>{p().verb}</span>
      <Show when={p().name}><span class="step-name" classList={{ cmd: p().kind === "shell" }}>{p().name}</span></Show>
      <Show when={props.tail}><span class="step-tail">· {props.tail}</span></Show>
    </span>
  );
}

function stepsSummary(steps: string[]): string {
  const kinds = steps.map((s) => stepParts(s).kind);
  const runs = kinds.filter((k) => k === "shell").length;
  return [...(kinds.some((k) => k !== "shell") ? [t("살펴봄")] : []), ...(runs ? [t("명령 {n}개 실행함", { n: runs })] : [])].join(" · ");
}

function StepLines(props: { lines: string[] }) {
  return (
    <For each={props.lines}>
      {(line) => (
        <Show when={line.startsWith(STEP_MARK)} fallback={<p class="reply-thought-line">{line.replace(/^\*\*(.+)\*\*$/, "$1")}</p>}>
          <StepRow text={line.slice(STEP_MARK.length)} />
        </Show>
      )}
    </For>
  );
}

function Thinking(props: { m: CaptainMessage }) {
  const thought = () => mainThought(chatKey(props.m.space, props.m.project)).trim();
  const steps = () => props.m.steps ?? [];
  const has = () => !!thought() || steps().length > 0;
  const time = () => short(soon() - props.m.at);
  const [open, setOpen] = kept(() => `fold/think/${props.m.id}`, false, { many: true });
  let box: HTMLDivElement | undefined;
  let atEnd = true;
  createEffect(on([thought, () => steps().length], () => open() && box && atEnd && queueMicrotask(() => box && (box.scrollTop = box.scrollHeight))));
  const lines = () => (thought() ? thought().split("\n").map((l) => l.trim()).filter(Boolean) : steps().map((s) => STEP_MARK + s));
  return (
    <div class="reply-think" classList={{ open: open() && has() }}>
      <button type="button" class="reply-thinking" disabled={!has()} aria-expanded={open()} onClick={() => setOpen(!open())}>
        <Show when={props.m.step} fallback={<span class="shimmer">{t("생각하는 중")} · {time()}</span>}>
          {(s) => <StepRow text={s()} live tail={time()} />}
        </Show>
        <Show when={has()}>
          <Icon name="chevron" size={12} class="reply-think-chev" />
        </Show>
      </button>
      <Show when={open() && has()}>
        <div
          class="reply-thought"
          ref={(el) => ((box = el), queueMicrotask(() => (el.scrollTop = el.scrollHeight)))}
          onScroll={(e) => (atEnd = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 24)}
        >
          <StepLines lines={lines()} />
        </div>
      </Show>
    </div>
  );
}

function Worked(props: { m: CaptainMessage }) {
  const [open, setOpen] = kept(() => `fold/worked/${props.m.id}`, false, { many: true });
  const steps = () => props.m.steps ?? [];
  const label = () => [stepsSummary(steps()), ...(props.m.took && props.m.took >= 1000 ? [short(props.m.took)] : [])].join(" · ");
  return (
    <div class="reply-think worked" classList={{ open: open() }}>
      <button type="button" class="reply-thinking" aria-expanded={open()} onClick={() => setOpen(!open())}>
        {label()}
        <Icon name="chevron" size={12} class="reply-think-chev" />
      </button>
      <Show when={open()}>
        <div class="reply-thought">
          <StepLines lines={steps().map((s) => STEP_MARK + s)} />
        </div>
      </Show>
    </div>
  );
}

export function Reply(props: { m: CaptainMessage; retry: () => void; active?: string; lastRow: (taskId: string) => string | undefined; full?: boolean }) {
  const routes = () => props.m.routes ?? [];
  const rows = () => handed(props.m);
  const copyText = () => [props.m.reply, ...routes().map((r) => (r.kind === "answer" ? r.text : ""))].filter(Boolean).join("\n\n");
  const firstAnswer = () => routes().findIndex((r) => r.kind === "answer");
  const answerText = () => {
    if (props.m.pending) return mainDraft(chatKey(props.m.space, props.m.project), props.m.id);
    if (props.m.error) return "";
    const r = routes()[firstAnswer()];
    return r?.kind === "answer" ? r.text : "";
  };
  return (
    <div class="reply" data-mid={props.m.id} classList={{ linked: rows().some((r) => r.taskId === hoverTask() || r.taskId === props.active) }}>
      <Show when={props.m.up ? projectById(props.m.up) : undefined}>
        {(p) => (
          <button class="reply-from" onClick={() => setView({ name: "main", project: p().id })}>
            <Icon name="folder" size={12} />
            {t("{name}에서", { name: p().name })}
          </button>
        )}
      </Show>
      <div class="reply-body">
        <Switch>
          <Match when={props.m.pending}>
            <Thinking m={props.m} />
          </Match>
          <Match when={props.m.error}>
            {(err) => (
              <div class="reply-error">
                <Icon name="alert" size={14} />
                <span>{isNoAccount(err()) ? t("계정 없음|notice") : err()}</span>
                <Show
                  when={isNoAccount(err())}
                  fallback={<button class="retry" onClick={props.retry}><Icon name="refresh" size={14} />{t("다시 시도")}</button>}
                >
                  <button class="retry" onClick={() => addAccount()}><Icon name="plus" size={14} />{t("계정 추가")}</button>
                </Show>
              </div>
            )}
          </Match>
          <Match when={true}>
            <Show when={props.m.steps?.length}><Worked m={props.m} /></Show>
            <Show when={props.m.reply}><p class="reply-line">{props.m.reply}</p></Show>
            <Show when={!props.m.reply && !routes().length}>
              <div class="reply-error">
                <Icon name="alert" size={14} />
                <span>{t("응답을 받지 못했어요")}</span>
                <button class="retry" onClick={props.retry}><Icon name="refresh" size={14} />{t("다시 시도")}</button>
              </div>
            </Show>
          </Match>
        </Switch>
        <Show when={answerText()}><Markdown class="msg-text" text={answerText()} /></Show>
        <Show when={!props.m.pending && !props.m.error}>
            <For each={routes()}>
              {(r) => (
                <Switch>
                  <Match when={r.kind === "answer" && r}>
                    {(a) => (
                      <>
                        <Show when={a().text && a() !== routes()[firstAnswer()]}><Markdown class="msg-text" text={a().text} /></Show>
                        <Show when={a().blocks.length}><div class="blocks"><For each={a().blocks}>{(b) => <BlockView block={b} />}</For></div></Show>
                      </>
                    )}
                  </Match>
                  <Match when={r.kind === "stop" && r}>
                    {(a) => (
                      <button class="reply-note" onClick={() => openTask(a().taskId)}>
                        <Icon name="pause" size={14} />
                        <span>{withName("{task} 멈춤", taskById(a().taskId)?.title ?? t("작업"))}</span>
                      </button>
                    )}
                  </Match>
                  <Match when={r.kind === "routine" && r}>
                    {(a) => <RoutineCard id={a().routineId} alarm={a().alarm} />}
                  </Match>
                  <Match when={r.kind === "guard" && r}>
                    {(a) => <GuardCard route={a()} space={props.m.space} />}
                  </Match>
                  <Match when={r.kind === "alarm" && r}>
                    {(a) => <AlarmLine route={a()} />}
                  </Match>
                  <Match when={r.kind === "remember" && r}>
                    {(a) => (
                      <div class="reply-note">
                        <Icon name="memory" size={14} />
                        <span>{t("메모리에 저장|note")} · {state.memory.find((x) => x.id === a().memoryId)?.text ?? ""}</span>
                      </div>
                    )}
                  </Match>
                </Switch>
              )}
            </For>
            <Show when={rows().length}>
              <div class="job-rows">
                <For each={rows()}>{(r) => <JobRow taskId={r.taskId} relayed={r.relayed} live={props.lastRow(r.taskId) === props.m.id} active={props.active === r.taskId} full={props.full} />}</For>
              </div>
            </Show>
        </Show>
        <Show when={!props.m.pending && !props.m.error && (copyText() || props.m.usage)}>
          <div class="reply-foot">
            <Show when={copyText()}><MsgActions text={copyText()} onRetry={props.retry} /></Show>
            <Show when={props.m.usage}>{(u) => <UsageLine u={u()} />}</Show>
          </div>
        </Show>
      </div>
    </div>
  );
}

const loggedIn = () => accountsIn(state.space).some((a) => a.providers.length);

const isNoAccount = (err?: string) => !!err && (err === NO_ACCOUNT || err === t(NO_ACCOUNT));

const addAccount = () => openAddAccount(state.space);

function SetupNotice(props: { quiet?: boolean }) {
  const none = () => !accountsIn(state.space).length;
  return (
    <>
      <Show when={engine.checked && !engine.ready}>
        <div class="notice bad"><Icon name="alert" size={16} /><div class="notice-body"><b>{t("앱을 시작하지 못했어요")}</b><p>{t("다시 설치해 주세요.")}</p></div></div>
      </Show>
      <Show when={engine.checked && engine.ready && !loggedIn() && !(none() && props.quiet) && !spaceById(state.space)?.host}>
        <div class="notice">
          <Icon name="key" size={16} />
          <div class="notice-body"><b>{none() ? t("계정 없음|notice") : t("로그인 필요")}</b></div>
          <Show when={none()} fallback={<button class="btn sm" onClick={() => setView({ name: "settings", tab: "accounts" })}>{t("로그인")}</button>}>
            <button class="btn sm" onClick={addAccount}>{t("계정 추가")}</button>
          </Show>
        </div>
      </Show>
    </>
  );
}

function Hero(props: { project?: string; composer: JSX.Element; asks: Decision[] }) {
  return (
    <div class="page hero-page">
      <div class="hero">
        <SetupNotice />
        <AskDock list={props.asks} />
        {props.composer}
        <Picks project={props.project} wait />
      </div>
    </div>
  );
}

export function AskDock(props: { list: Decision[] }) {
  return (
    <Show when={props.list.length}>
      <div class="ask-dock">
        <For each={props.list}>{(d, i) => <DecisionCard d={d} dock keys={i() === 0} ownBelow />}</For>
      </div>
    </Show>
  );
}

function Picks(props: { project?: string; wait?: boolean }) {
  const key = () => chatKey(state.space, props.project);
  createEffect(on(key, () => void refreshSuggestions(state.space, props.project)));
  const picks = () => suggestionsFor(key());
  const imported = () => new Set(state.tasks.map((t) => t.origin?.path).filter(Boolean));
  const root = () => {
    const f = props.project ? projectById(props.project)?.folder : spaceById(state.space).folder;
    return f ? expand(f).replace(/\/+$/, "") : "";
  };
  const elsewhere = () =>
    [...state.spaces.filter((s) => s.id !== state.space).map((s) => s.folder), ...(state.projects ?? []).filter((p) => p.space !== state.space).map((p) => p.folder)]
      .filter((f) => f && f !== "~")
      .map((f) => expand(f).replace(/\/+$/, ""));
  const inHere = (cwd: string) => {
    const r = root();
    const c0 = expand(cwd || "").replace(/\/+$/, "");
    if (elsewhere().some((f) => c0 === f || c0.startsWith(`${f}/`))) return false;
    if (!r || r === expand("~").replace(/\/+$/, "")) return !props.project;
    const c = repoHome(expand(cwd || "")).replace(/\/+$/, "");
    return c === r || c.startsWith(`${r}/`);
  };
  const sessions = () => allSessions().filter((s) => !imported().has(s.path) && inHere(s.cwd)).slice(0, 3);
  return (
        <div class="hero-picks">
          <Show when={props.wait && suggestLoading() === key() && !picks().length}>
            <div class="hero-pick wait"><span class="spin xs" /><span>{t("최근 작업 보는 중")}</span></div>
          </Show>
          <For each={picks().slice(0, 3)}>
            {(s) => (
              <button class="hero-pick" onClick={() => fill(s.text)} title={s.why || undefined}>
                <Icon name="arrow" size={14} class="hero-pick-ic" />
                <span class="hero-pick-text">{s.text}</span>
              </button>
            )}
          </For>
          <For each={sessions()}>
            {(s) => (
              <button
                class="hero-pick"
                title={t("{app}에서 이어서 하기", { app: s.sourceName })}
                onClick={async () => {
                  try {
                    openTask(await continueSession(s, state.space, s.sourceName));
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), "bad");
                  }
                }}
              >
                <Icon name="history" size={14} class="hero-pick-ic" />
                <span class="hero-pick-text">{s.title || t("제목 없음")}</span>
                <span class="hero-pick-meta">{s.sourceName} · {agoIn(s.updatedAt)}</span>
              </button>
            )}
          </For>
        </div>
  );
}

const ownerOf = (accountId: string, m: string) => [accountId, ...modelPool(state.space)].find((id) => offers(id, m)) ?? accountId;

function AccountModel(props: { accountId: string; up?: boolean; rest?: string }) {
  return (
    <ModelPicker
      up={props.up}
      accountId={props.accountId}
      model={accountById(props.accountId)?.model ?? ""}
      thinking={effortFor(props.accountId) || props.rest || ""}
      accounts={isAutoPick(state.accountPick?.[state.space]) ? modelPool(state.space) : undefined}
      effortOf={(m) => effortFor(ownerOf(props.accountId, m), m) || props.rest || ""}
      onChange={(m, t) => pickSpaceModel(state.space, props.accountId, m, t)}
    />
  );
}

createRoot(() => createEffect(on(() => state.space, () => paneCount() < 2 && setNewTaskOpen(null), { defer: true })));
const newKey = (pane: string) => `new:${state.space}:${pane}`;
const draftProject = new Map<string, string | undefined>();
createRoot(() => createEffect(() => {
  for (const [id, p] of Object.entries(layout().panes)) if (p.draft) draftProject.set(newKey(id), p.draft.project);
}));
function closeNewTask(pane = focusId()) {
  const p = paneState(pane);
  if (p?.fresh && paneCount() > 1) return void closePane(pane);
  const from = p?.draft?.from;
  setPaneDraft(pane, null);
  if (from) setPaneView(pane, from);
}
export function startNewTask(preset?: string) {
  const v = view();
  const pane = focusId();
  const p = preset ? projectById(preset) : undefined;
  if (p && p.space !== state.space) switchSpace(p.space, { name: "main" });
  const kept = !preset && hasDraft(newKey(pane)) && draftProject.has(newKey(pane));
  const project = preset ?? (kept ? draftProject.get(newKey(pane)) : v.name === "main" ? v.project : v.name === "task" ? taskById(v.id)?.project : undefined);
  const from = newTaskOpen()?.from ?? v;
  setPaneView(focusId(), { name: "main" });
  setNewTaskOpen({ project: project && projectById(project)?.space === state.space ? project : undefined, from });
  setTimeout(() => inPane<HTMLTextAreaElement>("#new-task-input")?.focus(), 30);
}

function ProjectPick(props: { value?: string; onChange: (id?: string) => void }) {
  const [open, setOpen] = usePop();
  const cur = () => (props.value ? projectById(props.value) : undefined);
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button type="button" class="chip proj-chip" classList={{ on: open() }} onClick={() => setOpen(!open())} title={cur()?.folder ? tilde(cur()!.folder) : t("프로젝트|one")}>
        <Show when={cur()} fallback={<Icon name="folder" size={14} />}>{(c) => <ProjectBadge name={c().name} />}</Show>
        <span class="proj-chip-name">{cur()?.name ?? t("프로젝트 없음")}</span>
        <Icon name="down" size={12} class="muted" />
      </button>
      <Show when={open()}>
        <div class="pop proj-pop" role="menu">
          <div class="pop-label">{t("프로젝트")}</div>
          <For each={projectsShown(state.space)}>
            {(p) => (
              <button type="button" class="pop-item" role="menuitem" onClick={() => (props.onChange(p.id), setOpen(false))}>
                <ProjectBadge name={p.name} />
                <span class="pop-item-main">{p.name}</span>
                <span class="pop-item-sub">{midTrim(tilde(p.folder), 24)}</span>
                <span class="pop-check">{p.id === props.value && <Icon name="check" size={14} />}</span>
              </button>
            )}
          </For>
          <div class="pop-sep" />
          <button type="button" class="pop-item" role="menuitem" onClick={() => (props.onChange(undefined), setOpen(false))}>
            <Icon name="folder" size={14} class="muted" />
            <span class="pop-item-main">{t("프로젝트 없음")}</span>
            <span class="pop-check">{!props.value && <Icon name="check" size={14} />}</span>
          </button>
          <div class="pop-sep" />
          <button
            type="button"
            class="pop-item"
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              const dir = await pickFolder(t("프로젝트 폴더"));
              if (dir) props.onChange(addProject(state.space, dir));
            }}
          >
            <Icon name="plus" size={14} class="muted" />
            <span class="pop-item-main">{t("프로젝트 추가")}</span>
          </button>
        </div>
      </Show>
    </div>
  );
}

function NewTask(props: { project?: string; onProject: (id?: string) => void; pane: string }) {
  const p = () => (props.project ? projectById(props.project) : undefined);
  const account = () => chooseAccount(state.space, p()?.name ?? "");
  const computer = () => (p() ? (p()!.host ? { host: p()!.host! } : undefined) : chosenComputer());
  const send = (text: string, picked?: string[]) => {
    const words = text.replace(/^\/skill:\S+\s*(\(also use [^)]*\)\s*)?/, "");
    const id = createTask({
      space: state.space,
      title: titleOf(words || text),
      topic: p()?.name ?? "",
      ask: text,
      cwd: p()?.folder,
      project: p()?.id,
      isolate: state.settings.isolate,
      accountId: account(),
      host: computer()?.host,
      hostSpace: computer()?.space,
      hostAccount: computer() ? hostAccount(computer()!, state.space)?.id : undefined,
      ...(computer() ? hostPick(computer()!) : {}),
    });
    void rememberPickedFiles("task", id, picked);
    setPaneDraft(props.pane, null);
    focusPane(props.pane);
    openTask(id);
  };
  return (
    <div class="page hero-page new-task-page">
      <div class="hero">
        <Composer
          id="new-task-input"
          draftKey={newKey(props.pane)}
          big
          popDown
          autofocus
          placeholder={t("작업 내용")}
          files={() => (computer() ? (p() ? listFiles(computer()!.host, p()!.folder).catch(() => []) : Promise.resolve([])) : fsFiles(expand(p()?.folder || spaceById(state.space).folder || "~")))}
          upload={computer() ? (f) => sendFiles(computer()!.host, f) : undefined}
          onSend={send}
          commands={[
            btwCommand(() => `main:${chatKey(state.space, props.project)}`),
            ...feedbackCommands(),
            ...everyCommands().filter((c) => c.name !== "pet"),
            { name: "pet", desc: t("펫 만들기 · 뒤에 캐릭터 이름 (픽셀도 돼요)"), icon: "pet", run: (a: string) => send(`/skill:pet-maker ${a.trim() || petWords()}`) },
            ...skillCommands(() => ({ space: state.space, project: p()?.id }), computer() ? { host: computer()!.host, project: splitProjectId(p()?.id)?.id } : undefined).map((c) => ({
              ...c,
              run: (a: string, also: string[] = []) =>
                send(`/${c.name} ${also.length ? `(also use the ${also.join(", ")} skill${also.length > 1 ? "s" : ""}) ` : ""}${a}`.trim()),
            })),
          ]}
          status={
            <Show
              when={computer()}
              fallback={<StatusLine accountId={account()} space={state.space} />}
            >
              <HostStatus place={computer()!} />
            </Show>
          }
          left={
            <>
              <ProjectPick value={props.project} onChange={props.onProject} />
              <PermissionPicker value={state.settings.permission ?? "auto"} onChange={(x) => setState("settings", "permission", x)} />
            </>
          }
          right={<Show when={computer()} fallback={<AccountModel accountId={account()} />}>{(c) => <HostModel place={c()} />}</Show>}
        />
      </div>
    </div>
  );
}

export function MainView() {
  let box!: HTMLDivElement;
  const pane = usePane();
  const here = useView();
  const pid = pane?.id ?? focusId();
  const focused = usePaneFocused();
  const drafting = () => paneDraft(pid);
  const setDrafting = (d: Draft | null) => setPaneDraft(pid, d);
  const openRoot = () => {
    const v = view();
    let t = v.name === "task" ? taskById(v.id) : undefined;
    while (t?.parentId) t = taskById(t.parentId);
    return t?.id;
  };
  const project = () => {
    const v = here();
    const p = v.name === "main" ? projectById(v.project) : undefined;
    return p && p.space === state.space ? p : undefined;
  };
  createEffect(() => {
    const id = jumpMsg();
    if (!id) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = box?.querySelector(`[data-mid="${id}"]`);
        if (!el) return;
        holdScroll(1000, el);
        el.scrollIntoView({ block: "start" });
        setJumpMsg(undefined);
      }),
    );
  });
  const key = () => chatKey(state.space, project()?.id);
  const msgs = () => messagesIn(state.space).filter((m) => inChat(m, key()));
  const account = () => chooseAccount(state.space, project()?.name ?? "");
  const started = (m: CaptainMessage) =>
    (m.routes ?? []).flatMap((r) => (r.kind === "new" ? [taskById(r.taskId)].filter((t): t is Task => !!t) : []));
  const computer = () => (project() ? (project()!.host ? { host: project()!.host! } : undefined) : chosenComputer());
  const answering = () => ((d) => (d && !d.ui && !d.form?.length ? d : undefined))(asks()[0]);
  const sendMain = (text: string, picked?: string[]) => {
    const d = answering();
    if (d) {
      void rememberPickedFiles("task", d.taskId, picked);
      return void decide(d.id, text.trim());
    }
    const reply = throwThought(text, state.space, { project: project()?.id });
    void rememberPickedFiles("main", reply, picked);
  };
  const lastRow = createMemo(() => {
    const at = new Map<string, string>();
    for (const m of msgs()) for (const r of handed(m)) at.set(r.taskId, m.id);
    return at;
  });
  const retry = (m: CaptainMessage) => {
    const list = msgs();
    const i = list.findIndex((x) => x.id === m.id);
    const ask = list.slice(0, i).reverse().find((x) => x.from === "me");
    if (ask?.text) void editMain(ask.id, ask.text);
  };
  const asks = () =>
    allDecisions().filter((d) => {
      if (d.taskId.startsWith("main:")) return d.taskId === `main:${key()}`;
      const t = taskById(d.taskId);
      return !!t && t.space === state.space && (project() ? t.project === project()!.id : true);
    });
  const [hasNotes] = createResource(
    () => (project() ? [project()!.id, notesVersion()] as const : undefined),
    async ([id]) => !!(await readNotes(id)),
  );
  const projCounts = () => {
    const p = project();
    if (!p) return [];
    const top = projectTasks(p.id);
    const kept = top.filter((x) => !discarded(x));
    return [
      ...(["waiting", "failed", "running", "queued", "paused", "done"] as Status[]).map((st) => [st, kept.filter((x) => x.status === st).length, tr(statusLabel[st])] as const),
      ["discarded", top.length - kept.length, tr("버림")] as const,
    ].filter(([, n]) => n);
  };
  const toBottom = () => queueMicrotask(() => box && (box.scrollTop = box.scrollHeight));
  let shown = key();
  createEffect(
    on(
      () => [key(), msgs().length, msgs()[msgs().length - 1]?.pending, asks().length] as const,
      ([k]) => (k === shown ? toBottom() : (shown = k)),
      { defer: true },
    ),
  );
  const sent = () => msgs().filter((m) => m.from === "me").length;
  createEffect(on(sent, (n, was) => was !== undefined && n > was && queueMicrotask(() => toBottomSent(box))));
  createEffect(on(key, () => void warmMain(state.space, project()?.id)));

  const composer = (big: boolean) => (
    <Composer
      id="main-input"
      draftKey={`main:${key()}`}
      big={big}
      autofocus
      files={() => (computer() ? (project() ? listFiles(computer()!.host, project()!.folder).catch(() => []) : Promise.resolve([])) : fsFiles(expand(spaceById(state.space).folder || "~")))}
      upload={computer() ? (f) => sendFiles(computer()!.host, f) : undefined}
      commands={[
        btwCommand(() => `main:${key()}`),
        ...feedbackCommands(),
        ...everyCommands(),
        { name: "clear", desc: t("이 대화 비우기 · 작업과 결과는 그대로"), icon: "refresh", run: () => void resetMain(state.space, project()?.id).then(() => toast(t("대화를 비웠어요"))) },
        ...(computer()
          ?
            skillCommands(() => ({ space: state.space }), { host: computer()!.host, project: splitProjectId(project()?.id)?.id }).map((c) => ({ ...c, run: (a: string) => sendMain(`/${c.name} ${a}`.trim()) }))
          : skillCommands(() => ({ space: state.space, project: project()?.id }))),
      ]}
      placeholder={answering() ? t("다른 답 입력") : t("메시지 보내기|input")}
      onSend={sendMain}
      onTyping={() => void warmMain(state.space, project()?.id)}
      top={<BtwCard scope={`main:${key()}`} />}
      status={<StatusLine accountId={account()} space={state.space} agent={`captain:${key()}`} />}
      plus={plusFor({ main: true })}
      running={msgs().some((m) => m.pending)}
      onStop={() => void stopMain(key())}
      stopKind="stop"
      left={<PermissionPicker value={state.settings.permission ?? "auto"} onChange={(p) => setState("settings", "permission", p)} />}
      right={<AccountModel accountId={account()} up={!big} rest="low" />}
    />
  );

  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !drafting() || !focused() || e.defaultPrevented || !noModifiers(e) || e.isComposing) return;
    if (document.querySelector(".new-task-page :is(.pop, .cpick, .plus-menu)")) return;
    const input = inPane<HTMLTextAreaElement>("#new-task-input", pid);
    if (input?.value.trim() && document.activeElement === input) return;
    e.preventDefault();
    e.stopPropagation();
    closeNewTask(pid);
  };
  window.addEventListener("keydown", esc, true);
  onCleanup(() => window.removeEventListener("keydown", esc, true));

  return (
    <div class="view main-view">
      <Show when={drafting()}>
        {(d) => (
          <>
            <header class="head" data-tauri-drag-region>
              <SidebarToggle />
              <h1 class="head-title">{t("새 작업")}</h1>
              <span class="spacer" data-tauri-drag-region />
              <Show when={!(paneState(pid)?.fresh && paneCount() > 1)}>
                <button class="icon-btn" title={`${t("닫기")} esc`} aria-label={t("닫기")} onClick={() => closeNewTask(pid)}>
                  <Icon name="x" size={16} />
                </button>
              </Show>
              <PaneControls />
            </header>
            <NewTask pane={pid} project={d().project} onProject={(id) => setDrafting({ ...drafting()!, project: id })} />
          </>
        )}
      </Show>
      <Show when={!drafting()}>
      <HostCtx.Provider value={() => computer()?.host}>
      <header class="head" data-tauri-drag-region>
        <SidebarToggle />
        <h1 class="head-title">
          <Show when={project()} fallback={t("메인")}>
            {(p) => (
              <span class="head-proj-name" title={tilde(p().folder)}>
                <ProjectBadge name={p().name} />
                <span class="head-proj">{p().name}</span>
              </span>
            )}
          </Show>
        </h1>
        <Show when={!project() && msgs().length}>
          <RequestBoard
            msgs={msgs()}
            started={started}
            onJump={(id) => (holdScroll(900, box), box?.querySelector(`[data-mid="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }))}
          />
        </Show>
        <Show when={projCounts().length}>
          <span class="head-counts">
            <For each={projCounts()}>{([st, n, word]) => <span class={`req-tag ${st}`}>{word} {n}</span>}</For>
          </span>
        </Show>
        <span class="spacer" data-tauri-drag-region />
        <Show when={project() && hasNotes()}>
          <button class="icon-btn" title={t("프로젝트 노트 · 작업이 남긴 진행 상황")} onClick={() => previewFile(notesPath(project()!.id))}>
            <Icon name="file" size={16} />
          </button>
        </Show>
        <PanelButton on={panelOpen() && focused()} />
        <PaneControls />
      </header>
      <Show
        when={msgs().length}
        fallback={
          <Show when={project()} fallback={<Hero composer={composer(true)} asks={asks()} />}>
            {(p) => (
              <>
                <ProjectStrip project={p().id} all />
                <div class="thread proj-empty">
                  <div class="thread-inner convo">
                    <Picks project={p().id} />
                  </div>
                </div>
                <div class="dock">
                  <div class="dock-inner">
                    <SetupNotice />
                    <AskDock list={asks()} />
                    {composer(false)}
                  </div>
                </div>
              </>
            )}
          </Show>
        }
      >
        <Show when={project()}>{(p) => <ProjectStrip project={p().id} />}</Show>
        <div class="thread" ref={(el) => { box = el; onCleanup(keepBottom(el, undefined, { key: () => inSpace(state.space, `main/${key()}`) })); }}>
          <div class="thread-inner convo">
            <For each={msgs()}>
              {(m) => (
                <Show
                  when={m.from === "me"}
                  fallback={
                    <Show when={!onItsOwn(m) || (!m.pending && shows(m))}>
                      <Reply m={m} retry={() => retry(m)} active={openRoot()} lastRow={(id) => lastRow().get(id)} full={!!project()} />
                    </Show>
                  }
                >
                  <Show when={answerOf(m.text ?? "")} fallback={<UserMsg id={m.id} text={m.text ?? ""} at={m.at} from={m.via === "main" ? t("메인에서") : undefined} onEdit={m.via === "main" ? undefined : (t) => void editMain(m.id, t)} />}>
                    {(a) => <AnsweredCard q={a().q} a={a().a} />}
                  </Show>
                </Show>
              )}
            </For>
          </div>
        </div>
        <div class="dock">
          <div class="dock-inner">
            <SetupNotice quiet={msgs().some((m) => isNoAccount(m.error))} />
            <AskDock list={asks()} />
            {composer(false)}
          </div>
        </div>
      </Show>
      </HostCtx.Provider>
      </Show>
    </div>
  );
}


const TONE_ORDER = ["bad", "ask", "review", "live", "idle", "done"] as const;
const toneRank = (x: Task) => (discarded(x) ? TONE_ORDER.length : TONE_ORDER.indexOf(stateMeta(x).tone));
const projectTasks = (project: string) =>
  tasksShown(state.space)
    .filter((x) => x.project === project && x.space === state.space && !x.parentId && !x.answer && !x.archived && !x.agent && !idleRun(x))
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || toneRank(a) - toneRank(b) || (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));


function ProjectStrip(props: { project: string; all?: boolean }) {
  const list = () => projectTasks(props.project);
  const fold = () => !props.all && list().length > 3;
  const [opened, setOpened] = kept(() => inSpace(state.space, `strip/${props.project}`), false);
  const open = () => !fold() || opened();
  const lead = () => [...list()].sort((a, b) => toneRank(a) - toneRank(b))[0];
  return (
    <Show when={props.all || list().length}>
      <div class="req-board proj-board" classList={{ open: fold() && open(), folded: fold() }}>
        <Show when={fold()}>
          <button class="req-head" onClick={() => setOpened(!open())} aria-expanded={open()}>
            <span class="req-sum">
              <span class="req-total">{t("작업 {n}|board", { n: list().length })}</span>
            </span>
            <Show when={!open() && lead()}>
              {(x) => (
                <span class="req-now">
                  {x().title}
                  <span class={`proj-lead tone-${stateMeta(x()).tone}`}> · {stateMeta(x()).text}</span>
                </span>
              )}
            </Show>
            <Icon name="chevron" size={12} class="req-chev" />
          </button>
        </Show>
        <Show when={open()}>
          <ProjectTasks list={list()} />
        </Show>
      </div>
    </Show>
  );
}

export function ProjectTasks(props: { list: Task[] }) {
  const list = () => props.list;
  return (
    <Show when={list().length} fallback={<p class="proj-tasks-empty">{t("작업 없음")}</p>}>
      <div class="proj-tasks">
        <For each={list()}>
          {(x) => {
            const meta = () => stateMeta(x);
            return (
              <button class="sb-row proj-task" classList={{ [`tone-${meta().tone}`]: true, past: x.status === "done" && x.worktree?.state !== "open" }} onClick={() => openTask(x.id)} title={x.title}>
                <Glyph t={x} />
                <span class="sb-title">{x.title}</span>
                <span class="sb-meta">{meta().text}</span>
              </button>
            );
          }}
        </For>
      </div>
    </Show>
  );
}


type Req = { id: string; text: string; tasks: Task[]; state: "ask" | "live" | "review" | "done"; at: number };

type ReqState = Status | "inreview" | "merged" | "discarded";
const REQ_WORD: Record<ReqState, string> = { ...statusLabel, inreview: "병합 필요", merged: "병합됨", discarded: "버림" };
const reqState = (t: Task): ReqState =>
  discarded(t) ? "discarded" : t.status === "done" ? (awaitsMerge(t) ? "inreview" : t.worktree?.state === "merged" ? "merged" : "done") : t.status;

const boardOpen = () => !!peek(inSpace(state.space, "reqBoard"));
const setBoardOpen = (v: boolean) => put(inSpace(state.space, "reqBoard"), v, { initial: false });
try {
  const old = JSON.parse(localStorage.getItem("ondra.reqBoardOpen") ?? "null") as Record<string, boolean> | null;
  if (old && typeof old === "object") for (const [space, v] of Object.entries(old)) v === true && put(inSpace(space, "reqBoard"), true, { quiet: true });
  localStorage.removeItem("ondra.reqBoardOpen");
} catch {
}

function RequestBoard(props: { msgs: CaptainMessage[]; started: (m: CaptainMessage) => Task[]; onJump: (id: string) => void }) {
  const open = boardOpen;
  const setOpen = setBoardOpen;
  let board!: HTMLDivElement;
  const away = (e: PointerEvent) => open() && board && !board.contains(e.target as Node) && setOpen(false);
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !open() || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  };
  window.addEventListener("pointerdown", away, true);
  window.addEventListener("keydown", esc, true);
  onCleanup(() => {
    window.removeEventListener("pointerdown", away, true);
    window.removeEventListener("keydown", esc, true);
  });
  const reqs = createMemo<Req[]>(() => {
    const out: Req[] = [];
    let ask: CaptainMessage | undefined;
    const own = new Set(props.msgs.filter((m) => m.from !== "me").flatMap((m) => props.started(m).map((t) => t.id)));
    const carried = (t: Task, seen = new Set<string>()): Task[] => {
      if (seen.has(t.id)) return [];
      seen.add(t.id);
      return [t, ...allTasks().filter((x) => (x.follows === t.id || x.group === t.id) && !own.has(x.id)).flatMap((x) => carried(x, seen))];
    };
    for (const m of props.msgs) {
      if (m.from === "me") {
        ask = m;
        continue;
      }
      const tasks = props.started(m).flatMap((t) => carried(t));
      if (!ask || !tasks.length) continue;
      const prev = out.find((r) => r.id === ask!.id);
      if (prev) prev.tasks.push(...tasks.filter((t) => !prev.tasks.includes(t)));
      else out.push({ id: ask.id, text: ((t) => t.split("\n").find((l) => l.trim() && !/^https?:\/\//.test(l.trim())) ?? t)(((a) => a.rest.trim() || a.skills.join(", "))(skillAsk(ask.text ?? ""))), tasks: [...tasks], state: "done", at: 0 });
    }
    for (const r of out) {
      const all = r.tasks.filter((t) => !discarded(t)).flatMap((t) => [t, ...(t.status === "done" ? [] : kidsOf(t.id))]);
      r.state = all.some((t) => t.status === "waiting" || t.status === "failed")
        ? "ask"
        : all.some((t) => t.status === "running" || t.status === "queued" || t.status === "paused")
          ? "live"
          : all.some((t) => reqState(t) === "inreview")
            ? "review"
            : "done";
      r.at = Math.max(...r.tasks.map((t) => endedAt(t) ?? t.startedAt ?? t.createdAt));
    }
    const fresh = Date.now() - 10 * 60_000;
    return out.filter((r) => r.state !== "done" || r.at > fresh).reverse();
  });
  const listed = () => [...new Set(reqs().flatMap((r) => r.tasks))];
  const ORDER: ReqState[] = ["waiting", "failed", "running", "inreview", "queued", "paused", "done", "merged", "discarded"];
  const counts = () => {
    const of = (sts: ReqState[]) => sts.map((st) => [st, listed().filter((t) => reqState(t) === st).length, tr(REQ_WORD[st])] as const).filter(([, n]) => n);
    const now = of(["waiting", "failed", "inreview", "running", "paused"]);
    return now.length ? now : of(["queued", "done", "merged", "discarded"]);
  };
  const sameAsState = (s: string, st: ReqState) => {
    const x = s.trim();
    return x.toLowerCase() === tr(REQ_WORD[st]).toLowerCase() || x.replace(/\s*(중|됨)$/, "") === REQ_WORD[st] || (st === "waiting" && x === "응답 대기 중");
  };
  const doing = (t: Task) => {
    const s = (t.status === "waiting" ? nowText(t.now) : t.intent || nowText(t.now)).trim();
    return s && s !== t.title && !sameAsState(s, t.status) ? s : "";
  };
  const rowState = (r: Req): ReqState => {
    if (r.state === "done") {
      const kept = r.tasks.filter((t) => !discarded(t));
      return !kept.length ? "discarded" : kept.every((t) => reqState(t) === "merged") ? "merged" : "done";
    }
    const live = ORDER.filter((st) => st !== "done" && st !== "merged" && st !== "discarded");
    return live.find((st) => r.tasks.some((t) => reqState(t) === st)) ?? (r.state === "review" ? "inreview" : "running");
  };
  const going = (r: Req) => r.state === "ask" || r.state === "live";
  const resultOf = (r: Req) => [...props.msgs].reverse().find((m) => m.after && shows(m) && r.tasks.some((t) => t.id === m.after))?.id;
  const steps = (r: Req) => {
    const ps = r.tasks[0].plan.filter((p) => p.state !== "skip");
    return ps.length ? { done: ps.filter((p) => p.state === "done").length, all: ps.length } : undefined;
  };
  const stepNow = (r: Req) => {
    const t = focus(r);
    if (!t) return "";
    const s = ((t.status === "waiting" ? nowText(t.now) : t.plan.find((p) => p.state === "now")?.text ?? doing(t)) ?? "").trim();
    return sameAsState(s, rowState(r)) || sameAsState(s, t.status) ? "" : s;
  };
  const focus = (r: Req) => {
    const all = r.tasks.flatMap((t) => [t, ...kidsOf(t.id)]);
    const pick = (ok: (t: Task) => boolean) => all.find(ok);
    return (
      pick((t) => t.status === "waiting" || t.status === "failed") ??
      pick((t) => t.status === "running") ??
      pick((t) => t.status === "queued" || t.status === "paused") ??
      pick((t) => reqState(t) === "inreview") ??
      r.tasks[r.tasks.length - 1]
    );
  };
  const when = (t: Task) => (t.status === "running" && t.startedAt ? compact(now() - t.startedAt) : tr(REQ_WORD[reqState(t)]));
  return (
    <Show when={reqs().length}>
      <div class="req-board" ref={board} classList={{ open: open() }}>
        <button class="req-head" onClick={() => setOpen(!open())} aria-expanded={open()}>
          <span class="req-sum">
            <For each={counts()}>
              {([st, n, word], i) => (
                <>
                  <Show when={i()}><span class="req-sep">·</span></Show>
                  <span class={`req-tag ${st}`}>
                    <GlyphMark g={(st === "merged" ? "done" : st) as GlyphKind} class="req-g" />
                    {word} <b>{n}</b>
                  </span>
                </>
              )}
            </For>
          </span>
          <Icon name="chevron" size={12} class="req-chev" />
        </button>
        <Show when={open()}>
          <ul class="req-list">
            <For each={reqs()}>
              {(r) => (
                <li classList={{ "req-paused": rowState(r) === "paused" }}>
                  <button class="req-row" onClick={() => (r.state === "done" ? props.onJump(resultOf(r) ?? r.id) : openTask(focus(r).id))} onContextMenu={taskContextMenu(focus(r).id)} title={r.text}>
                    <Switch fallback={<i class={`req-dot ${rowState(r) === "merged" ? "done" : rowState(r)}`} />}>
                      <Match when={rowState(r) === "discarded"}><GlyphMark g="discarded" class="req-glyph" /></Match>
                      <Match when={rowState(r) === "inreview"}><GlyphMark g="inreview" class="req-glyph" /></Match>
                    </Switch>
                    <span class="req-text">{r.text}</span>
                    <Show
                      when={r.tasks.length > 1}
                      fallback={
                        <>
                          <Show when={going(r) && stepNow(r)}>{(n) => <span class="req-step-now">{n()}</span>}</Show>
                          <Show when={going(r) && steps(r)}>
                            {(st) => (
                              <span class="req-steps" title={t("할 일 {done}/{n} 완료", { done: st().done, n: st().all })}>
                                <i class="req-bar"><b style={{ width: `${(st().done / st().all) * 100}%` }} /></i>
                                {t("할 일 {done}/{all}", { done: st().done, all: st().all })}
                              </span>
                            )}
                          </Show>
                        </>
                      }
                    >
                      <span class="req-steps">{t("{n}개 중 {done}개 완료", { done: r.tasks.filter((x) => x.status === "done").length, n: r.tasks.length })}</span>
                    </Show>
                    <span class={`req-state ${rowState(r)}`}>{tr(REQ_WORD[rowState(r)])}</span>
                  </button>
                  <Show when={rowState(r) === "paused"}>
                    <button class="req-end" title={tr("이 작업을 여기서 끝내요")} onClick={() => r.tasks.filter((x) => x.status === "paused").forEach((x) => finishTask(x.id))}>
                      {tr("끝내기")}
                    </button>
                  </Show>
                  <Show when={r.tasks.length > 1}>
                    <For each={r.tasks}>
                      {(x) => (
                        <button class="req-job" onClick={() => openTask(x.id)} title={x.title}>
                          <span class="req-job-title">{x.title}</span>
                          <Show when={x.status !== "done" && doing(x)}><span class="req-job-now">{doing(x)}</span></Show>
                          <span class={`req-job-time ${reqState(x)}`}>{when(x)}</span>
                        </button>
                      )}
                    </For>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </div>
    </Show>
  );
}

function petCommand(arg: string) {
  const words = arg.trim() || petWords();
  const skill = skillCommands(() => ({ space: state.space })).find((c) => c.name === "skill:pet-maker");
  if (skill) skill.run(words);
  else toast(t("펫 만들기 스킬을 찾지 못했어요"));
}

function everyCommands(): Command[] {
  return [
    { name: "side", desc: t("사이드 채팅 열기"), keys: shortcutHint("side"), icon: "message", run: (a) => (openPanel("side"), a.trim() && void sendSide(sideHere(), a)) },
    { name: "flow", desc: t("작업 흐름 열기"), keys: shortcutHint("flow"), icon: "branch", run: () => openPanel("flow") },
    { name: "ask", desc: t("권한: {name}", { name: t("매번 묻기") }), icon: "lock", run: () => setState("settings", "permission", "ask") },
    { name: "auto", desc: t("권한: {name}", { name: t("자동 판단") }), icon: "bolt", run: () => setState("settings", "permission", "auto") },
    { name: "full", desc: t("권한: {name}", { name: t("전체 권한") }), icon: "shield", run: () => setState("settings", "permission", "full") },
    { name: "pet", desc: t("펫 만들기 · 뒤에 캐릭터 이름 (픽셀도 돼요)"), icon: "pet", run: (a) => petCommand(a) },
    { name: "remember", desc: t("메모리에 저장"), icon: "memory", run: (a) => a.trim() && addMemory(a, "space", { space: state.space }) },
    { name: "memory", desc: t("메모리 열기"), icon: "memory", run: () => setView({ name: "memory" }) },
    { name: "settings", desc: t("설정 열기"), keys: shortcutHint("settings"), icon: "gear", run: () => setView({ name: "settings" }) },
  ];
}
