import { chatPermission, setChatPermission } from "../state/permission";
import { setDraft } from "../state/drafts";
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
import { chooseAccount, createTask, decide, finishTask, modelPool, NO_ACCOUNT, pickSpaceModel, togglePin } from "../engine/tasks";
import { batch, createEffect, createMemo, createResource, createSignal, createRoot, onCleanup, For, type JSX, Match, on, Show, Switch } from "solid-js";
import { accountById, accountsIn, allDecisions, allTasks, decisionFor, projectById, projectsShown, tasksShown, spaceById, kidsOf, state, taskById } from "../state/store";
import { ProjectBadge } from "../ui/ProjectBadge";
import { switchSpace } from "../state/workspace";
import { discarded } from "../state/progress";
import { fsFiles } from "../lib/native";
import { rememberPickedFiles } from "../engine/pickedFiles";
import { HostCtx, listFiles, sendFiles, srcOf } from "../engine/far";
import { splitProjectId, splitSpaceId, toThere } from "../state/mirror";
import { jobShot, resultOfTask } from "../engine/results";
import { expand, tilde } from "../engine/rpc";
import type { CaptainMessage, Decision, Permission, Status, Task } from "../state/types";
import { deeper, selectTab, addTab, blankPane, closePane, closeTab, setTyped, stepView, workTabs, focusId, focusPane, hoverTask, inPane, jumpMsg, layout, newTaskOpen, openPanel, openTask, paneCount, paneDraft, paneState, hoverOn, setJumpMsg, setNewTaskOpen, setPaneDraft, setPaneView, setView, splitPane, toast, view, type Draft, type View, previewFile } from "../state/ui";
import { usePane, usePaneFocused, useView } from "../state/panes";
import { chatKey, editMain, inChat, mainDraft, mainThought, resetMain, retryMain, STEP_MARK, thoughtOf, stopMain, throwThought, warmMain } from "../engine/captain";
import { messagesIn } from "../state/shared";
import { addMemory } from "../engine/memory";
import { BtwCard, btwCommand, plusFor, skillCommands } from "../ui/Aside";
import type { Command } from "../ui/Composer";
import { petWords } from "./PetSettings";
import { sendSide, sideHere } from "../engine/aside";
import { allSessions, continueSession, sessionsIn } from "../engine/importer";
import { engine } from "../engine/rpc";
import { agoIn, compact, endedAt, midTrim, now, short, soon, statusLabel, titleOf } from "../ui/bits";
import { BlockView } from "../ui/Blocks";
import { Composer, hasDraft } from "../ui/Composer";
import { handComposer } from "../ui/glide";
import { Fold } from "../ui/Fold";
import { Icon } from "../ui/Icon";
import { OndraMark } from "../ui/OndraMark";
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
import { pickProjectFolder } from "../state/projects";
import { askApp, hasApp, hostOfProject, hostOfSpace, onHost, openShelves, shelf } from "../state/shelf";
import { refreshSuggestions, suggestionsFor, suggestLoading } from "../engine/suggest";
import { Glyph, GlyphMark, SidebarToggle, stateMeta, type GlyphKind } from "./Sidebar";
import { openAddAccount } from "./Settings";
import { t, t as tr } from "../i18n";
import { PaneControls, PanelButton } from "./PaneControls";
import { ShareSpace } from "../ui/ShareSpace";
import { PageBar } from "./PageBar";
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
export function handed(m: CaptainMessage): { taskId: string }[] {
  const out: { taskId: string }[] = [];
  for (const r of m.routes ?? []) {
    if ((r.kind !== "new" && r.kind !== "append") || out.some((x) => x.taskId === r.taskId)) continue;
    out.push({ taskId: r.taskId });
  }
  return out;
}
export const shows = (m: CaptainMessage) =>
  !!m.error || !!m.reply?.trim() || (m.routes ?? []).some((r) => r.kind === "new" || r.kind === "append" || r.kind === "stop" || r.kind === "remember" || r.kind === "routine" || r.kind === "alarm" || r.kind === "guard" || (r.kind === "answer" && (!!r.text.trim() || r.blocks.length > 0)));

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

function JobRow(props: { taskId: string; live: boolean; active?: boolean; full?: boolean }) {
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
          return "";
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
            title={x().title}
          >
            <Glyph t={x()} />
            <span class="job-title">{x().title}</span>
            <Show when={detail()}>
              <span class="job-detail">{detail()}</span>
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
  const [open, setOpen] = kept(() => `fold/${props.m.error ? "think" : "worked"}/${props.m.id}`, false, { many: true });
  const steps = () => props.m.steps ?? [];
  const lines = () => {
    const said = props.m.error ? thoughtOf(chatKey(props.m.space, props.m.project), props.m.id).split("\n").map((l) => l.trim()).filter(Boolean) : [];
    return said.length ? said : steps().map((s) => STEP_MARK + s);
  };
  const label = () => [steps().length ? stepsSummary(steps()) : t("생각한 내용"), ...(props.m.took && props.m.took >= 1000 ? [short(props.m.took)] : [])].join(" · ");
  return (
    <div class="reply-think worked" classList={{ open: open() }}>
      <button type="button" class="reply-thinking" aria-expanded={open()} onClick={() => setOpen(!open())}>
        {label()}
        <Icon name="chevron" size={12} class="reply-think-chev" />
      </button>
      <Show when={open()}>
        <div class="reply-thought">
          <StepLines lines={lines()} />
        </div>
      </Show>
    </div>
  );
}

export function Reply(props: { m: CaptainMessage; retry?: () => void; active?: string; lastRow: (taskId: string) => string | undefined; full?: boolean }) {
  const routes = () => props.m.routes ?? [];
  const rows = () => handed(props.m);
  const copyText = () => [props.m.reply, ...routes().map((r) => (r.kind === "answer" ? r.text : ""))].filter(Boolean).join("\n\n");
  const firstAnswer = () => routes().findIndex((r) => r.kind === "answer");
  const answerText = () => {
    if (props.m.pending) return mainDraft(chatKey(props.m.space, props.m.project), props.m.id) || props.m.partial || "";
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
              <>
              <Show when={props.m.steps?.length || thoughtOf(chatKey(props.m.space, props.m.project), props.m.id)}><Worked m={props.m} /></Show>
              <Show when={props.m.partial}>{(text) => <Markdown class="msg-text" text={text()} />}</Show>
              <div class="reply-error">
                <Icon name="alert" size={14} />
                <span>{isNoAccount(err()) ? t("계정 없음|notice") : err()}</span>
                <Show
                  when={isNoAccount(err())}
                  fallback={<Show when={props.retry}><button class="retry" onClick={props.retry}><Icon name="refresh" size={14} />{t("다시 시도")}</button></Show>}
                >
                  <button class="retry" onClick={() => addAccount()}><Icon name="plus" size={14} />{t("계정 추가")}</button>
                </Show>
              </div>
              </>
            )}
          </Match>
          <Match when={true}>
            <Show when={props.m.steps?.length}><Worked m={props.m} /></Show>
            <Show when={props.m.reply}><p class="reply-line">{props.m.reply}</p></Show>
            <Show when={!props.m.reply && !routes().length}>
              <div class="reply-error">
                <Icon name="alert" size={14} />
                <span>{t("응답을 받지 못했어요")}</span>
                <Show when={props.retry}><button class="retry" onClick={props.retry}><Icon name="refresh" size={14} />{t("다시 시도")}</button></Show>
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
                        <span>{t("메모리에 저장|note")} · {noted(a().memoryId)}</span>
                      </div>
                    )}
                  </Match>
                </Switch>
              )}
            </For>
            <Show when={rows().length}>
              <div class="job-rows">
                <For each={rows()}>{(r) => <JobRow taskId={r.taskId} live={props.lastRow(r.taskId) === props.m.id} active={props.active === r.taskId} full={props.full} />}</For>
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
  const [at, setAt] = createSignal<string>();
  const list = createMemo(() => [...props.list].sort((a, b) => Number(b.taskId.startsWith("main:")) - Number(a.taskId.startsWith("main:"))));
  const n = () => Math.max(0, list().findIndex((d) => d.id === at()));
  return (
    <Show when={list().length}>
      <div class="ask-stack" classList={{ many: list().length > 1 }}>
        <div class="ask-dock">
          <For each={list()}>{(d, i) => <div hidden={i() !== n()}><DecisionCard d={d} dock keys={i() === n()} ownBelow={d.taskId.startsWith("main:")} /></div>}</For>
        </div>
        <Show when={list().length > 1}>
          <button class="ask-next" aria-label={t("다음 질문")} onClick={() => setAt(list()[(n() + 1) % list().length].id)}>
            {n() + 1}/{list().length}
            <Icon name="chevron" size={12} />
          </button>
        </Show>
      </div>
    </Show>
  );
}

function Picks(props: { project?: string; wait?: boolean }) {
  const key = () => chatKey(state.space, props.project);
  createEffect(on(key, () => void refreshSuggestions(state.space, props.project)));
  const picks = () => suggestionsFor(key());
  const far = () => hostOfSpace(state.space);
  const [away] = createResource(
    () => (far() && hasApp(far()!) ? [far()!, state.space, props.project] as const : undefined),
    ([host, space, project]) => askApp<{ source: string; path: string; title: string; updatedAt: number; sourceName: string }[]>(host, "sessions", [space, project], 60_000).catch(() => []),
  );
  const sessions = () => (far() ? (away() ?? []) : sessionsIn(state.space, props.project));
  const carryOn = (s: { path: string; sourceName: string }) => {
    const here = allSessions().find((x) => x.path === s.path);
    return far() ? onHost<string>(far()!, "continueSession", state.space, s.path) : continueSession(here!, state.space, s.sourceName);
  };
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
                    openTask(await carryOn(s));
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

createRoot(() => createEffect(on(() => state.space, () => paneCount() < 2 && workTabs().length < 2 && setNewTaskOpen(null), { defer: true })));
const newKey = (pane: string) => `new:${state.space}:${pane}`;
const lastDraft = new Map<string, Draft>();
setTyped((pane) => hasDraft(newKey(pane)));
createRoot(() => createEffect(() => {
  for (const [id, p] of Object.entries(layout().panes)) if (p.draft) lastDraft.set(newKey(id), p.draft);
}));
function closeNewTask(pane = focusId()) {
  const p = paneState(pane);
  if (p?.fresh && paneCount() > 1) return void closePane(pane);
  if (p?.fresh && workTabs().length > 1) return void closeTab();
  const from = p?.draft?.from;
  setPaneDraft(pane, null);
  if (from) setPaneView(pane, from);
}
export function startNewTask(preset?: string, text?: string, pinned?: boolean) {
  const v = view();
  const pane = focusId();
  const p = preset ? projectById(preset) : undefined;
  if (p && p.space !== state.space) switchSpace(p.space, { name: "main" });
  const kept = preset === undefined && hasDraft(newKey(pane)) && lastDraft.has(newKey(pane));
  const project = preset ?? (kept ? lastDraft.get(newKey(pane))!.project : v.name === "main" ? v.project : v.name === "task" ? taskById(v.id)?.project : undefined);
  const draft = { project: project && projectById(project)?.space === state.space ? project : undefined, permission: kept ? lastDraft.get(newKey(pane))!.permission : undefined, pinned };
  if (v.name === "settings") stepView(-1, (x) => x.name !== "settings");
  const waiting = preset === undefined && !text && !newTaskOpen() ? workTabs().find((x) => Object.values(x.layout.panes).some((p) => p.draft)) : undefined;
  if (waiting) {
    selectTab(waiting.id);
    focusPane(Object.keys(waiting.layout.panes).find((id) => waiting.layout.panes[id].draft)!);
  } else if (text) batch(() => (addTab({ ...blankPane(), ...deeper(paneState(pane)), draft, fresh: true }), setDraft(newKey(focusId()), text)));
  else if (newTaskOpen() && paneCount() < 2 && !hasDraft(newKey(focusId()))) preset !== undefined && setNewTaskOpen(draft);
  else addTab({ ...blankPane(), ...deeper(paneState(pane)), draft, fresh: true });
  setTimeout(() => inPane<HTMLTextAreaElement>("#new-task-input")?.focus(), 30);
}

function ProjectPick(props: { value?: string; onChange: (id?: string) => void; back: () => void; word?: boolean }) {
  const [open, setOpen] = usePop();
  const [find, setFind] = createSignal("");
  const [at, setAt] = createSignal(0);
  let pop: HTMLDivElement | undefined;
  const cur = () => (props.value ? projectById(props.value) : undefined);
  const all = () => projectsShown(state.space);
  const list = createMemo(() => all().filter((p) => `${p.name} ${p.folder}`.toLowerCase().includes(find().trim().toLowerCase())));
  const twin = (name: string) => all().filter((p) => p.name === name).length > 1;
  const toggle = () => {
    if (open()) return setOpen(false);
    setFind("");
    setAt(Math.max(0, all().findIndex((p) => p.id === props.value)));
    setOpen(true);
  };
  const pick = (id?: string) => {
    setOpen(false);
    props.onChange(id);
    props.back();
  };
  const add = async () => {
    setOpen(false);
    const id = await pickProjectFolder(state.space);
    if (id) pick(id);
  };
  const keys = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setOpen(false), props.back());
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = list().length;
      if (n) setAt((at() + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
      requestAnimationFrame(() => pop?.querySelector(".pop-item.at")?.scrollIntoView({ block: "nearest" }));
    } else if (e.key === "Enter") {
      if (e.target instanceof HTMLButtonElement) return;
      e.preventDefault();
      const p = list()[at()];
      if (p) pick(p.id);
    }
  };
  return (
    <div class="picker" data-pops={props.word ? "down" : "up"} onClick={(e) => e.stopPropagation()}>
      <button type="button" class={props.word ? "proj-word" : "proj-tab"} classList={{ on: open() }} aria-haspopup="dialog" aria-expanded={open()} onClick={toggle}>
        <Show when={!props.word}><Icon name="folder" size={16} /></Show>
        <span class="proj-chip-name">{cur()?.name ?? t("프로젝트 선택")}</span>
      </button>
      <Show when={open()}>
        <div class="pop proj-pop" role="dialog" aria-label={t("프로젝트 선택")} ref={(el) => { pop = el; onCleanup(() => el.contains(document.activeElement) && queueMicrotask(props.back)); }} onKeyDown={keys}>
          <label class="proj-find">
            <Icon name="search" size={16} />
            <input ref={(el) => setTimeout(() => el.focus(), 0)} placeholder={t("프로젝트 검색")} aria-label={t("프로젝트 검색")} spellcheck={false} value={find()} onInput={(e) => (setFind(e.currentTarget.value), setAt(0))} />
          </label>
          <div class="pop-sep" />
          <div class="proj-list">
            <For each={list()} fallback={<p class="proj-none">{t("찾는 프로젝트가 없어요")}</p>}>
              {(p, i) => (
                <button type="button" class="pop-item" classList={{ at: at() === i() }} aria-current={p.id === props.value} title={tilde(p.folder)} onMouseMove={() => setAt(i())} onClick={() => pick(p.id)}>
                  <Icon name="folder" size={16} />
                  <span class="pop-item-main">{p.name}</span>
                  <Show when={twin(p.name)}><span class="pop-item-sub">{midTrim(tilde(p.folder), 24)}</span></Show>
                  <span class="pop-check">{p.id === props.value && <Icon name="check" size={16} />}</span>
                </button>
              )}
            </For>
          </div>
          <div class="pop-sep" />
          <button type="button" class="pop-item" onClick={() => void add()}>
            <Icon name="plus" size={16} />
            <span class="pop-item-main">{t("프로젝트 추가")}</span>
          </button>
          <Show when={props.value}>
            <button type="button" class="pop-item" onClick={() => pick()}>
              <Icon name="x" size={16} />
              <span class="pop-item-main">{t("프로젝트 없이 시작")}</span>
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function NewTask(props: { project?: string; onProject: (id?: string) => void; permission?: Permission; onPermission: (p: Permission) => void; pane: string; pinned?: boolean }) {
  const back = () => inPane<HTMLTextAreaElement>("#new-task-input", props.pane)?.focus();
  const p = () => (props.project ? projectById(props.project) : undefined);
  const account = () => chooseAccount(state.space, p()?.name ?? "");
  const computer = () => (!p() || p()!.host ? chosenComputer() : undefined);
  const permission = () => props.permission ?? chatPermission(state.space, props.project);
  const send = (text: string, files?: string[]) => {
    const words = text.replace(/^\/skill:\S+\s*(\(also use [^)]*\)\s*)?/, "");
    const id = createTask({
      space: state.space,
      title: titleOf(words || text),
      topic: p()?.name ?? "",
      ask: text,
      talk: true,
      cwd: p()?.folder,
      project: p()?.id,
      isolate: state.settings.isolate,
      permission: permission(),
      accountId: account(),
      host: computer()?.host,
      hostSpace: computer()?.space,
      hostAccount: computer() && !hasApp(computer()!.host) ? hostAccount(computer()!, state.space)?.id : undefined,
      ...(computer() && !hasApp(computer()!.host) ? hostPick(computer()!) : {}),
    });
    if (props.pinned) togglePin(id);
    void rememberPickedFiles("task", id, files);
    handComposer(inPane(".composer", props.pane));
    batch(() => {
      focusPane(props.pane);
      setPaneView(props.pane, { name: "task", id });
    });
  };
  return (
    <div class="page new-task-page">
      <div class="new-head">
        <OndraMark size={48} />
        <h2 class="new-title">
          <Show when={p()} fallback={t("무엇을 만들까요?")}>
            <For each={t("{p}에서 무엇을 만들까요?", { p: "\u0000" }).split(/(\u0000)/)}>
              {(x) => (x === "\u0000" ? <ProjectPick word value={props.project} onChange={props.onProject} back={back} /> : x)}
            </For>
          </Show>
        </h2>
      </div>
      <div class="new-foot">
        <Composer
          id="new-task-input"
          draftKey={newKey(props.pane)}
          big
          autofocus
          shelf={<ProjectPick value={props.project} onChange={props.onProject} back={back} />}
          placeholder={t("메시지 보내기|input")}
          files={() => (computer() ? listFiles(computer()!.host, p()?.folder || spaceById(state.space).folder || "~").catch(() => []) : fsFiles(expand(p()?.folder || spaceById(state.space).folder || "~")))}
          upload={computer() ? (f) => sendFiles(computer()!.host, f) : undefined}
          onSend={send}
          commands={[
            btwCommand(() => `main:${chatKey(state.space, props.project)}`),
            ...feedbackCommands(),
            ...everyCommands(props.onPermission).filter((c) => c.name !== "pet"),
            { name: "pet", desc: t("펫 만들기 · 뒤에 캐릭터 이름 (픽셀도 돼요)"), icon: "pet", run: (a: string) => send(`/skill:pet-maker ${a.trim() || petWords()}`) },
            ...skillCommands(() => ({ space: state.space, project: p()?.id }), computer() ? { host: computer()!.host, project: splitProjectId(p()?.id)?.id, space: computer()!.space } : undefined).map((c) => ({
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
            <PermissionPicker value={permission()} onChange={props.onPermission} />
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
  const computer = () => (!project() || project()!.host ? chosenComputer() : undefined);
  const answering = () => asks().find((d) => d.taskId === `main:${key()}` && !d.ui && !d.form?.length);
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
  const retry = async (m: CaptainMessage) => {
    if (m.error && (await retryMain(m.id))) return;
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
  const [notesAt] = createResource(
    () => (project() ? [project()!.id, notesVersion()] as const : undefined),
    async ([id]) => {
      const host = hostOfProject(id);
      if (host) return askApp<string>(host, "notes", [id]).catch(() => "");
      return (await readNotes(id)) ? notesPath(id) : "";
    },
  );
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
      files={() => (computer() ? listFiles(computer()!.host, project()?.folder || spaceById(state.space).folder || "~").catch(() => []) : fsFiles(expand(spaceById(state.space).folder || "~")))}
      upload={computer() ? (f) => sendFiles(computer()!.host, f) : undefined}
      commands={[
        btwCommand(() => `main:${key()}`),
        ...feedbackCommands(),
        ...everyCommands((p) => setChatPermission(state.space, project()?.id, p)),
        { name: "clear", desc: t("이 대화 비우기 · 작업과 결과는 그대로"), icon: "refresh", run: () => void resetMain(state.space, project()?.id).then(() => toast(t("대화를 비웠어요"))) },
        ...(computer()
          ?
            skillCommands(() => ({ space: state.space }), { host: computer()!.host, project: splitProjectId(project()?.id)?.id, space: computer()!.space }).map((c) => ({ ...c, run: (a: string) => sendMain(`/${c.name} ${a}`.trim()) }))
          : skillCommands(() => ({ space: state.space, project: project()?.id }))),
      ]}
      placeholder={answering() ? t("다른 답 입력") : t("메시지 보내기|input")}
      onSend={sendMain}
      onTyping={() => void warmMain(state.space, project()?.id)}
      top={<BtwCard scope={`main:${key()}`} />}
      status={computer() ? <HostStatus place={computer()!} agent={`captain:${toThere(computer()!.host, state.space)}${project() ? `~${toThere(computer()!.host, project()!.id)}` : ""}`} /> : <StatusLine accountId={account()} space={state.space} agent={`captain:${key()}`} />}
      plus={plusFor({ main: true })}
      running={msgs().some((m) => m.pending)}
      onStop={() => void stopMain(key())}
      stopKind="stop"
      left={<PermissionPicker value={chatPermission(state.space, project()?.id)} onChange={(p) => setChatPermission(state.space, project()?.id, p)} />}
      right={<Show when={computer()} fallback={<AccountModel accountId={account()} up={!big} rest="low" />}>{(c) => <HostModel place={c()} up={!big} rest="low" />}</Show>}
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
            <Show when={paneCount() > 1}><header class="head draft-head" data-tauri-drag-region>
              <SidebarToggle />
              <h1 class="head-title">{t("새 대화")}</h1>
              <span class="spacer" data-tauri-drag-region />
              <Show when={!(paneState(pid)?.fresh && paneCount() > 1)}>
                <button class="icon-btn" title={`${t("닫기")} esc`} aria-label={t("닫기")} onClick={() => closeNewTask(pid)}>
                  <Icon name="x" size={16} />
                </button>
              </Show>
              <PaneControls />
            </header></Show>
            <NewTask pane={pid} project={d().project} pinned={d().pinned} onProject={(id) => setDrafting({ ...drafting()!, project: id })} permission={d().permission} onPermission={(p) => setDrafting({ ...drafting()!, permission: p })} />
          </>
        )}
      </Show>
      <Show when={!drafting()}>
      <HostCtx.Provider value={() => computer()?.host}>
      <PageBar place="main-view">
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
        <span class="spacer" data-tauri-drag-region />
        <Show when={project() && notesAt()}>
          <button class="icon-btn" title={t("프로젝트 노트")} onClick={() => previewFile(notesAt()!)}>
            <Icon name="file" size={16} />
          </button>
        </Show>
        <ShareSpace />
        <PanelButton />
        <PaneControls />
      </PageBar>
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
  const setOpen = (v: boolean) => (v || setSpread(undefined), setBoardOpen(v));
  const [spread, setSpread] = createSignal<string>();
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
    const n = (sts: ReqState[]) => listed().filter((t) => sts.includes(reqState(t))).length;
    const now = ([["waiting", n(["waiting", "failed", "inreview"]), tr("확인할 일")], ["running", n(["running"]), tr("진행 중")], ["paused", n(["paused"]), tr(REQ_WORD.paused)]] as [ReqState, number, string][]).filter((x) => x[1]);
    return now.length ? now : of(["queued", "done", "merged", "discarded"]);
  };
  const rowState = (r: Req): ReqState => {
    if (r.state === "done") {
      const kept = r.tasks.filter((t) => !discarded(t));
      return !kept.length ? "discarded" : kept.every((t) => reqState(t) === "merged") ? "merged" : "done";
    }
    const live = ORDER.filter((st) => st !== "done" && st !== "merged" && st !== "discarded");
    return live.find((st) => r.tasks.some((t) => reqState(t) === st)) ?? (r.state === "review" ? "inreview" : "running");
  };
  const resultOf = (r: Req) => [...props.msgs].reverse().find((m) => m.after && shows(m) && r.tasks.some((t) => t.id === m.after))?.id;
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
                <li classList={{ "req-paused": rowState(r) === "paused", more: r.tasks.length > 1, open: spread() === r.id }}>
                  <button
                    class="req-row"
                    aria-expanded={r.tasks.length > 1 ? spread() === r.id : undefined}
                    onClick={() => (r.tasks.length > 1 ? setSpread(spread() === r.id ? undefined : r.id) : r.state === "done" ? props.onJump(resultOf(r) ?? r.id) : openTask(focus(r).id))}
                    onContextMenu={taskContextMenu(focus(r).id)}
                    title={r.text}
                  >
                    <span class="req-text">{r.text}</span>
                    <span class={`req-state ${rowState(r)}`}>{tr(REQ_WORD[rowState(r)])}</span>
                    <span class="req-turn"><Show when={r.tasks.length > 1}><Icon name="chevron" size={12} /></Show></span>
                  </button>
                  <Show when={rowState(r) === "paused"}>
                    <button class="req-end" onClick={() => r.tasks.filter((x) => x.status === "paused").forEach((x) => finishTask(x.id))}>
                      {tr("끝내기")}
                    </button>
                  </Show>
                  <Show when={r.tasks.length > 1}>
                    <Fold open={spread() === r.id}>
                      <For each={r.tasks}>
                        {(x) => (
                          <button class="req-job" onClick={() => openTask(x.id)} title={x.title}>
                            <span class="req-job-title">{x.title}</span>
                            <span class={`req-job-time ${reqState(x)}`}>{when(x)}</span>
                          </button>
                        )}
                      </For>
                    </Fold>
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

function keepNote(text: string) {
  const host = hostOfSpace(state.space);
  if (!host) return void addMemory(text, "space", { space: state.space });
  void onHost(host, "addMemory", text, "space", { space: state.space }).then(() => toast(t("그 기기의 메모리에 저장 · {text}", { text: text.trim().slice(0, 200) })), () => {});
}
const noted = (id: string) => {
  const host = hostOfSpace(state.space);
  if (!host) return state.memory.find((x) => x.id === id)?.text ?? "";
  openShelves(host, "memory");
  return (shelf(host, "memory")?.[id] as { text?: string } | undefined)?.text ?? "";
};

function petCommand(arg: string) {
  const words = arg.trim() || petWords();
  const far = splitSpaceId(state.space);
  const skill = skillCommands(() => ({ space: state.space }), far ? { host: far.host, space: far.id } : undefined).find((c) => c.name === "skill:pet-maker");
  if (skill) skill.run(words);
  else toast(t("펫 만들기 스킬을 찾지 못했어요"));
}

function everyCommands(pick: (p: Permission) => void): Command[] {
  return [
    { name: "side", desc: t("사이드 채팅 열기"), keys: shortcutHint("side"), icon: "message", run: (a) => (openPanel("side"), a.trim() && void sendSide(sideHere(), a)) },
    { name: "flow", desc: t("작업 흐름 열기"), keys: shortcutHint("flow"), icon: "branch", run: () => openPanel("flow") },
    { name: "ask", desc: t("권한: {name}", { name: t("매번 묻기") }), icon: "lock", run: () => pick("ask") },
    { name: "auto", desc: t("권한: {name}", { name: t("자동 판단") }), icon: "bolt", run: () => pick("auto") },
    { name: "full", desc: t("권한: {name}", { name: t("전체 권한") }), icon: "shield", run: () => pick("full") },
    { name: "pet", desc: t("펫 만들기 · 뒤에 캐릭터 이름 (픽셀도 돼요)"), icon: "pet", run: (a) => petCommand(a) },
    { name: "remember", desc: t("메모리에 저장"), icon: "memory", run: (a) => a.trim() && keepNote(a) },
    { name: "memory", desc: t("메모리 열기"), icon: "memory", run: () => setView({ name: "memory" }) },
    { name: "settings", desc: t("설정 열기"), keys: shortcutHint("settings"), icon: "gear", run: () => setView({ name: "settings" }) },
  ];
}
