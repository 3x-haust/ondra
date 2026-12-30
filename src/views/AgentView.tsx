import { farRoutines, hasApp } from "../state/shelf";
import { createMemo, createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { createStore } from "solid-js/store";
import { AGENT_CHAT, chatKey, isAgentChat, retryMain, stopMain, throwThought } from "../engine/captain";
import { appNote } from "../engine/agentVoice";
import { knownHub } from "../engine/agentHub";
import { decide } from "../engine/tasks";
import { onAgentStatus, onDiscordStatus, type AgentStatus } from "../engine/discord";
import { callMemory, forgetNote, memoryLines, rememberCalls } from "../engine/agentMemory";
import { readWays } from "../engine/agentWays";
import { agentDecisions, spaceById, state, tasksShown } from "../state/store";
import { agentName } from "../state/agentName";
import { hostSpaceId, linkWord, mirror, splitSpaceId } from "../state/mirror";
import { messagesIn } from "../state/shared";
import { farForgetNote, hostName } from "../engine/hosts";
import { HostCtx, listFiles, sendFiles } from "../engine/far";
import { rememberPickedFiles } from "../engine/pickedFiles";
import { expand } from "../engine/rpc";
import { fsFiles } from "../lib/native";
import { slideIn, slideOut } from "../ui/glide";
import { AgentFace } from "../ui/AgentFace";
import { Composer, fillDraft } from "../ui/Composer";
import { Logo } from "../ui/Logos";
import type { Act } from "../pet/brain";
import { dayTime, describeWhen } from "../engine/routineTime";
import { setView } from "../state/ui";
import { setSettingsOf } from "./Settings";
import type { AgentNote, CaptainMessage, Messenger, Routine } from "../state/types";
import { UserMsg } from "../ui/MsgActions";
import { Icon } from "../ui/Icon";
import { keepBottom } from "../ui/stick";
import { inSpace, kept, scrollKept } from "../state/viewState";
import { AskDock, handed, onItsOwn, Reply, shows } from "./MainView";
import { PaneControls } from "./PaneControls";
import { PageBar } from "./PageBar";
import { RoutineRow } from "./Routines";
import { agentPart, setAgentPart, type AgentPart } from "./agentPart";
import { AgentJob, AgentJobs } from "./Sidebar";
import { t } from "../i18n";
import { APP, onMessengerStatus, viaOf } from "../engine/messengers";

type Part = AgentPart;
const PARTS = { work: "한 일", routines: "루틴", memory: "기억" } as const;
const TRIES = ["매일 아침 9시에 열린 PR 정리해 줘", "이번 주에 끝난 일 요약해 줘", "금요일 6시에 퇴근하라고 알려 줘"];
const SIDE_FITS = 860;
const [part, setPart] = [agentPart, setAgentPart];

export const agentKey = (space = state.space) => chatKey(space, AGENT_CHAT);
export const agentJobs = (space = state.space) => tasksShown(space).filter((x) => x.agent && !x.parentId && !x.answer).sort((a, b) => (b.startedAt ?? b.createdAt) - (a.startedAt ?? a.createdAt));

export function AgentView() {
  const host = () => splitSpaceId(state.space)?.host;
  const far = () => (host() ? mirror.hosts[host()!]?.agent : undefined);
  const away = () => (host() ? undefined : knownHub());
  const [own, setOwn] = createSignal<AgentStatus>({ state: "off" });
  onCleanup(onAgentStatus(setOwn));
  const status = (): AgentStatus => (host() ? (far()?.status ?? { state: "off" }) : own());
  const key = () => agentKey();
  const msgs = () => messagesIn(state.space).filter((m) => isAgentChat(chatKey(m.space, m.project)));
  const jobs = createMemo(() => agentJobs());
  const asks = () => agentDecisions(state.space);
  const lastRow = createMemo(() => {
    const at = new Map<string, string>();
    for (const m of msgs()) for (const r of handed(m)) at.set(r.taskId, m.id);
    return at;
  });
  const notes = () => (host() ? far()?.notes : state.agentNotes?.filter((n) => n.topic !== "calls")) ?? [];
  const groups = () =>
    ([["person", "사람"], ["place", "채널"], ["lesson", "배운 것"]] as const)
      .map(([kind, label]) => ({ label, rows: notes().filter((n) => n.kind === kind).sort((x, y) => (y.updatedAt ?? y.at) - (x.updatedAt ?? x.at)) }))
      .filter((g) => g.rows.length);
  const noteName = (n: AgentNote) => {
    if (n.kind === "lesson") return "";
    if (n.kind === "place") return n.room ?? n.place ?? "";
    return [n.name ?? n.who, n.dm ? t("DM") : (n.room ?? "")].filter(Boolean).join(" · ");
  };
  const trouble = () => {
    if (host() && mirror.hosts[host()!]?.status !== "ok") return t(linkWord(mirror.hosts[host()!]));
    const s = status();
    if (s.state === "on") return "";
    if (s.state === "connecting") return t("연결하는 중");
    return s.state === "stopped" ? t("연결 끊김") : t("메신저 연결");
  };
  const openSettings = () => (setSettingsOf(host()), setView({ name: "settings", tab: "agent" }));
  const settable = () => !host() || !!far()?.settings;
  const routines = (): Routine[] =>
    host() ? (hasApp(host()!) ? farRoutines().filter((r) => r.agent && !r.draft && r.space === state.space) : ((far()?.routines ?? []) as Routine[]).filter((r) => hostSpaceId(host()!, r.space) === state.space)) : (state.routines ?? []).filter((r) => r.agent && r.space === state.space && !r.draft);
  const working = () => jobs().filter((x) => x.status === "running" || x.status === "waiting").length;
  const live = () => jobs().filter((x) => x.status === "running" || x.status === "waiting");
  const said = () => msgs().some((m) => m.pending);
  const act = (): Act => (asks().length ? "alert" : working() || said() ? "work" : status().state === "stopped" ? "sad" : "idle");
  const doing = () => {
    if (asks().length) return t("대답을 기다리고 있어요");
    const j = live().find((x) => x.status === "running");
    if (j) return j.title;
    return said() ? t("생각하는 중") : t("쉬고 있어요");
  };
  const next = () => routines().filter((r) => r.enabled).sort((a, b) => (a.nextAt ?? Infinity) - (b.nextAt ?? Infinity));
  const [wide, setWide] = createSignal(true);
  const [shown, setShown] = kept("agent/side", true);
  const [peek, setPeek] = createSignal(false);
  const sideOn = () => (wide() ? shown() || part() !== "talk" : peek() || part() !== "talk");
  let side: HTMLElement | undefined;
  let going = false;
  const toggle = async () => {
    if (going) return;
    const on = sideOn();
    if (on && side) {
      going = true;
      await slideOut(side, !wide());
      going = false;
    }
    if (on) setPart("talk");
    wide() ? setShown(!on) : setPeek(!on);
    if (!on) queueMicrotask(() => side && void slideIn(side, !wide()));
  };
  const watch = (el: HTMLElement) => {
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= SIDE_FITS));
    ro.observe(el);
    onCleanup(() => ro.disconnect());
  };
  const [apps, setApps] = createStore<Partial<Record<Messenger, AgentStatus>>>({});
  onCleanup(onDiscordStatus((s) => setApps("discord", { ...s })));
  onCleanup(onMessengerStatus((via, s) => setApps(via, { ...s })));
  const heard = () => (Object.entries(host() ? (far()?.messengers ?? {}) : apps) as [Messenger, AgentStatus][]).filter(([, s]) => s && s.state !== "off");
  const note = async () => {
    if (host()) return appNote(agentName());
    const a = state.settings.agent;
    return appNote(agentName(), { voice: a?.voice ?? "", ways: await readWays().catch(() => ""), known: memoryLines({ dm: true, speaker: a?.ownerId }) });
  };
  const answering = () => asks().find((d) => d.taskId === `main:${key()}` && !d.ui && !d.form?.length);
  const send = async (text: string, picked?: string[]) => {
    const d = answering();
    if (d) {
      void rememberPickedFiles("task", d.taskId, picked);
      return void decide(d.id, text.trim());
    }
    const space = state.space;
    const reply = throwThought(text, space, { project: AGENT_CHAT, note: await note() });
    void rememberPickedFiles("main", reply, picked);
  };
  const askOf = (m: CaptainMessage) => {
    const list = msgs();
    return list.slice(0, list.indexOf(m)).reverse().find((x) => x.from === "me");
  };
  const retry = (m: CaptainMessage) => (m.error && !m.after && !askOf(m)?.discord ? () => void note().then((n) => retryMain(m.id, n)) : undefined);

  const Talk = () => (
    <>
      <Show when={msgs().length} fallback={
        <div class="agent-hello">
          <Show when={!sideOn()}><AgentFace size={84} act={act()} /></Show>
          <b>{t("무엇을 맡길까요?")}</b>
          <div class="agent-tries">
            <For each={TRIES}>{(x) => <button onClick={() => (fillDraft(`main:${key()}`, t(x)), document.getElementById("agent-input")?.focus())}>{t(x)}</button>}</For>
          </div>
        </div>
      }>
        <div class="thread" ref={(el) => onCleanup(keepBottom(el, undefined, { key: () => inSpace(state.space, "agent/talk") }))}>
          <div class="thread-inner convo">
            <For each={msgs()}>
              {(m) => (
                <Show
                  when={m.from === "me"}
                  fallback={
                    <Show when={!onItsOwn(m) || (!m.pending && shows(m))}>
                      <Reply m={m} retry={retry(m)} lastRow={(id) => lastRow().get(id)} />
                    </Show>
                  }
                >
                  <UserMsg id={m.id} text={m.text ?? ""} at={m.at} from={m.discord ? t(APP[viaOf(m.discord.channel)].ko) : undefined} />
                </Show>
              )}
            </For>
          </div>
        </div>
      </Show>
      <div class="dock">
        <div class="dock-inner">
          <AskDock list={asks()} />
          <Show when={!away()} fallback={<p class="agent-away">{t("지금은 {name}에서 맡고 있어요", { name: hostName(away()!) })}</p>}>
            <Composer
              id="agent-input"
              draftKey={`main:${key()}`}
              files={() => (host() ? listFiles(host()!, spaceById(state.space).folder || "~").catch(() => []) : fsFiles(expand(spaceById(state.space).folder || "~")))}
              upload={host() ? (f) => sendFiles(host()!, f) : undefined}
              placeholder={answering() ? t("다른 답 입력") : t("{name}에게 말하기", { name: agentName() })}
              onSend={(text, picked) => void send(text, picked)}
              running={msgs().some((m) => m.pending)}
              onStop={() => void stopMain(key())}
              stopKind="stop"
            />
          </Show>
        </div>
      </div>
    </>
  );

  const Part = (p: { title: string; to?: Part; children: JSX.Element }) => (
    <section class="ag-group">
      <h2>
        <span>{p.title}</span>
        <Show when={p.to}>{(to) => <button class="ag-all" onClick={() => setPart(to())}>{t("모두 보기")}</button>}</Show>
      </h2>
      {p.children}
    </section>
  );
  const Now = () => (
    <>
      <div class="agent-who">
        <AgentFace size={84} act={act()} />
        <b>{agentName()}</b>
        <span>{doing()}</span>
      </div>
      <Show when={jobs().length}>
        <Part title={live().length ? t("하는 중") : t("최근에 한 일")} to="work">
          <For each={(live().length ? live() : jobs()).slice(0, 3)}>{(x) => <AgentJob t={x} />}</For>
        </Part>
      </Show>
      <Show when={next().length}>
        <Part title={t("예정")} to="routines">
          <For each={next().slice(0, 3)}>
            {(r) => (
              <button class="ag-row" onClick={() => setPart("routines")}>
                <span class="ag-text"><b>{r.title}</b><span>{r.nextAt ? dayTime(r.nextAt) : describeWhen(r.when)}</span></span>
              </button>
            )}
          </For>
        </Part>
      </Show>
      <Part title={t("듣는 곳")}>
        <For each={heard()} fallback={<button class="ag-row" disabled={!settable()} onClick={openSettings}><span class="ag-text"><b>{t("메신저 연결하기")}</b></span></button>}>
          {([via, s]) => (
            <button class="ag-row" disabled={!settable()} title={s.why} onClick={openSettings}>
              <Logo name={via} size={18} />
              <span class="ag-text"><b>{t(APP[via].ko)}</b></span>
              <span class="ag-state" classList={{ bad: s.state === "stopped" }}>{s.state === "on" ? t("듣는 중") : s.state === "connecting" ? t("연결하는 중") : t("연결 끊김")}</span>
            </button>
          )}
        </For>
      </Part>
      <Show when={notes().length}>
        <Part title={t("기억")} to="memory">
          <For each={[...notes()].sort((x, y) => (y.updatedAt ?? y.at) - (x.updatedAt ?? x.at)).slice(0, 2)}>{(n) => <button class="ag-row" onClick={() => setPart("memory")}><span class="ag-text"><span>{n.text}</span></span></button>}</For>
        </Part>
      </Show>
    </>
  );

  return (
    <div class="view agent-view" ref={watch} classList={{ sided: sideOn(), narrow: !wide() }}>
      <PageBar place="agent-view">
        <Show when={!sideOn()}><span class="agent-now">{doing()}</span></Show>
        <span class="spacer" data-tauri-drag-region />
        <Show when={trouble() && heard().length}>
          <button class="agent-link" classList={{ bad: status().state === "stopped" }} disabled={!settable()} title={status().why} onClick={openSettings}>{trouble()}</button>
        </Show>
        <Show when={settable()}>
          <button class="icon-btn" title={t("설정")} aria-label={t("{name} 설정", { name: agentName() })} onClick={openSettings}><Icon name="gear" size={16} /></button>
        </Show>
        <button class="icon-btn panel-btn" aria-pressed={sideOn()} title={t("상태")} aria-label={t("상태")} onClick={toggle}><Icon name="panel" size={16} /></button>
        <PaneControls />
      </PageBar>
      <div class="agent-stage">
        <div class="agent-talk"><HostCtx.Provider value={host}><Talk /></HostCtx.Provider></div>
        <Show when={sideOn()}>
          <aside class="agent-side" ref={(el) => {
              side = el;
              scrollKept(() => inSpace(state.space, `agent/${part()}`))(el);
              onCleanup(() => (side = undefined));
            }}>
            <Show when={part() !== "talk"} fallback={<Now />}>
              <button class="iss-back agent-back" onClick={() => setPart("talk")}><Icon name="back" size={14} />{t(PARTS[part() as keyof typeof PARTS])}</button>
            </Show>
            <Show when={part() === "work"}>
              <AgentJobs space={state.space} empty={<p class="agent-blank"><b>{t("아직 맡은 일이 없어요")}</b></p>} />
            </Show>
            <Show when={part() === "routines"}>
              <Show when={routines().length} fallback={<p class="agent-blank"><b>{t("아직 루틴이 없어요")}</b></p>}>
                <div class="set-group agent-routines">
                  <For each={routines()}>
                    {(r) => (
                      <Show when={host() && !hasApp(host()!)} fallback={<RoutineRow r={r} />}>
                        <div class="rt-row" classList={{ off: !r.enabled }}>
                          <span class="rt-main">
                            <b>{r.title}</b>
                            <span class="rt-sub">{[describeWhen(r.when), r.enabled ? "" : t("꺼짐")].filter(Boolean).join(" · ")}</span>
                          </span>
                        </div>
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
            </Show>
            <Show when={part() === "memory"}>
              <WaysCard far={host() ? (far()?.ways ?? "") : undefined} />
              <Show when={!host() && (state.settings.voiceLab || state.settings.phoneCalls || callMemory())}>
                <CallMemoryCard />
              </Show>
              <For each={groups()}>
                {(g) => (
                  <section class="ag-group">
                    <h2><span>{t(g.label)}</span></h2>
                    <For each={g.rows}>
                      {(n) => (
                        <div class="ag-row ag-note">
                          <span class="ag-text">
                            <Show when={noteName(n)}>{(name) => <b>{name()}</b>}</Show>
                            <span class="selectable">{n.text}</span>
                          </span>
                          <button class="icon-btn xs" title={t("지우기")} aria-label={t("지우기")} onClick={() => (host() ? void farForgetNote(host()!, n.id) : forgetNote(n.id))}>
                            <Icon name="x" size={14} />
                          </button>
                        </div>
                      )}
                    </For>
                  </section>
                )}
              </For>
            </Show>
          </aside>
        </Show>
      </div>
    </div>
  );
}

export function CallMemoryCard() {
  const [draft, edit] = createSignal<string>();
  return (
    <section class="ag-group agent-call-memory">
      <h2>
        <span>{t("음성·영상 통화")}</span>
        <Show when={draft() === undefined} fallback={
          <>
            <button class="btn sm ghost" onClick={() => edit(undefined)}>{t("취소")}</button>
            <button class="btn sm" onClick={() => { rememberCalls(draft() ?? ""); edit(undefined); }}>{t("저장")}</button>
          </>
        }>
          <button class="icon-btn xs" title={t("수정")} aria-label={t("수정")} onClick={() => edit(callMemory())}><Icon name="pencil" size={14} /></button>
          <Show when={callMemory()}>
            <button class="icon-btn xs" title={t("지우기")} aria-label={t("지우기")} onClick={() => rememberCalls("")}><Icon name="x" size={14} /></button>
          </Show>
        </Show>
      </h2>
      <Show when={draft() !== undefined} fallback={
        <Show when={callMemory()} fallback={<p class="ag-ways none">{t("없음")}</p>}>
          <p class="ag-ways selectable">{callMemory()}</p>
        </Show>
      }>
        <textarea class="input selectable" aria-label={t("음성·영상 통화")} rows={5} maxLength={1600} value={draft() ?? ""} onInput={(e) => edit(e.currentTarget.value)} />
      </Show>
    </section>
  );
}

function WaysCard(props: { far?: string }) {
  const [own, { refetch }] = createResource(readWays);
  const tick = setInterval(() => void refetch(), 10_000);
  onCleanup(() => clearInterval(tick));
  const ways = () => (props.far !== undefined ? props.far : own.latest);
  return (
    <section class="ag-group">
      <h2><span>{t("일하는 방식")}</span></h2>
      <Show when={ways()} fallback={<p class="ag-ways none">{t("없음")}</p>}>
        <p class="ag-ways selectable">{ways()}</p>
      </Show>
    </section>
  );
}
