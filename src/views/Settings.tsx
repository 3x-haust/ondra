import { effortFor, setModelEffort } from "../engine/models";
import { ring } from "../engine/sound";
import { SETTINGS, type SharedSetting } from "../engine/appSettings";
import { farSettings, setFarSetting } from "../state/shared";
import { setZoom, zoom, ZOOMS } from "../state/zoom";
import { accountName } from "../ui/AccountPicker";
import { binding, chordLabel, defaultChord, isShortcutId, matchesShortcut, modifierHold, noModifiers, overrides, primaryChord, shortcuts, viewKey, type Overrides, type Shortcut, type ShortcutId, keysOn } from "../lib/shortcuts";
import { assign, changed, chordOf, conflictOf, modifierOnly, moveTo, refusal, reset } from "../lib/keybindings";
import { appCommands } from "../state/commands";
import { createEffect, createMemo, createResource, createRoot, createSignal, For, Index, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { deviceSpaces, setState, spaceById, state, updateAccount } from "../state/store";
import { emails } from "../state/limits";
import type { Account } from "../state/types";
import { mirror } from "../state/mirror";
import { scrollKept } from "../state/viewState";
import { hostName } from "../engine/hosts";
import { ModelPicker, PERMISSIONS, prettyModel, type RemoteModels } from "../ui/ModelPicker";
import { onMac } from "../engine/messengers";
import { connModelLabel } from "../engine/connections";
import { Fold } from "../ui/Fold";
import { openTask, setView, type SettingsTab, toast, view } from "../state/ui";
import { macs } from "../ui/MacBar";
import { allSessions, continueSession, importFrom, scan, scanning, sources } from "../engine/importer";
import { engine, tilde } from "../engine/rpc";
import { browserComponent, componentNote, componentOf } from "../engine/components";
import { androidSdkStatus, onAndroidSdk, openNotices, toolStatus } from "../lib/native";
import { FarRemote, RemoteSettings } from "./RemoteSettings";
import { Accounts, FarAccounts } from "./AccountsPage";
import { AgentFace } from "../ui/AgentFace";
import { agentNameAt } from "../state/agentName";
import { AgentPage } from "./FarAgentSettings";
import { FarGroups } from "./FarSettingsPage";
import { FarLab, LabSettings } from "./LabSettings";
import { farData, FarLoaded, openFarJob } from "./farData";
import type { FarGeneral } from "../engine/generalPage";
import { ReviewSettings } from "./ReviewSettings";
import { askPermission } from "../lib/permissions";
import { ago, agoIn } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";
import { canTrack, track } from "../lib/telemetry";
import { LoginSheet } from "./Login";
import { keyText as keyTextOf, SHORTCUT_EXTRAS } from "./ShortcutSheet";
import { FarSkills, SkillsTab } from "./SkillsTab";
import { FarTools, ToolsTab } from "./Tools";
import { RoutinesSettings } from "./Routines";
import { hostOfSpace } from "../state/shelf";
import { FarRoutines } from "./FarRoutines";
import { FarSecretsPage, SecretsSettings } from "./SecretsSettings";
import { FarServices, ServicesSettings } from "./ServicesSettings";
import { FarHooks, HooksTab } from "./Hooks";
import { appName } from "../lib/brand";
import { getVersion } from "@tauri-apps/api/app";
import { available, checkedAt, checkUpdate, freshen, installNow, jobsWorking, restartQueued, restartWhenIdle, updateNote, updateReady, updateStatus, updateFailed } from "../engine/update";
import { showNotes } from "../engine/releaseNotes";
import { version as appVersion } from "../../package.json";
import { isBeta } from "../lib/beta";
import appIcon from "../../src-tauri/icons/128x128@2x.png";
import { GroupNote, Seg } from "../ui/kit";


export function Switch_(props: { on: boolean; set: (on: boolean) => void; label?: string; disabled?: boolean }) {
  return <button class="switch" disabled={props.disabled} classList={{ on: props.on }} role="switch" aria-checked={props.on} aria-label={props.label} onClick={() => props.set(!props.on)}><i /></button>;
}

export function Row(props: { title: string; note?: string; children?: any }) {
  return (
    <div class="set-row" data-set={props.title}>
      <div class="set-label">
        <b>{props.title}</b>
        <Show when={props.note}><span class="set-sub">{props.note}</span></Show>
      </div>
      <div class="set-value">{props.children}</div>
    </div>
  );
}

type Tab = (typeof SETTINGS_TABS)[number];
const tabOf = (id: SettingsTab) => SETTINGS_TABS.find((x) => x.id === id) ?? SETTINGS_TABS[0];
const homeOf = (id: SettingsTab): SettingsTab => tabOf(id).home ?? id;
const tabName = (tab: Tab) => (tab.id === "agent" ? agentNameAt(farNow()) : t(tab.label));
const openTab = (tab: SettingsTab) => setView({ name: "settings", tab });

export function PageHead(props: { tab: SettingsTab; children?: any }) {
  const home = () => homeOf(props.tab);
  const tools = () => home() === "agent-tools";
  return (
    <>
      <header class="set-page-head">
        <Show when={home() !== props.tab && !tools()}>
          <button class="icon-btn" title={tabName(tabOf(home()))} aria-label={t("뒤로")} onClick={() => openTab(home())}><Icon name="back" size={16} /></button>
        </Show>
        <div class="set-page-text">
          <h2>{tabName(tabOf(tools() ? home() : props.tab))}</h2>
        </div>
        <Show when={props.children}><div class="set-page-act">{props.children}</div></Show>
      </header>
      <Show when={tools()}>
        <Seg tabs class="set-tabs" label={t("도구")} value={props.tab} options={SETTINGS_TABS.filter((x) => homeOf(x.id) === "agent-tools").map((x) => [x.id, t(x.label)] as const)} pick={openTab} />
      </Show>
    </>
  );
}

function LinkRow(props: { tab: SettingsTab; title: string }) {
  return (
    <button class="set-row set-more" data-set={props.title} onClick={() => openTab(props.tab)}>
      <span class="set-label"><b>{props.title}</b></span>
      <Icon name="chevron" size={14} class="set-go" />
    </button>
  );
}

export function FoldRow(props: { title: string; value?: string; open: boolean; set: (open: boolean) => void; children: any }) {
  return (
    <>
      <button class="set-row set-more" data-set={props.title} aria-expanded={props.open} onClick={() => props.set(!props.open)}>
        <span class="set-label"><b>{props.title}</b></span>
        <Show when={props.value}><span class="set-note">{props.value}</span></Show>
        <Icon name="chevron" size={14} class="chev" />
      </button>
      <Fold open={props.open} class="set-fold">{props.children}</Fold>
    </>
  );
}

export function EmptyState(props: { icon: string; title: string; children?: any }) {
  return (
    <div class="set-empty">
      <Icon name={props.icon} size={20} />
      <b>{props.title}</b>
      <Show when={props.children}><div class="set-empty-act">{props.children}</div></Show>
    </div>
  );
}

function ThemePick(props: { value: string; set: (v: "system" | "light" | "dark") => void }) {
  const cur = () => props.value;
  return (
    <div class="theme-pick" role="radiogroup" aria-label={t("테마")}>
      <For each={[["system", "시스템"], ["light", "라이트"], ["dark", "다크"]] as const}>
        {([v, l]) => (
          <button class="theme-opt" classList={{ on: cur() === v }} role="radio" aria-checked={cur() === v} onClick={() => props.set(v)}>
            <span class={`theme-win ${v}`} aria-hidden="true">
              <i class="tw-side" />
              <i class="tw-line" />
              <i class="tw-line short" />
            </span>
            <span class="theme-name">{t(l)}</span>
          </button>
        )}
      </For>
    </div>
  );
}

export function GroupTitle(props: { title: string; children?: any }) {
  return (
    <div class="set-group-title">
      <span>{props.title}</span>
      <span class="spacer" />
      {props.children}
    </div>
  );
}

const modelAccounts = () =>
  state.accounts.filter((a) => a.providers.length > 0).sort((x, y) => Number(y.space === state.space) - Number(x.space === state.space));

const [settingsOf, setSettingsOf] = createSignal<string>();
export { setSettingsOf };
createRoot(() => createEffect(on(() => hostOfSpace(state.space), (host) => setSettingsOf(host))));
export const farPicked = (devices: string[]) => {
  const h = settingsOf();
  return h && devices.includes(h) ? h : undefined;
};
export const sharingDevices = () => Object.keys(mirror.hosts).filter((h) => mirror.hosts[h].status === "ok" && !!mirror.hosts[h].settings);
const farNow = () => farPicked(sharingDevices());

export function whichAccount(a: Account): string {
  const place = spaceById(a.space)?.label ?? "";
  const alike = modelAccounts().filter((x) => x.space === a.space && accountName(x, true) === accountName(a, true));
  return [t(place), emails[a.id] || (alike.length > 1 ? t("계정 {n}", { n: alike.indexOf(a) + 1 }) : "")].filter(Boolean).join(" · ");
}

interface ModelRow { id: string; label: string; note?: string; remote?: RemoteModels; model: string; thinking: string; effortOf: (model: string) => string; set: (model: string, effort: string) => void }

const localModels = (): ModelRow[] =>
  modelAccounts().map((a) => ({
    id: a.id,
    label: accountName(a, true),
    note: whichAccount(a),
    model: a.model ?? "",
    thinking: effortFor(a.id) || "",
    effortOf: (m) => effortFor(a.id, m) || "",
    set: (m, e) => updateAccount(a.id, (x) => setModelEffort(x, m, e)),
  }));

function DefaultModels(props: { rows: ModelRow[] }) {
  const [open, setOpen] = createSignal(false);
  const picked = () => {
    const names = props.rows.filter((r) => r.model).map((r) => (r.remote ? r.remote.names?.[r.model] : connModelLabel(r.id, r.model)) ?? prettyModel(r.model));
    return [...new Set(names)].join(" · ");
  };
  const list = (one: boolean) => (
    <Index each={props.rows}>
      {(a) => (
        <Row title={one ? t("기본 모델") : a().label} note={one ? undefined : a().note}>
          <ModelPicker accountId={a().id} remote={a().remote} model={a().model} thinking={a().thinking} effortOf={(m) => a().effortOf(m)} onChange={(m, e) => a().set(m, e)} />
        </Row>
      )}
    </Index>
  );
  return (
    <Show when={props.rows.length > 1} fallback={list(true)}>
      <FoldRow title={t("기본 모델")} value={picked()} open={open()} set={setOpen}>{list(false)}</FoldRow>
    </Show>
  );
}

function General(props: { host?: string }) {
  const far = () => props.host;
  const extra = props.host ? farData<FarGeneral>(props.host, "general") : undefined;
  if (extra) {
    const timer = setInterval(() => !document.hidden && void extra.load(), 5000);
    onCleanup(() => clearInterval(timer));
  }
  const ex = () => extra?.data();
  const cfg = <T,>(k: SharedSetting): T => (far() ? farSettings(far()!)?.[k] : SETTINGS[k].get()) as T;
  const setCfg = (k: SharedSetting, v: unknown) => {
    const host = far();
    if (host) return void setFarSetting(host, k, v).catch(() => toast(t("{name}의 설정을 바꾸지 못했어요", { name: hostName(host) }), "bad"));
    void SETTINGS[k].set(v as never);
  };
  const [loud, setLoud] = createSignal<number>();
  const testSound = () => (extra ? void extra.ask({ op: "ring" }).catch(() => {}) : ring("done", { test: true }));
  let troubled: number | undefined;
  createEffect(on(() => ex() && (ex()!.update.trouble?.at ?? 0), (at) => {
    if (at === undefined) return;
    if (at && troubled !== undefined && at !== troubled) toast(updateFailed(ex()!.update.trouble!), "bad");
    troubled = at;
  }));
  const [saved, setSaved] = createSignal(false);
  let savedTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(savedTimer));
  const saveInstructions = (v: string) => {
    if (v === cfg("instructions")) return;
    setCfg("instructions", v);
    setSaved(true);
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => setSaved(false), 2000);
  };
  return (
    <>
      <PageHead tab="general" />
      <GroupTitle title={t("화면")} />
      <div class="set-group">
        <Row title={t("테마")}>
          <ThemePick value={cfg("theme")} set={(v) => setCfg("theme", v)} />
        </Row>
        <Show when={!far() || ex()}>
        <Row title={t("화면 크기")}>
          <Seg value={ZOOMS.find((z) => Math.abs((far() ? (ex()?.zoom ?? 1) : zoom()) - z) < 0.001)} options={ZOOMS.map((z) => [z, `${Math.round(z * 100)}%`] as const)} pick={(z) => (extra ? (extra.show((v) => ({ ...v, zoom: z })), void extra.write({ op: "zoom", z })) : setZoom(z))} />
        </Row>
        </Show>
        <Row title={t("언어")}>
          <Seg value={cfg("language")} options={[["system", t("시스템")], ["ko", "한국어"], ["en", "English"]]} pick={(v) => setCfg("language", v)} />
        </Row>
        <Row title={t("링크 열기")}>
          <Seg value={cfg("links")} options={[["inside", t("{name} 안에서", { name: appName() })], ["outside", t("기본 브라우저")]]} pick={(v) => setCfg("links", v)} />
        </Row>
        <LinkRow tab="shortcuts" title={t("단축키")} />
      </div>

      <GroupTitle title={t("새 작업")} />
      <div class="set-group">
        <DefaultModels
          rows={
            far()
              ? (ex()?.models ?? []).map((a) => ({ id: a.id, label: a.label, note: a.note, remote: a.remote, model: a.model, thinking: a.thinking, effortOf: (m) => a.efforts[m] ?? "", set: (m, e) => void extra!.write({ op: "model", id: a.id, model: m, effort: e }) }))
              : localModels()
          }
        />
        <Row title={t("기본 권한")}>
          <Seg value={cfg("permission")} options={PERMISSIONS.map((p) => [p.id, t(p.label)] as const)} pick={(v) => setCfg("permission", v)} />
        </Row>
      </div>

      <GroupTitle title={t("작업 폴더와 GitHub")} />
      <div class="set-group">
        <Row title={t("작업마다 새 워크트리")}>
          <Switch_ label={t("작업마다 새 워크트리")} on={cfg<boolean>("isolate")} set={(v) => setCfg("isolate", v)} />
        </Row>
        <Row title={t("GitHub 푸시·PR 허용")}>
          <Switch_ label={t("GitHub 푸시·PR 허용")} on={cfg<boolean>("githubWrite")} set={(v) => setCfg("githubWrite", v)} />
        </Row>
        <Row title={t("확인된 버그 수정은 바로 병합")}>
          <Switch_ label={t("확인된 버그 수정은 바로 병합")} on={cfg<boolean>("autoMergeFixes")} set={(v) => setCfg("autoMergeFixes", v)} />
        </Row>
      </div>

      <GroupTitle title={t("확인과 메모리")} />
      <div class="set-group">
        <Row title={t("끝내기 전에 앱 직접 실행해 보기")}>
          <Switch_ label={t("끝내기 전에 앱 직접 실행해 보기")} on={cfg<boolean>("appCheck")} set={(v) => setCfg("appCheck", v)} />
        </Row>
        <Row title={t("메모리 자동 저장")}>
          <Switch_ label={t("메모리 자동 저장")} on={cfg<boolean>("learn")} set={(v) => setCfg("learn", v)} />
        </Row>
        <Row title={t("말한 규칙을 코드로 지키기")}>
          <Switch_ label={t("말한 규칙을 코드로 지키기")} on={cfg<boolean>("ruleChecks")} set={(v) => setCfg("ruleChecks", v)} />
        </Row>
        <Row title={t("스킬 고치기 제안")}>
          <Switch_ label={t("스킬 고치기 제안")} on={cfg<boolean>("skillReflect")} set={(v) => setCfg("skillReflect", v)} />
        </Row>
        <LinkRow tab="import" title={t("다른 도구에서 가져오기")} />
      </div>

      <GroupTitle title={t("알림과 미리보기")} />
      <div class="set-group">
        <Row title={t("작업 브라우저 작게 띄우기")}>
          <Switch_ label={t("작업 브라우저 작게 띄우기")} on={cfg<boolean>("browserPip")} set={(v) => setCfg("browserPip", v)} />
        </Row>
        <Row title={t("알림 소리")}>
          <Switch_ label={t("알림 소리")} on={cfg<boolean>("jobSound")} set={(v) => (setCfg("jobSound", v), v && testSound())} />
        </Row>
        <Show when={cfg<boolean>("jobSound")}>
          <Row title={t("소리 크기")}>
            <div class="set-volume">
              <input
                type="range"
                min={5}
                max={100}
                step={5}
                aria-label={t("소리 크기")}
                value={cfg<number>("jobSoundVolume")}
                onInput={(e) => (far() ? setLoud(Number(e.currentTarget.value)) : setCfg("jobSoundVolume", Number(e.currentTarget.value)))}
                onChange={(e) => (far() && setCfg("jobSoundVolume", Number(e.currentTarget.value)), setLoud(undefined), testSound())}
              />
              <span class="set-volume-n">{loud() ?? cfg<number>("jobSoundVolume")}%</span>
            </div>
          </Row>
        </Show>
      </div>

      <Show when={far()} keyed fallback={<Show when={onMac()}><Permissions /></Show>}>{(h) => <FarPermissions host={h} />}</Show>

      <Show when={far()} keyed fallback={<ReviewSettings />}>
        {(host) => (
          <Show when={ex()} keyed fallback={<Show when={extra!.older()}><FarGroups host={host} tab="general" /></Show>}>
            {(g) => (
              <>
                <ReviewSettings
                  src={{
                    spaces: () => ex()?.review.spaces ?? [],
                    now: g.review.now,
                    list: (sp) => ex()?.review.list[sp] ?? [],
                    accounts: (sp) => (ex()?.review.accounts ?? []).filter((a) => a.space === sp),
                    save: (sp, next) => (extra!.show((v) => ({ ...v, review: { ...v.review, list: { ...v.review.list, [sp]: next } } })), void extra!.write({ op: "reviewers", space: sp, list: next })),
                  }}
                />
              </>
            )}
          </Show>
        )}
      </Show>

      <GroupTitle title={t("공통 지침")}>
        <span class="set-saved" classList={{ on: saved() }} aria-hidden={!saved()}>{t("저장됨")}</span>
      </GroupTitle>
      <div class="set-group">
        <div class="set-row col" data-set={t("공통 지침")}>
          <textarea
            class="textarea plain"
            rows={6}
            aria-label={t("공통 지침")}
            placeholder={t("모든 작업에 적용할 지침")}
            value={cfg<string>("instructions") ?? ""}
            onChange={(e) => saveInstructions(e.currentTarget.value)}
          />
        </div>
      </div>

      <Show when={far()}>
        <GroupTitle title={t("정보|about")} />
        <div class="set-group">
          <Show when={ex()?.update}>
            {(u) => <FarUpdateRow u={u()} act={(d) => void extra!.write({ op: "update", do: d })} />}
          </Show>
          <For each={ex()?.parts ?? []}>
            {(p) => <Row title={p.title}>{p.warn ? <span class="pill warn">{p.value}</span> : <span class="set-note">{p.value}</span>}</Row>}
          </For>
          <Row title={t("익명 사용 통계 보내기")}>
            <Switch_ label={t("익명 사용 통계 보내기")} on={cfg<boolean>("telemetry")} set={(v) => setCfg("telemetry", v)} />
          </Row>
        </div>
      </Show>
      <Show when={!far()}>
      <GroupTitle title={t("정보|about")} />
      <div class="set-group">
        <UpdateRow />
        <Components />
        <Row title={t("오픈소스 라이선스")}>
          <button class="btn ghost sm" onClick={() => void openNotices().catch((e) => toast(String(e), "bad"))}>{t("보기")}</button>
        </Row>
        <Show when={canTrack}>
          <Row title={t("익명 사용 통계 보내기")}>
            <Switch_ label={t("익명 사용 통계 보내기")} on={state.settings.telemetry !== false} set={(v) => (v || track("telemetry_off", {}), setState("settings", "telemetry", v))} />
          </Row>
        </Show>
      </div>
      </Show>
    </>
  );
}

function Components() {
  const [status, { refetch }] = createResource(toolStatus);
  window.addEventListener("focus", refetch);
  onCleanup(() => window.removeEventListener("focus", refetch));
  createEffect(on(() => componentOf(browserComponent())?.state, (s, was) => s === "ready" && was && was !== "ready" && void refetch()));
  const part = (version: string | null | undefined, ready: boolean | undefined, component?: string) => {
    const note = () => componentNote(component ? componentOf(component) : undefined);
    return (
      <Show when={!note()} fallback={<span class="set-note">{note()}</span>}>
        <Show when={ready} fallback={<span class="pill warn">{t("없음|missing")}</span>}>
          <Show when={version && version !== "dev"} fallback={<span class="set-note">{t("준비됨")}</span>}>
            <span class="set-note">{version}</span>
          </Show>
        </Show>
      </Show>
    );
  };
  const analyzer = () => componentOf("binary-analysis");
  const [android, { mutate }] = createResource(() => androidSdkStatus());
  const off = onAndroidSdk(mutate);
  onCleanup(() => void off.then((f) => f()));
  return (
    <>
      <Row title={t("에이전트")}>{part(engine.info.engineVersion, engine.ready, "engine")}</Row>
      <Row title={t("브라우저")}>{part(status()?.browserVersion, !!status()?.browserVersion && status()?.chromeReady, browserComponent())}</Row>
      <Row title={t("앱 조작")}>{part(status()?.desktopVersion, !!status()?.desktopVersion)}</Row>
      <Show when={android()}>
        {(a) => (
          <Row title={t("Android SDK")}>
            <Show when={!a().busy} fallback={<span class="set-note">{a().busy === "emulator" ? t("받는 중 {p}%", { p: a().percent }) : t("준비 중")}</span>}>
              <Show when={a().adb} fallback={<span class="pill warn">{t("없음|missing")}</span>}>
                <span class="set-note">{a().emulator ? t("준비됨") : "adb"}</span>
              </Show>
            </Show>
          </Row>
        )}
      </Show>
      <Show when={analyzer()}>
        {(c) => <Row title={t("바이너리 분석")}>{part(c().version.split("-")[0], c().state === "ready", "binary-analysis")}</Row>}
      </Show>
    </>
  );
}

function FarUpdateRow(props: { u: FarGeneral["update"]; act: (d: "check" | "install" | "whenIdle" | "restart" | "restartIdle") => void }) {
  const u = () => props.u;
  const again = () => (u().available ? "install" : "restart");
  return (
    <div class="set-row two about-row" data-set={t("업데이트 확인")}>
      <img class="about-icon" src={appIcon} alt="" />
      <div class="set-label">
        <b>{`${appName()} ${u().version}${isBeta(u().version) ? ` ${t("베타")}` : ""}`}</b>
        <Show when={u().note}><span class="set-sub">{u().note}</span></Show>
      </div>
      <div class="set-value">
        <button class="btn ghost sm" onClick={() => showNotes(u().available ?? u().version, u().version)}>{t("릴리스 노트")}</button>
        <Show when={!u().busy}>
          <Show when={!u().available && u().restart && !u().queued}>
            <button class="btn sm" onClick={() => props.act(u().working ? "restartIdle" : "restart")}>{u().working ? t("작업 끝나면 다시 시작") : t("다시 시작|update")}</button>
          </Show>
          <Show when={u().available || u().queued} fallback={<button class="btn sm" disabled={u().checking} onClick={() => props.act("check")}>{t("업데이트 확인")}</button>}>
            <Show when={!u().queued} fallback={<button class="btn sm" onClick={() => props.act(again())}>{t("지금 다시 시작")}</button>}>
              <button class="btn primary sm" onClick={() => props.act(u().working ? "whenIdle" : "install")}>
                {!u().ready ? t("{v} 설치", { v: u().available! }) : u().working ? t("작업 끝나면 다시 시작") : t("다시 시작|update")}
              </button>
            </Show>
          </Show>
        </Show>
      </div>
    </div>
  );
}

function UpdateRow() {
  const [version] = createResource(() => getVersion().catch(() => appVersion));
  onMount(freshen);
  const busy = () => updateStatus() === "installing";
  return (
    <div class="set-row two about-row" data-set={t("업데이트 확인")}>
      <img class="about-icon" src={appIcon} alt="" />
      <div class="set-label">
        <b>{`${appName()} ${version() ?? appVersion}${isBeta(version() ?? appVersion) ? ` ${t("베타")}` : ""}`}</b>
        <Show when={updateNote()}><span class="set-sub" title={checkedAt() ? ago(checkedAt()) : undefined}>{updateNote()}</span></Show>
      </div>
      <div class="set-value">
      <button class="btn ghost sm" onClick={() => showNotes(available() ?? version() ?? "")}>{t("릴리스 노트")}</button>
      <Show when={!busy()}>
        <Show
          when={available()}
          fallback={<button class="btn sm" disabled={updateStatus() === "checking"} onClick={() => void checkUpdate(true)}>{t("업데이트 확인")}</button>}
        >
          <Show
            when={!restartQueued()}
            fallback={<button class="btn sm" onClick={() => void installNow()}>{t("지금 다시 시작")}</button>}
          >
            <button class="btn primary sm" onClick={() => (jobsWorking() ? restartWhenIdle() : void installNow())}>
              {updateReady() !== available() ? t("{v} 설치", { v: available()! }) : jobsWorking() ? t("작업 끝나면 다시 시작") : t("다시 시작|update")}
            </button>
          </Show>
        </Show>
      </Show>
      </div>
    </div>
  );
}

export { openAddAccount, removeAccount, renameAccount, renameSpace } from "./AccountsPage";

function counts(c: { rules?: number; skills?: number; memories?: number; sessions?: number }): string {
  const parts: [number | undefined, string][] = [[c.rules, "지침 {n}"], [c.skills, "스킬 {n}"], [c.memories, "메모리 {n}"], [c.sessions, "세션 {n}"]];
  return parts.filter(([n]) => n).map(([n, k]) => t(k, { n: n! })).join(" · ");
}
export interface ImportView {
  sources: () => { id: string; name: string; found: boolean; loggedIn?: boolean; n: { rules: number; skills: number; memories: number; sessions: number } }[];
  scanning: () => boolean;
  scan: () => void;
  run: (pick: { rules: boolean; skills: boolean; memories: boolean }) => Promise<{ rules: number; skills: number; memories: number }>;
  sessions: () => { path: string; title: string; cwd: string; updatedAt: number; messages: number; sourceName: string; done: boolean }[];
  search?: (q: string) => void;
  pickUp: (path: string) => Promise<void>;
}

const localImport = (): ImportView => ({
  sources: () => sources().map((s) => ({ id: s.id, name: s.name, found: s.found, loggedIn: s.loggedIn, n: { rules: s.rules.length, skills: s.skills.length, memories: s.memories.length, sessions: s.sessions.length } })),
  scanning,
  scan: () => void scan(),
  run: async (pick) => importFrom(sources().filter((s) => s.found), pick),
  sessions: () => {
    const imported = new Set(state.tasks.map((x) => x.origin?.path));
    return allSessions().map((s) => ({ ...s, cwd: tilde(s.cwd), done: imported.has(s.path) }));
  },
  pickUp: async (path) => {
    const s = allSessions().find((x) => x.path === path);
    if (s) openTask(await continueSession(s, state.space, s.sourceName));
  },
});

function Import() {
  onMount(() => !sources().length && scan());
  return <ImportPage src={localImport()} />;
}

function FarImport(props: { host: string }) {
  const far = farData<{ sources: ReturnType<ImportView["sources"]>; sessions: ReturnType<ImportView["sessions"]>; scanning: boolean }>(props.host, "import");
  const [scanningHere, setScanning] = createSignal(false);
  const [found, setFound] = createSignal<{ q: string; list: ReturnType<ImportView["sessions"]> }>();
  let looking = "";
  let later: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(later));
  const src: ImportView = {
    sources: () => far.data()?.sources ?? [],
    scanning: () => scanningHere() || !!far.data()?.scanning,
    scan: () => (setScanning(true), void far.write({ op: "scan" }).finally(() => setScanning(false))),
    run: async (pick) => {
      try {
        return await far.ask({ op: "run", ...pick });
      } finally {
        void far.load();
      }
    },
    sessions: () => found()?.list ?? far.data()?.sessions ?? [],
    search: (q) => {
      looking = q.trim();
      clearTimeout(later);
      if (!looking) return void setFound(undefined);
      later = setTimeout(() => {
        const asked = looking;
        void far.ask<ReturnType<ImportView["sessions"]>>({ op: "search", q: asked }).then((list) => asked === looking && setFound({ q: asked, list }), () => {});
      }, 250);
    },
    pickUp: async (path) => {
      const id = await far.ask<string | null>({ op: "pickUp", path });
      void far.load();
      if (!id || !(await openFarJob(props.host, id))) toast(t("{name}에서 이어받았어요", { name: hostName(props.host) }));
    },
  };
  return (
    <FarLoaded host={props.host} tab="import" ready={!!far.data()} older={far.older()}>
      <ImportPage src={src} />
    </FarLoaded>
  );
}

function ImportPage(props: { src: ImportView }) {
  const src = props.src;
  const [pick, setPick] = createSignal({ rules: true, skills: true, memories: true });
  const [query, setQuery] = createSignal("");
  const [importing, setImporting] = createSignal<string | null>(null);
  const found = () => src.sources().filter((s) => s.found);
  const sessions = createMemo(() => {
    const q = query().trim().toLowerCase();
    return src
      .sessions()
      .filter((s) => !q || `${s.title} ${s.cwd} ${s.sourceName}`.toLowerCase().includes(q))
      .slice(0, 80);
  });
  const run = async () => {
    try {
      const r = await src.run(pick());
      const parts = counts({ rules: r.rules, skills: r.skills, memories: r.memories });
      toast(parts ? t("가져왔어요 · {parts}", { parts }) : t("새로 가져올 것 없음"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    }
  };
  const pickUp = async (path: string) => {
    setImporting(path);
    try {
      await src.pickUp(path);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "bad");
    } finally {
      setImporting(null);
    }
  };
  return (
    <>
      <PageHead tab="import" />
      <Show
        when={found().length}
        fallback={
          <div class="set-group">
            <EmptyState icon="download" title={src.scanning() ? t("찾는 중") : t("가져올 게 아직 없어요")}>
              <button class="btn sm" onClick={() => src.scan()} disabled={src.scanning()}><Icon name="refresh" size={14} />{t("다시 찾기")}</button>
            </EmptyState>
          </div>
        }
      >
      <GroupTitle title={t("찾은 도구")}>
        <button class="btn ghost sm" onClick={() => src.scan()} disabled={src.scanning()}><Icon name="refresh" size={14} />{src.scanning() ? t("찾는 중") : t("다시 찾기")}</button>
      </GroupTitle>
      <div class="set-group">
        <For each={src.sources()}>
          {(s) => (
            <div class="set-row src-row" classList={{ off: !s.found }}>
              <div class="set-label"><b>{s.name}</b></div>
              <div class="set-value">
                <Show when={s.found} fallback={<span class="set-note">{t("없음|missing")}</span>}>
                  <span class="set-note">{counts(s.n) || t("없음|missing")}</span>
                  <Show when={s.loggedIn}><span class="pill ok">{t("로그인됨")}</span></Show>
                </Show>
              </div>
            </div>
          )}
        </For>
        <Show when={found().length}>
          <div class="set-row src-pick">
            <label class="check" title="CLAUDE.md, AGENTS.md"><input type="checkbox" checked={pick().rules} onChange={(e) => setPick({ ...pick(), rules: e.currentTarget.checked })} />{t("지침")}</label>
            <label class="check"><input type="checkbox" checked={pick().skills} onChange={(e) => setPick({ ...pick(), skills: e.currentTarget.checked })} />{t("스킬")}</label>
            <label class="check"><input type="checkbox" checked={pick().memories} onChange={(e) => setPick({ ...pick(), memories: e.currentTarget.checked })} />{t("메모리")}</label>
            <span class="spacer" />
            <button class="btn primary sm" disabled={!pick().rules && !pick().skills && !pick().memories} onClick={() => void run()}>{t("가져오기")}</button>
          </div>
        </Show>
      </div>

      <GroupTitle title={t("세션")} />
      <div class="set-group">
        <Show when={src.sessions().length || query()}>
          <label class="set-search">
            <Icon name="search" size={14} />
            <input placeholder={t("세션 검색")} value={query()} onInput={(e) => (setQuery(e.currentTarget.value), src.search?.(e.currentTarget.value))} />
          </label>
        </Show>
        <For each={sessions()} fallback={<EmptyState icon="message" title={query() ? t("결과 없음") : t("세션 없음")} />}>
          {(s) => (
            <div class="item-row">
              <div class="item-main">
                <b>{s.title || t("제목 없음")}</b>
                <p>{s.sourceName} · {s.cwd || t("폴더 모름")} · {agoIn(s.updatedAt)} · {t("메시지 {n}개", { n: s.messages })}</p>
              </div>
              <Show when={!s.done} fallback={<span class="set-note">{t("가져옴")}</span>}>
                <button class="btn sm" disabled={importing() === s.path} onClick={() => void pickUp(s.path)}>{importing() === s.path ? t("여는 중") : t("이어받기")}</button>
              </Show>
            </div>
          )}
        </For>
      </div>
      </Show>
    </>
  );
}

function Permissions() {
  const [status, { refetch }] = createResource(toolStatus);
  const timer = setInterval(() => !document.hidden && refetch(), 3000);
  onCleanup(() => clearInterval(timer));
  return <PermissionsGroup status={() => status()} ask={(k) => void askPermission(k)} />;
}

function FarPermissions(props: { host: string }) {
  const far = farData<{ mac: boolean; accessibility?: boolean; screenRecording?: boolean }>(props.host, "tools");
  const timer = setInterval(() => !document.hidden && void far.load(), 3000);
  onCleanup(() => clearInterval(timer));
  return (
    <Show when={far.data()} fallback={<Show when={far.older()}><FarGroups host={props.host} tab="tools" /></Show>}>
      <Show when={far.data()?.mac}>
        <PermissionsGroup
          status={() => far.data()}
          ask={(k) => void far.write({ op: "ask", kind: k }).then((ok) => ok && toast(t("{name}에서 허용해 주세요", { name: hostName(props.host) })))}
        />
      </Show>
    </Show>
  );
}

function PermissionsGroup(props: { status: () => { accessibility?: boolean; screenRecording?: boolean } | undefined; ask: (kind: "accessibility" | "screen") => void }) {
  const perm = (granted: boolean | undefined, ask: () => void) => (
    <Show when={granted} fallback={<><span class="pill warn">{t("허용 필요")}</span><button class="btn sm" onClick={ask}>{t("허용")}</button></>}>
      <span class="pill ok">{t("허용됨")}</span>
    </Show>
  );
  return (
    <>
      <GroupTitle title={t("macOS 권한")} />
      <div class="set-group" data-set={t("macOS 권한")}>
        <Row title={t("손쉬운 사용")}>
          {perm(props.status()?.accessibility, () => props.ask("accessibility"))}
        </Row>
        <Row title={t("화면 기록")}>
          {perm(props.status()?.screenRecording, () => props.ask("screen"))}
        </Row>
      </div>
    </>
  );
}

interface KeyRow { id: ShortcutId; label: string; section: string; note?: string }

export function keyRows(): KeyRow[] {
  const commands = appCommands();
  const rows: KeyRow[] = SHORTCUT_EXTRAS.map(([id, label]) => ({ id, label: t(label), section: t("일반") }));
  const places = () => Array.from({ length: 9 }, (_, i): KeyRow => {
    const space = deviceSpaces()[i];
    return { id: `ws${i + 1}` as ShortcutId, label: t("워크스페이스 {n}", { n: i + 1 }), section: t("워크스페이스"), note: space && t(space.label) };
  });
  const macRows = () => Array.from({ length: 9 }, (_, i): KeyRow => {
    const m = macs()[i];
    return { id: `mac${i + 1}` as ShortcutId, label: t("기기 {n}", { n: i + 1 }), section: t("기기"), note: m?.name };
  });
  let placed = false;
  let macsPlaced = false;
  for (const c of commands) {
    if (c.id.startsWith("mac-")) {
      if (!macsPlaced) rows.push(...macRows());
      macsPlaced = true;
      continue;
    }
    if (c.id.startsWith("sp-")) {
      if (!placed) rows.push(...places());
      placed = true;
    } else if (isShortcutId(c.id)) rows.push({ id: c.id, label: c.label, section: c.section });
  }
  if (!placed) rows.push(...places());
  if (!macsPlaced) rows.push(...macRows());
  for (const id of Object.keys(shortcuts) as ShortcutId[]) if (!rows.some((r) => r.id === id)) rows.push({ id, label: id, section: t("기타") });
  return rows;
}

const [recording, setRecording] = createSignal(false);
export { recording as recordingKeys };

export const writeBindings = (next: Record<string, string>) => setState("settings", { keybindings: next });
const mods = (e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) =>
  chordLabel({ code: "", meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });

const modCount = (s: Shortcut) => [s.meta, s.ctrl, s.alt, s.shift].filter(Boolean).length;

type KeyNote = { id: string; text: string; chord?: Shortcut; other?: ShortcutId };

interface KeySource { rows: () => KeyRow[]; o: () => Overrides; write: (next: Record<string, string>) => void; windows?: () => boolean | undefined }

function Shortcuts() {
  return <ShortcutsPage src={{ rows: keyRows, o: overrides, write: writeBindings }} />;
}

function FarShortcuts(props: { host: string }) {
  const far = farData<{ rows: KeyRow[]; o: Record<string, string>; windows?: boolean }>(props.host, "shortcuts");
  const src: KeySource = {
    rows: () => far.data()?.rows ?? [],
    o: () => far.data()?.o ?? {},
    windows: () => far.data()?.windows,
    write: (next) => {
      far.show((v) => ({ ...v, o: next }));
      void far.write(next);
    },
  };
  return (
    <FarLoaded host={props.host} tab="shortcuts" ready={!!far.data()} older={far.older()}>
      <ShortcutsPage src={src} />
    </FarLoaded>
  );
}

function ShortcutsPage(props: { src: KeySource }) {
  const src = props.src;
  const there = <T,>(f: () => T): T => keysOn(src.windows?.(), f);
  const overrides = () => src.o();
  const writeBindings = (next: Record<string, string>) => src.write(next);
  const keyText = (id: ShortcutId, chord?: Shortcut) => {
    return there(() => {
      const b = chord ?? binding(id, overrides());
      return b ? keyTextOf(id, b) : "";
    });
  };
  const [q, setQ] = createSignal("");
  const [rec, setRec] = createSignal<string | null>(null);
  const [held, setHeld] = createSignal("");
  const [note, setNote] = createSignal<KeyNote | null>(null);
  let peak: Shortcut | null = null;
  const rows = createMemo(() => src.rows());
  createEffect(() => setRecording(rec() !== null));
  onCleanup(() => setRecording(false));
  const shown = createMemo(() => {
    const query = q().trim().toLowerCase();
    const out = new Map<string, KeyRow[]>();
    for (const r of rows()) {
      if (query && ![r.label, r.note ?? "", keyText(r.id)].some((s) => s.toLowerCase().includes(query))) continue;
      out.set(r.section, [...(out.get(r.section) ?? []), r]);
    }
    return [...out];
  });
  const anyChanged = () => Object.keys(overrides()).some((id) => changed(overrides(), id));
  const chip = (id: string) => document.getElementById(`kb-${id}`);
  const stop = () => {
    setRec(null);
    setHeld("");
    peak = null;
  };
  const start = (id: string) => {
    setNote(null);
    stop();
    setRec(id);
    chip(id)?.focus();
  };
  const done = (id: string, next: Record<string, string>) => {
    writeBindings(next);
    stop();
    setNote(null);
    queueMicrotask(() => chip(id)?.focus());
  };
  const take = (id: ShortcutId, chord: Shortcut) => {
    const r = there(() => ({ keys: chordLabel(chord), why: refusal(chord, id), other: conflictOf(chord, id, overrides()), next: assign(overrides(), id, chord) }));
    if (r.why) return void setNote({ id, text: `${r.keys} · ${t(r.why)}` });
    if (!r.other) return done(id, r.next);
    const other = r.other;
    const label = rows().find((x) => x.id === other)?.label ?? other;
    stop();
    setNote({ id, chord, other, text: `${r.keys} · ${t("{name}에 쓰고 있어요", { name: label })}` });
    queueMicrotask(() => document.querySelector<HTMLElement>(".kb-note .btn")?.focus());
  };
  const onKey = (e: KeyboardEvent, id: ShortcutId) => {
    if (rec() !== id) return;
    if (e.code === "Tab" && noModifiers(e)) return stop();
    e.preventDefault();
    e.stopPropagation();
    if (modifierOnly(e.code)) {
      const now = chordOf({ code: "", metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey });
      if (!peak || modCount(now) >= modCount(peak)) peak = now;
      return void setHeld(there(() => mods(e)));
    }
    peak = null;
    if (noModifiers(e) && e.code === "Escape") return (stop(), setNote(null));
    if (noModifiers(e) && (e.code === "Backspace" || e.code === "Delete")) return done(id, assign(overrides(), id, null));
    take(id, chordOf(e));
  };
  const onKeyUp = (e: KeyboardEvent, id: ShortcutId) => {
    if (rec() !== id || !modifierOnly(e.code)) return;
    setHeld(there(() => mods(e)));
    if (modifierHold(id) && peak && !mods(e)) take(id, peak);
  };
  const cancelNote = (id: string) => {
    setNote(null);
    queueMicrotask(() => chip(id)?.focus());
  };
  return (
    <>
      <div class="set-sticky">
      <PageHead tab="shortcuts">
        <button class="btn sm" disabled={!anyChanged()} onClick={() => (stop(), setNote(null), writeBindings({}), toast(t("기본값으로 되돌렸어요")))}>{t("모두 기본값으로")}</button>
      </PageHead>
      <label class="tl-search">
        <Icon name="search" size={14} />
        <input placeholder={t("검색")} aria-label={t("단축키 검색")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </label>
      </div>
      <For each={shown()} fallback={<GroupNote>{t("결과 없음")}</GroupNote>}>
        {([section, list]) => (
          <>
            <GroupTitle title={section} />
            <div class="set-group">
              <For each={list}>
                {(r) => (
                  <>
                    <div class="set-row kb-row" classList={{ rec: rec() === r.id }} data-set={r.label}>
                      <div class="set-label">
                        <b>{r.label}</b>
                        <Show when={r.note}><span class="kb-for">{r.note}</span></Show>
                      </div>
                      <div class="set-value">
                        <Show when={rec() === r.id}>
                          <span class="kb-help">{modifierHold(r.id) ? t("눌렀다 떼면 바뀌어요") : t("esc 취소 · ⌫ 지우기")}</span>
                        </Show>
                        <Show when={changed(overrides(), r.id) && rec() !== r.id}>
                          <button class="btn ghost sm kb-reset" title={`${t("기본값으로")} (${keyText(r.id, there(() => defaultChord(r.id)))})`} aria-label={t("{name} 기본값으로", { name: r.label })} onClick={() => done(r.id, reset(overrides(), r.id))}>
                            {t("기본값")}
                          </button>
                        </Show>
                        <button
                          id={`kb-${r.id}`}
                          class="kb-chip"
                          classList={{ rec: rec() === r.id, none: !binding(r.id, overrides()), changed: changed(overrides(), r.id) }}
                          data-shortcuts={rec() === r.id ? "local" : undefined}
                          aria-label={`${r.label} ${keyText(r.id) || t("없음")}, ${t("눌러서 바꾸기")}`}
                          aria-pressed={rec() === r.id}
                          aria-describedby={note()?.id === r.id ? "kb-note" : undefined}
                          onClick={() => (rec() === r.id ? stop() : start(r.id))}
                          onKeyDown={(e) => onKey(e, r.id)}
                          onKeyUp={(e) => onKeyUp(e, r.id)}
                          onBlur={() => rec() === r.id && (stop(), note()?.chord || setNote(null))}
                        >
                          {rec() === r.id ? held() || t("키를 누르세요") : keyText(r.id) || t("없음")}
                        </button>
                      </div>
                    </div>
                    <Show when={note()?.id === r.id && note()}>
                      {(n) => (
                        <div id="kb-note" class="kb-note" classList={{ refused: !n().chord }} role="alert" data-shortcuts="local" onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), e.stopPropagation(), cancelNote(r.id))}>
                          <span>{n().text}</span>
                          <Show when={n().chord}>
                            <button class="btn sm" onClick={() => done(r.id, there(() => moveTo(overrides(), r.id, n().chord!)))}>{t("바꾸기")}</button>
                            <button class="btn sm ghost" onClick={() => cancelNote(r.id)}>{t("취소")}</button>
                          </Show>
                        </div>
                      )}
                    </Show>
                  </>
                )}
              </For>
            </div>
          </>
        )}
      </For>
      <GroupTitle title={t("터미널")} />
      <div class="set-group">
        <Row title={t("터미널에서 요청")}><code class="muted">{t('throw.sh "요청"')}</code></Row>
      </div>
    </>
  );
}

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: string; desc: string; home?: SettingsTab; first?: boolean }[] = [
  { id: "general", label: "일반", icon: "gear", desc: "화면과 새 작업의 기본값이에요" },
  { id: "accounts", label: "계정", icon: "key", desc: "워크스페이스마다 쓸 AI 계정을 연결해요" },
  { id: "remote", label: "기기|list", icon: "monitor", desc: "다른 기기와 이어서 서로의 프로젝트를 써요" },
  { id: "shortcuts", label: "단축키", icon: "keyboard", desc: "바꾸고 싶은 키를 누르면 바로 바뀌어요", home: "general" },
  { id: "import", label: "가져오기", icon: "download", desc: "다른 AI 도구에서 쓰던 것을 가져와요", home: "general" },
  { id: "agent", label: "에이전트", icon: "message", desc: "이름과 모습, 메신저, 통화를 정해요", first: true },
  { id: "routines", label: "루틴", icon: "repeat", desc: "정한 시간이 되거나 GitHub에 일이 생기면 시작해요" },
  { id: "agent-tools", label: "도구", icon: "tools", desc: "작업이 쓸 수 있는 도구예요", first: true },
  { id: "services", label: "서비스", icon: "link", desc: "Gmail, Slack, Notion 같은 서비스를 연결해요", home: "agent-tools" },
  { id: "skills", label: "스킬", icon: "skill", desc: "작업이 필요할 때 꺼내 쓰는 방법이에요", home: "agent-tools" },
  { id: "hooks", label: "훅", icon: "bolt", desc: "작업 중 정한 때에 내 명령을 실행해요", home: "agent-tools" },
  { id: "secrets", label: "시크릿", icon: "lock", desc: "작업은 쓰지만 에이전트는 값을 볼 수 없어요" },
  { id: "lab", label: "실험실", icon: "test", desc: "아직 다듬고 있는 기능을 먼저 써 봐요", first: true },
];

const FINDABLE: [SettingsTab, string][] = [
  ["general", "테마"], ["general", "화면 크기"], ["general", "언어"], ["general", "링크 열기"],
  ["general", "기본 모델"], ["general", "기본 권한"],
  ["general", "작업마다 새 워크트리"], ["general", "GitHub 푸시·PR 허용"], ["general", "확인된 버그 수정은 바로 병합"], ["general", "끝내기 전에 앱 직접 실행해 보기"],
  ["general", "메모리 자동 저장"], ["general", "말한 규칙을 코드로 지키기"], ["general", "스킬 고치기 제안"],
  ["general", "작업 브라우저 작게 띄우기"], ["general", "알림 소리"], ["general", "소리 크기"], ["general", "공통 지침"], ["general", "업데이트 확인"],
  ["general", "익명 사용 통계 보내기"],
  ["agent", "화면에 펫 띄우기"], ["agent", "펫 고르기"], ["agent", "펫 크기"], ["agent", "새 펫 만들기"],
  ["general", "macOS 권한"], ["general", "손쉬운 사용"], ["general", "화면 기록"],
  ["agent", "디스코드"], ["agent", "텔레그램"], ["agent", "슬랙"], ["agent", "아이메시지"], ["agent", "음성·영상 통화"], ["agent", "통화 모델"], ["agent", "통화 권한"], ["agent", "메신저에서 통화"], ["agent", "실시간 카메라"], ["agent", "필요할 때 이미지 공유"], ["agent", "음성으로 컴퓨터 조작"], ["agent", "봇 토큰"], ["agent", "말투와 성격"],
  ["remote", "기기 추가"], ["remote", "잠자기 방지"],
  ["lab", "펫에게 말로 일 시키기"], ["lab", "마이크로 듣기"],
];

const tabShown = (id: SettingsTab) => id !== "lab" || onMac() || !!farNow();
const MAC_ONLY = ["macOS 권한", "손쉬운 사용", "화면 기록"];

const [jump, setJump] = createSignal<string | null>(null);

const settingsTab = () => {
  const v = view();
  const tab = (v.name === "settings" && v.tab) || "general";
  return tab === "pet" ? "agent" : tab === "tools" ? "general" : tab;
};
const askedTab = () => {
  const v = view();
  return v.name === "settings" ? v.tab : undefined;
};

export function SettingsNav(props: { onBack: () => void }) {
  const [q, setQ] = createSignal("");
  let input!: HTMLInputElement;
  type Hit = { tab: SettingsTab; label: string; row?: string };
  const hits = createMemo((): Hit[] => {
    const query = q().trim().toLowerCase();
    if (!query) return [];
    const has = (...s: string[]) => s.some((x) => x.toLowerCase().includes(query));
    const out: Hit[] = SETTINGS_TABS.filter((x) => tabShown(x.id) && has(tabName(x), t(x.label), t(x.desc))).map((x) => ({ tab: x.id, label: tabName(x) }));
    for (const [tab, k] of FINDABLE) if (tabShown(tab) && (tab !== "general" || !MAC_ONLY.includes(k) || onMac() || farNow()) && has(t(k))) out.push({ tab, label: t(k), row: t(k) });
    for (const r of keyRows()) if (has(r.label)) out.push({ tab: "shortcuts", label: r.label, row: r.label });
    return out.slice(0, 30);
  });
  const go = (h: Hit) => {
    openTab(h.tab);
    setJump(h.row ?? null);
  };
  const key = (e: KeyboardEvent) => {
    if (matchesShortcut(e, primaryChord("KeyF"))) {
      e.preventDefault();
      input.focus();
      input.select();
    }
  };
  onMount(() => window.addEventListener("keydown", key));
  onCleanup(() => window.removeEventListener("keydown", key));
  return (
    <aside class="sidebar settings-side">
      <div class="sb-top" data-tauri-drag-region />
      <div class="sb-scroll">
        <button class="sb-row sb-main settings-back" onClick={props.onBack} title={`${t("앱으로 돌아가기")} (Esc)`}>
          <Icon name="back" size={16} />
          <span class="sb-title">{t("앱으로 돌아가기")}</span>
        </button>
        <label class="set-find">
          <Icon name="search" size={14} />
          <input
            ref={input}
            placeholder={t("설정 검색")}
            aria-label={t("설정 검색")}
            value={q()}
            data-shortcuts="local"
            onInput={(e) => setQ(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                q() ? setQ("") : input.blur();
              } else if (e.key === "Enter" && hits()[0]) go(hits()[0]);
            }}
          />
          <Show when={!q()}><kbd>{chordLabel(primaryChord("KeyF"))}</kbd></Show>
        </label>
        <Show when={sharingDevices().length}>
          <label class="set-device">
            <Icon name="monitor" size={14} />
            <select class="select" aria-label={t("기기")} value={farNow() ?? ""} onChange={(e) => setSettingsOf(e.currentTarget.value || undefined)}>
              <option value="">{t("이 기기")}</option>
              <For each={sharingDevices()}>{(h) => <option value={h}>{hostName(h)}</option>}</For>
            </select>
          </label>
        </Show>
        <Show
          when={q().trim()}
          fallback={
            <div class="settings-side-list">
              <For each={SETTINGS_TABS.filter((x) => !x.home && tabShown(x.id))}>
                {(tab) => (
                  <button class="sb-row sb-main set-nav" classList={{ on: homeOf(settingsTab()) === tab.id, first: tab.first }} onClick={() => openTab(tab.id)}>
                    <Show when={tab.id === "agent"} fallback={<Icon name={tab.icon} size={16} />}><AgentFace size={18} /></Show>
                    <span class="sb-title">{tabName(tab)}</span>
                  </button>
                )}
              </For>
            </div>
          }
        >
          <div class="settings-side-list set-hits">
            <For each={hits()} fallback={<div class="set-nav-none">{t("찾는 설정이 없어요")}</div>}>
              {(h, i) => (
                <button class="sb-row sb-main set-hit" classList={{ first: i() === 0 }} onClick={() => go(h)}>
                  <Icon name={tabOf(h.tab).icon} size={16} />
                  <span class="set-hit-text">
                    <span class="sb-title">{h.label}</span>
                    <Show when={h.row}><span class="set-hit-tab">{tabName(tabOf(h.tab))}</span></Show>
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </aside>
  );
}

export function SettingsPage(props: { onBack: () => void }) {
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !viewKey(e) || !noModifiers(e)) return;
    e.preventDefault();
    props.onBack();
  };
  onMount(() => window.addEventListener("keydown", key, true));
  onCleanup(() => window.removeEventListener("keydown", key, true));
  let body!: HTMLDivElement;
  createEffect(on(askedTab, (tab) => tab === "tools" && setJump(t("macOS 권한"))));
  createEffect(on(jump, (row) => {
    if (!row) return;
    setTimeout(() => {
      setJump(null);
      if (settingsTab() === "agent" && row === t("봇 토큰") && !body.querySelector('input[type="password"]')) {
        body.querySelector<HTMLButtonElement>(".ag-expand[aria-expanded=false]")?.click();
      }
      if (settingsTab() === "agent" && [t("실시간 카메라"), t("필요할 때 이미지 공유"), t("음성으로 컴퓨터 조작")].includes(row)) {
        body.querySelector<HTMLButtonElement>(".call-disclosure[aria-expanded=false]")?.click();
      }
      const el = [...body.querySelectorAll<HTMLElement>("[data-set]")].find((x) => x.dataset.set!.startsWith(row));
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.classList.remove("found");
      void el.offsetWidth;
      el.classList.add("found");
      setTimeout(() => el.classList.remove("found"), 1800);
    }, 120);
  }));
  return (
    <div class="settings settings-page">
      <div class="head" data-tauri-drag-region />
      <div class="settings-body" ref={(el) => ((body = el), scrollKept(() => `settings/${settingsTab()}`)(el))}>
        <div class="settings-inner">
          <Switch>
            <Match when={settingsTab() === "general"}>
              <Show when={farNow()} keyed fallback={<General />}>{(h) => <General host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "shortcuts"}>
              <Show when={farNow()} keyed fallback={<Shortcuts />}>{(h) => <FarShortcuts host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "remote"}>
              <Show when={farNow()} keyed fallback={<RemoteSettings />}>{(h) => <FarRemote host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "accounts"}>
              <Show when={farNow()} keyed fallback={<Accounts />}>{(h) => <FarAccounts host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "import"}>
              <Show when={farNow()} keyed fallback={<Import />}>{(h) => <FarImport host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "agent-tools"}>
              <Show when={farNow()} keyed fallback={<ToolsTab />}>{(h) => <FarTools host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "secrets"}>
              <Show when={farNow()} keyed fallback={<SecretsSettings />}>{(h) => <FarSecretsPage host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "services"}>
              <Show when={farNow()} keyed fallback={<ServicesSettings />}>{(h) => <FarServices host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "routines"}>
              <Show when={farNow()} keyed fallback={<RoutinesSettings />}>{(h) => <FarRoutines host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "agent"}><AgentPage /></Match>
            <Match when={settingsTab() === "lab"}>
              <Show when={farNow()} keyed fallback={<LabSettings />}>{(h) => <FarLab host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "skills"}>
              <Show when={farNow()} keyed fallback={<SkillsTab />}>{(h) => <FarSkills host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "hooks"}>
              <Show when={farNow()} keyed fallback={<HooksTab />}>{(h) => <FarHooks host={h} />}</Show>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
}

export { LoginSheet };
