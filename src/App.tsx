import { FolderWalk } from "./ui/FolderWalk";
import { setTheme } from "./lib/theme";
import { freshAgent } from "./lib/freshAgent";
import { splitMode } from "../extensions/lib/modes";
import { PairAskDialog } from "./views/RemoteSettings";
import { ring, soundFor } from "./engine/sound";
import { quietRun, startRoutines } from "./engine/routines";
import { startPet, tellPet } from "./engine/pet";
import { createMemo, createRoot, createSignal, createEffect, For, on, onCleanup, onMount, Show } from "solid-js";
import { keepSpaces, switchSpace } from "./state/workspace";
import { costShort, jobCost } from "./ui/cost";
import { labBuild, VoiceReview } from "./ui/AgentCalls";
import { setState, agentWork, selfWork, loaded, loadState, seedProjects, state } from "./state/store";
import type { SpaceId, Task } from "./state/types";
import type { View } from "./state/ui";
import { TopRow } from "./views/WorkTabs";
import { shellMotion } from "./ui/shellMotion";
import { setDive, panelLeaving, closePanel, openPanel, panelTab, panelWide, setPanelWide, layout, paletteOpen, paneCount, paneEl, panelShown, setJumpMsg, setView, sidebarAway, toast, toasts, dropToast, holdToast, releaseToast, view } from "./state/ui";
import { keepPanes } from "./state/panes";
import { setLive } from "./state/viewState";
import { Panes } from "./views/Panes";
import { menuClose } from "./views/PaneControls";
import { appCommands } from "./state/commands";
import { applyZoom, zoom } from "./state/zoom";
import { keyText, ShortcutSheet, sheetOpen } from "./views/ShortcutSheet";
import { binding, chordText, dispatchShortcut, NATIVE, noModifiers, shortcutContext, shortcutLabel, shortcutOverlay, viewKey } from "./lib/shortcuts";
import { anyPop } from "./ui/ModelPicker";
import { allDecisions, allTasks, groupGoing, groupOf, groupRoot, spaceById, taskById } from "./state/store";
import { throwThought } from "./engine/captain";
import { scan } from "./engine/importer";
import { engine, refreshEngine, startRpc } from "./engine/rpc";
import { startComponents } from "./engine/components";
import { startScheduler } from "./engine/tasks";
import { applyKeys, notify, onEvent, osVersion, setFocusGuard, setTrayCount } from "./lib/native";
import { watchDevices } from "./state/devices";
import { Onboarding } from "./views/Onboarding";
import { Palette } from "./views/Palette";
import { Lightbox } from "./ui/Lightbox";
import { recordingKeys, SettingsNav, SettingsPage } from "./views/Settings";
import { Sidebar } from "./views/Sidebar";
import { Panel } from "./views/Panel";
import { migrateMemory } from "./engine/memory";
import { startTidy } from "./engine/tidy";
import { startSkillReflect } from "./engine/skillReflect";
import { Icon } from "./ui/Icon";
import { ShortcutHints } from "./ui/ShortcutHints";
import { QuoteBar } from "./ui/QuoteBar";
import { startUpdates } from "./engine/update";
import { afterLaunch, notesFor } from "./engine/releaseNotes";
import { ReleaseNotes } from "./ui/ReleaseNotes";
import { cardsOf, NEWS, newsOpen, setNewsOpen } from "./engine/news";
import { WhatsNew } from "./ui/WhatsNew";
import { ConfirmHost, ContextMenuHost } from "./ui/taskMenu";
import { installAppMenu } from "./ui/appMenu";
import { getVersion } from "@tauri-apps/api/app";
import { installLog, logInfo, logWarn } from "./lib/log";
import { EFFORTS, faultOf, jobFailed, modelOf, PANEL_TABS, PERMISSIONS, pick, startTelemetry, THEMES, track, VIEWS, WEIGHTS } from "./lib/telemetry";
import { FeedbackHost, setFeedbackVersion } from "./ui/Feedback";
import { VisualViewer } from "./ui/exportVisual";
import { BrowserPip } from "./ui/BrowserPip";
import { warmModels } from "./engine/modelList";
import { soonIndex } from "./engine/vectors";
import { startBridge } from "./engine/bridge";
import "./engine/journal";
import "./engine/memgit";
import { lang, t as tr } from "./i18n";

const groupEnd = (t: Task, tone: "done" | "waiting" | "failed") => (tone === "done" && groupOf(t).some((x) => x.status === "failed") ? "failed" : tone);

export default function App() {
  const [appVersion, setAppVersion] = createSignal("");
  const [quitHint, setQuitHint] = createSignal(false);
  keepSpaces();
  shellMotion();
  let lastView: View = { name: "main" };
  createEffect(() => applyZoom(zoom()));
  createEffect(() => {
    const v = view();
    if (v.name !== "settings") lastView = v;
  });
  const back = () => setView(lastView);
  onMount(() => {
    const dive = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Enter") return setDive(false);
      const el = e.target instanceof Element ? e.target : null;
      setDive(!!el?.closest(".main, .panel") && !el.closest(".wtabs-up"));
    };
    for (const ev of ["click", "keydown"]) document.addEventListener(ev, dive, true);
    const byKeys = (e: Event) => {
      const root = document.documentElement;
      if (e.type === "pointerdown") delete root.dataset.keys;
      else if (/^(Tab|Arrow\w+|Home|End)$/.test((e as KeyboardEvent).key)) root.dataset.keys = "";
    };
    for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, byKeys, true);
    onCleanup(() => ["pointerdown", "keydown"].forEach((ev) => document.removeEventListener(ev, byKeys, true)));
    onCleanup(() => ["click", "keydown"].forEach((ev) => document.removeEventListener(ev, dive, true)));
  });
  onMount(() => onCleanup(installAppMenu()));
  onMount(() => watchDevices(() => Object.values(layout().panes).some((p) => p.view.name === "devices")));
  onMount(() => {
    let un: (() => void) | undefined;
    void onEvent("panel:close", () => !shortcutOverlay() && !anyPop() && !menuClose() && panelShown() && closePanel()).then((u) => (un = u));
    let unq: (() => void) | undefined;
    let unl: (() => void) | undefined;
    let away = 0;
    void onEvent("quit:hold", () => (clearTimeout(away), setQuitHint(true))).then((u) => (unq = u));
    void onEvent("quit:let-go", () => (clearTimeout(away), (away = window.setTimeout(() => setQuitHint(false), 1000)))).then((u) => (unl = u));
    onCleanup(() => (un?.(), unq?.(), unl?.(), clearTimeout(away)));
  });
  if (import.meta.env.DEV || import.meta.env.VITE_TEST_HOOKS === "1")
    void Promise.all([import("./state/store"), import("./engine/tasks"), import("./engine/captain"), import("./state/ui"), import("./lib/native"), import("./engine/memory"), import("./engine/absorb"), import("./engine/tidy"), import("./engine/remote"), import("./engine/hosts"), import("./state/mirror"), import("./engine/drawings")]).then(
      ([store, tasks, captain, ui, native, memory, absorb, tidy, remote, hosts, mirror, drawings]) => ((window as any).__ui = { setView, store, tasks, captain, ui, native, memory, absorb, tidy, remote, hosts, mirror, drawings }),
    );
  let unCapture: (() => void) | undefined;
  let unClick: (() => void) | undefined;
  onCleanup(() => (unCapture?.(), unClick?.()));
  onMount(async () => {
    await loadState();
    if (labBuild && !state.onboarded) {
      setState("settings", { voiceLab: true, telemetry: false, agent: { ...freshAgent(), v: 2 } });
      setState("onboarded", true);
    }
    createRoot(() => keepPanes(() => state.space, (v) => (v.name !== "task" && v.name !== "changes") || !!taskById(v.id)));
    if (labBuild) setView({ name: "settings", tab: "agent" });
    if (import.meta.env.DEV && location.search.includes("fixture=lab")) setView({ name: "settings", tab: "lab" });
    if (import.meta.env.DEV && location.search.includes("fixture=phone")) (setView({ name: "task", id: "t1" }), openPanel("device"));
    if (import.meta.env.DEV && location.search.includes("fixture")) void import("./state/fixtureTalk").then((m) => createRoot(() => m.fixtureTalk()));
    if (import.meta.env.DEV && new URLSearchParams(location.search).has("news")) setNewsOpen(cardsOf(NEWS));
    setLive({ space: (id) => state.spaces.some((s) => s.id === id), job: (id) => !!taskById(id) });
    if (!labBuild && !location.search.includes("fixture")) seedProjects();
    migrateMemory();
    await startRpc();
    void startComponents((name) => name === "engine" && void refreshEngine());
    if (!location.search.includes("fixture")) await import("./engine/tasks").then((m) => m.reattachJobs().then(() => m.sweepWorktrees(true))).catch(() => {});
    startScheduler();
    startRoutines();
    if (!labBuild && !location.search.includes("fixture")) void import("./engine/spaceCli").then((m) => m.ensureCommands());
    if (!location.search.includes("fixture")) void import("./engine/discord").then((m) => m.startAgent());
    if (!location.search.includes("fixture")) void import("./engine/remote").then((m) => m.initRemote());
    void import("./state/limits").then((m) => m.watchLimits(() => state.accounts.map((a) => a.id)));
    void import("./state/usageTrail").then((m) => m.tidyTrails(state.accounts, state.tasks));
    if (!location.search.includes("fixture")) void import("./engine/captain").then((m) => m.startRelaySweep());
    void import("./engine/results").then((m) => m.backfillResults());
    warmModels();
    startBridge();
    createRoot(() => startPet((t) => switchSpace(t.space, { name: "task", id: t.id }), () => setView({ name: "settings", tab: "agent" })));
    createEffect(() => {
      for (const m of state.memory) void (m.text, m.invalidAt, m.keys, m.about);
      soonIndex();
    });
    if (!location.search.includes("fixture")) (startTidy(), startSkillReflect());
    if (!location.search.includes("fixture")) {
      if (!labBuild) startUpdates();
      void getVersion().then((v) => { setAppVersion(v); installLog(v); setFeedbackVersion(v); void afterLaunch(v); void countLaunch(v); }).catch(() => {});
    }
    void scan();
    unClick = await onEvent<string>("notify:click", (id) => {
      const m = state.captain.find((x) => x.id === id);
      if (!m) return;
      setJumpMsg(m.id);
      switchSpace(m.space, { name: "main", project: m.project });
    });
    unCapture = await onEvent<{ text: string; space: SpaceId | "" }>("capture:submitted", ({ text, space }) => {
      const target = state.spaces.some((s) => s.id === space) ? space : state.space;
      switchSpace(target, { name: "main" });
      throwThought(text, target);
      toast(tr("메인에 보냈어요"));
    });
  });

  const onKey = (e: KeyboardEvent) => {
    if (!loaded() || !state.onboarded || anyPop()) return;
    const ctx = shortcutContext(e);
    if (dispatchShortcut(e, appCommands(), ctx)) return;
    if (e.key === "Escape" && noModifiers(e) && viewKey(e) && panelShown()) {
      e.preventDefault();
      void closePanel();
    }
  };
  window.addEventListener("keydown", onKey);
  onCleanup(() => window.removeEventListener("keydown", onKey));

  const [toastAt, setToastAt] = createSignal<{ left: number; bottom: number }>();
  const placeToast = () => {
    const main = paneEl() ?? document.querySelector<HTMLElement>("main.main");
    if (!main) return;
    const r = main.getBoundingClientRect();
    const box = [...main.querySelectorAll<HTMLElement>(".composer-wrap")].map((c) => c.getBoundingClientRect()).filter((c) => c.height && c.top > r.top + r.height / 2).pop();
    setToastAt({ left: r.left + r.width / 2, bottom: innerHeight - (box ? box.top - 12 : r.bottom - 16) });
  };
  createEffect(on(toasts, (l) => l.length && placeToast()));
  window.addEventListener("resize", placeToast);
  onCleanup(() => window.removeEventListener("resize", placeToast));

  const countLaunch = async (version: string) => {
    const { first } = startTelemetry({ version, os: await osVersion().catch(() => "macOS"), lang: lang(), enabled: () => state.settings.telemetry !== false });
    const providers = [...new Set(state.accounts.flatMap((a) => a.providers))].sort();
    const has = (re: RegExp) => providers.some((p) => re.test(p));
    logInfo("app", `${engine.info.engineVersion ? `engine ${engine.info.engineVersion}` : "engine missing"} · ${lang()} · ${state.settings.theme} · spaces ${state.spaces.length} · accounts ${state.accounts.length} (${providers.join(",") || "none"}) · tasks ${state.tasks.length} · memory ${state.memory.length} · permission ${state.settings.permission}`);
    track("app_launched", { first_launch: first, onboarded: state.onboarded });
    track("settings_snapshot", {
      spaces_n: state.spaces.length, accounts_n: state.accounts.length, tasks_n: state.tasks.length, memories_n: state.memory.length, skills_n: state.skills.length,
      anthropic_connected: has(/anthropic|claude/), openai_connected: has(/openai|codex/), google_connected: has(/google|gemini/), other_connected: providers.some((p) => !/anthropic|claude|openai|codex|google|gemini/.test(p)),
      isolate_on: state.settings.isolate, learn_on: state.settings.learn, watch_prs_on: !!state.settings.watchPullRequests, github_write_on: state.settings.githubWrite !== false, focus_guard_on: state.settings.focusGuard, links_inside: state.settings.links !== "outside",
      permission: pick(PERMISSIONS, state.settings.permission, "auto"), theme: pick(THEMES, state.settings.theme, "system"),
    });
  };
  const countJob = (t: Task, was: string | undefined) => {
    const kind = t.answer ? "answer" : t.review ? "review" : t.parentId ? "subagent" : "job";
    logInfo("task", `${t.id} ${was ? `${was} → ` : "new, "}${t.status} (${kind}${t.parentId ? ` of ${t.parentId}` : ""}, ${t.model || "account model"}${t.status === "done" && t.unverified?.length ? `, ${t.unverified.length} unverified` : ""})`);
    const about = { kind, ...modelOf(t.model || state.accounts.find((a) => a.id === t.accountId)?.model), effort: pick(EFFORTS, splitMode(t.thinking).effort, "auto"), permission: pick(PERMISSIONS, t.permission ?? state.settings.permission, "auto"), weight: pick(WEIGHTS, t.weight, "light") } as const;
    if (!was) return track("job_started", { ...about, isolated: !!t.worktree, from_issue: !!t.issue });
    if (t.status !== "done" && t.status !== "failed") return;
    const seconds = t.startedAt ? Math.max(0, Math.round(((t.finishedAt ?? Date.now()) - t.startedAt) / 1000)) : 0;
    if (t.status === "failed") jobFailed({ ...about, reason: faultOf(t.error), seconds }, t.error);
    const cost = jobCost(t);
    track("job_finished", { ...about, ok: t.status === "done", seconds, tokens: cost.total, subagents_n: cost.kids, unverified_n: t.unverified?.length ?? 0, ended_by_user: t.endedBy === "user" });
  };
  const landed = new Map<string, string>();
  const countLanded = (t: Task) => {
    const now = t.worktree?.state ?? "";
    const was = landed.get(t.id);
    landed.set(t.id, now);
    if (was === undefined || was === now || (now !== "merged" && now !== "discarded")) return;
    track(now === "merged" ? "job_merged" : "job_discarded", { hours_open: Math.round((Date.now() - t.createdAt) / 360_000) / 10 });
  };
  createEffect(on(() => view().name, (name) => track("view_opened", { view: pick(VIEWS, name, "main") }), { defer: true }));
  createEffect(on(() => panelShown() && panelTab(), (tab) => tab && track("panel_opened", { tab: pick(PANEL_TABS, tab, "new") }), { defer: true }));
  createEffect(on(view, (v) => logInfo("view", [v.name, "id" in v && v.id, "tab" in v && v.tab].filter(Boolean).join(" ")), { defer: true }));
  const net = () => (navigator.onLine ? logInfo("net", "online") : logWarn("net", "offline"));
  window.addEventListener("online", net);
  window.addEventListener("offline", net);
  onCleanup(() => (window.removeEventListener("online", net), window.removeEventListener("offline", net)));
  createEffect(on(() => state.onboarded, (done, was) => was === false && done && track("onboarding_finished", { signed_in: state.accounts.some((a) => a.providers.length > 0) }), { defer: true }));

  const seen = new Map<string, string>();
  createEffect(() => {
    for (const t of allTasks()) {
      const was = seen.get(t.id);
      seen.set(t.id, t.status);
      if (!t.host) {
        if (was ? was !== t.status : Date.now() - t.createdAt < 60_000) countJob(t, was);
        countLanded(t);
      }
      if (agentWork(t) || selfWork(t)) continue;
      const tone = soundFor(t, was);
      const part = tone !== undefined && tone !== "waiting" && groupGoing(t);
      if (tone && !part && !quietRun(t)) ring(groupEnd(t, tone));
      if (!t.host && !quietRun(t)) tellPet(t, was);
      if (!was || was === t.status || document.hasFocus()) continue;
      if (quietRun(t) || part) continue;
      const title = `${tr(spaceById(t.space)?.label ?? t.space)} · ${groupRoot(t).title}`;
      if (t.status === "waiting") void notify(title, tr("응답이 필요해요"));
      else if (t.status === "done" && !t.parentId) void notify(title, t.answer ? tr("답변했어요") : [tr("완료했어요"), costShort(jobCost(t))].filter(Boolean).join(" · "));
      else if (t.status === "failed") void notify(title, tr("실패했어요"));
    }
  });
  createEffect(() => {
    setTrayCount(allTasks().filter((t) => t.status === "running" && !t.parentId && !t.agent && !t.self).length, allDecisions().length);
  });
  createEffect(() => {
    void setFocusGuard(state.settings.focusGuard);
  });
  const nativeKeys = createMemo(() => {
    const text = (id: (typeof NATIVE)[number]) => { const b = !recordingKeys() && binding(id); return b ? chordText(b) : null; };
    return loaded() ? JSON.stringify({ capture: text("capture"), quit: text("quit"), closePane: text("closePane") }) : "";
  });
  createEffect(on(nativeKeys, (json, before) => {
    if (labBuild || !json) return;
    const keys = JSON.parse(json) as Parameters<typeof applyKeys>[0];
    void applyKeys(keys, !recordingKeys()).then((failed) => {
      if (before && keys.capture && failed.includes("capture")) toast(tr("{keys}는 다른 앱이 쓰고 있어요", { keys: shortcutLabel("capture") }), "bad");
    });
  }));
  createEffect(() => {
    document.documentElement.lang = lang();
    setTheme(state.settings.theme);
  });

  createEffect(on(view, () => setPanelWide(false), { defer: true }));

  return (
    <Show when={loaded()}>
      <div class="app" classList={{ "sb-hidden": sidebarAway(), "panel-wide": panelWide() && panelShown() && !panelLeaving() }} inert={!state.onboarded || undefined}>
        <div class="sb-wrap" inert={sidebarAway() || undefined}>
          <Show when={view().name === "settings"} fallback={<Sidebar />}><SettingsNav onBack={back} /></Show>
        </div>
        <main class="main" classList={{ split: paneCount() > 1 && view().name !== "settings" }} inert={(panelWide() && panelShown()) || undefined}>
          <Show when={view().name === "settings"}><SettingsPage onBack={back} /></Show>
          <Show when={view().name !== "settings"}><Show when={!(view().name === "prs" && paneCount() === 1 && !sidebarAway())}><TopRow /></Show><Panes /></Show>
        </main>
        <Show when={panelShown()}>
          <Panel t={view().name === "task" ? taskById((view() as { id: string }).id) : undefined} onClose={() => void closePanel()} />
        </Show>
      </div>
      <Show when={!state.onboarded}><Onboarding /></Show>
      <Show when={paletteOpen()}><Palette commands={appCommands()} /></Show>
      <Show when={sheetOpen()}><ShortcutSheet /></Show>
      <QuoteBar />
      <Show when={notesFor() !== null}><ReleaseNotes current={appVersion()} /></Show>
      <Show when={newsOpen().length}><WhatsNew cards={newsOpen()} onClose={() => setNewsOpen([])} /></Show>
      <FeedbackHost />
      <ShortcutHints commands={appCommands} enabled={() => loaded() && state.onboarded && !anyPop()} />
      <Lightbox />
      <PairAskDialog />
      <VisualViewer />
      <Show when={loaded() && state.onboarded}><BrowserPip /></Show>
      <ContextMenuHost />
      <ConfirmHost />
      <FolderWalk />
      <VoiceReview />
      <div class="quit-hint" classList={{ shown: quitHint() }} role="status" aria-live="assertive">
        {tr("{keys} 눌러 종료", { keys: keyText("quit") })}
      </div>
      <div class="toasts" aria-live="polite" style={toastAt() ? { left: `${toastAt()!.left}px`, bottom: `${toastAt()!.bottom}px` } : undefined}>
        <For each={toasts().slice(-1)}>
          {(t) => (
            <div class={`toast ${t.tone}`} role={t.tone === "bad" ? "alert" : "status"} onMouseEnter={() => holdToast(t.id)} onMouseLeave={() => releaseToast(t.id)}>
              <Show when={t.tone === "bad"}><Icon name="alert" size={14} class="toast-ic" /></Show>
              <span class="toast-text">{tr(t.text)}</span>
              <Show when={t.action}>{(a) => <button class="toast-act" onClick={() => (dropToast(t.id), a().run())}>{tr(a().label)}</button>}</Show>
              <Show when={t.stay}>
                <button class="toast-x" aria-label={tr("닫기")} title={tr("닫기")} onClick={() => dropToast(t.id)}><Icon name="x" size={14} /></button>
              </Show>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
