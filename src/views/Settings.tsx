// Settings: general, accounts, import from other tools, skills, tools.
import { effortFor, setModelEffort } from "../engine/models";
import { ring } from "../engine/sound";
import { SETTINGS, type SharedSetting } from "../engine/appSettings";
import { farSettings, setFarSetting } from "../state/shared";
import { setZoom, zoom, ZOOMS } from "../state/zoom";
import { accountName } from "../ui/AccountPicker";
import { binding, chordLabel, defaultChord, shortcutHint, isShortcutId, matchesShortcut, modifierHold, noModifiers, onWindows, overrides, primaryChord, shortcuts, viewKey, type Overrides, type Shortcut, type ShortcutId } from "../lib/shortcuts";
import { assign, changed, chordOf, conflictOf, modifierOnly, moveTo, refusal, reset } from "../lib/keybindings";
import { appCommands } from "../state/commands";
import { createEffect, createMemo, createResource, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { deviceSpaces, setState, state, updateAccount } from "../state/store";
import { mirror } from "../state/mirror";
import { scrollKept } from "../state/viewState";
import { hostName } from "../engine/hosts";
import { ModelPicker, PERMISSIONS } from "../ui/ModelPicker";
import { openTask, setView, type SettingsTab, toast, view } from "../state/ui";
import { macs } from "../ui/MacBar";
import { allSessions, continueSession, importFrom, scan, scanning, sources } from "../engine/importer";
import { engine, tilde } from "../engine/rpc";
import { checksDir, command, loadLocalChecks, localChecks, setCheckOff } from "../engine/localChecks";
import { componentNote, componentOf } from "../engine/components";
import { androidSdkStatus, onAndroidSdk, openNotices, revealPath, toolStatus } from "../lib/native";
import { FarRemote, RemoteSettings } from "./RemoteSettings";
import { Accounts, FarAccounts, FolderWalk } from "./AccountsPage";
import { FarPets, PetSettings } from "./PetSettings";
import { AgentPage } from "./FarAgentSettings";
import { FarGroups, FarSettingsPage } from "./FarSettingsPage";
import { farData, FarLoaded } from "./farData";
import type { FarGeneral } from "../engine/generalPage";
import { ReviewSettings } from "./ReviewSettings";
import { askPermission } from "../lib/permissions";
import { ago, agoIn } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { thisComputer } from "../ui/ComputerPicker";
import { t } from "../i18n";
import { canTrack, track } from "../lib/telemetry";
import { LoginSheet } from "./Login";
import { keyText as keyTextOf, SHORTCUT_EXTRAS } from "./ShortcutSheet";
import { FarSkills, SkillsTab } from "./SkillsTab";
import { FarTools, ToolsTab } from "./Tools";
import { RoutinesSettings } from "./Routines";
import { FarRoutines } from "./FarRoutines";
import { FarSecretsPage, SecretsSettings } from "./SecretsSettings";
import { FarServices, ServicesSettings } from "./ServicesSettings";
import { FarHooks, HooksTab } from "./Hooks";
import { appName } from "../lib/brand";
import { getVersion } from "@tauri-apps/api/app";
import { available, checkedAt, checkUpdate, freshen, installNow, jobsWorking, restartQueued, restartWhenIdle, updateProgress, updateReady, updateStatus } from "../engine/update";
import { setNotesFor } from "../engine/releaseNotes";
import { version as appVersion } from "../../package.json";
import { isBeta } from "../lib/beta";
import appIcon from "../../src-tauri/icons/128x128@2x.png";

/** a workspace folder as shown: "~" is the home folder */


export function Switch_(props: { on: boolean; set: (on: boolean) => void; label?: string }) {
  return <button class="switch" classList={{ on: props.on }} role="switch" aria-checked={props.on} aria-label={props.label} onClick={() => props.set(!props.on)}><i /></button>;
}

/** One setting: its name, its control at the right (`desc` shows on hover). */
export function Row(props: { title: string; desc?: string; children?: any }) {
  // the name alone: what it does is on hover, not a line under every setting
  return (
    <div class="set-row" data-set={props.title}>
      <div class="set-label" title={props.desc || undefined}>
        <b>{props.title}</b>
      </div>
      <div class="set-value">{props.children}</div>
    </div>
  );
}

/** A tab's head: its icon on a soft tile, its name, and its one action (what the tab is for is left to search). */
export function PageHead(props: { tab: SettingsTab; children?: any }) {
  const tab = () => SETTINGS_TABS.find((x) => x.id === props.tab)!;
  return (
    <header class="set-page-head">
      <span class="set-page-icon"><Icon name={tab().icon} size={18} /></span>
      <div class="set-page-text">
        <h2>{t(tab().label)}</h2>
      </div>
      <Show when={props.children}><div class="set-page-act">{props.children}</div></Show>
    </header>
  );
}

/** Nothing here yet: what would be here, and the one thing to do about it. */
export function EmptyState(props: { icon: string; title: string; desc?: string; children?: any }) {
  return (
    <div class="set-empty">
      <span class="set-empty-icon"><Icon name={props.icon} size={18} /></span>
      <b>{props.title}</b>
      <Show when={props.desc}><p>{props.desc}</p></Show>
      <Show when={props.children}><div class="set-empty-act">{props.children}</div></Show>
    </div>
  );
}

/** 테마 as three small windows to pick from */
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

/** A group's title, with its one action (add, rescan) at the right. */
export function GroupTitle(props: { title: string; children?: any }) {
  return (
    <div class="set-group-title">
      <span>{props.title}</span>
      <span class="spacer" />
      {props.children}
    </div>
  );
}

/**
 * The checks that hold the user's own ways in a project, kept on this Mac only (engine/localChecks.ts):
 * what each holds, where and its command (on hover); one can be turned off.
 */
function LocalChecks() {
  onMount(() => void loadLocalChecks());
  return (
    <>
      <GroupTitle title={t("자동 검사")}>
        <button class="btn sm ghost" title={tilde(checksDir())} onClick={() => void revealPath(checksDir())}>
          <Icon name="folder" size={14} />
          {t("폴더 열기")}
        </button>
      </GroupTitle>
      <div class="set-group">
        <Show when={localChecks().length} fallback={<div class="set-row"><span class="set-note">{t("내 컴퓨터에만 두는 자동 검사가 아직 없어요")}</span></div>}>
          <For each={localChecks()}>
            {(c) => (
              <Row title={c.rule} desc={`${tilde(c.project)} · ${command(c)}`}>
                <Switch_ label={c.rule} on={!c.off} set={(v) => void setCheckOff(c, !v).catch(() => toast(t("검사 설정을 바꾸지 못했어요"), "bad"))} />
              </Row>
            )}
          </For>
        </Show>
      </div>
    </>
  );
}

/** the accounts a default model is set for: signed in, the current workspace's first */
const modelAccounts = () =>
  state.accounts.filter((a) => a.providers.length > 0).sort((x, y) => Number(y.space === state.space) - Number(x.space === state.space));

/** the device whose settings the settings pages show: this one (undefined) or a connected one that shares them */
const [settingsOf, setSettingsOf] = createSignal<string>();
export { setSettingsOf };
/** the device picked among `devices` a page offers, if it is one of them (else this device) */
export const farPicked = (devices: string[]) => {
  const h = settingsOf();
  return h && devices.includes(h) ? h : undefined;
};
/** the connected devices that share their settings */
export const sharingDevices = () => Object.keys(mirror.hosts).filter((h) => mirror.hosts[h].status === "ok" && !!mirror.hosts[h].settings);
/** the device every settings page shows now */
const farNow = () => farPicked(sharingDevices());

// ───────────────── general
function General(props: { host?: string }) {
  // this device's settings, or the picked device's (changed there)
  const far = () => props.host;
  // the rows the shared settings don't carry: read there (engine/generalPage.ts)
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
  // a quiet "저장됨" for a moment after the instructions change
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
        <Row title={t("화면 크기")} desc={t("{a} 크게 · {b} 작게", { a: shortcutHint("zoomIn"), b: shortcutHint("zoomOut") })}>
          <div class="seg">
            <For each={ZOOMS}>
              {(z) => (
                <button
                  classList={{ on: Math.abs((far() ? (ex()?.zoom ?? 1) : zoom()) - z) < 0.001 }}
                  onClick={() => (extra ? (extra.show((v) => ({ ...v, zoom: z })), void extra.write({ op: "zoom", z })) : setZoom(z))}
                >
                  {`${Math.round(z * 100)}%`}
                </button>
              )}
            </For>
          </div>
        </Row>
        </Show>
        <Row title={t("언어")}>
          <div class="seg">
            <For each={[["system", "시스템"], ["ko", "한국어"], ["en", "English"]] as const}>
              {([v, l]) => <button classList={{ on: cfg("language") === v }} onClick={() => setCfg("language", v)}>{v === "system" ? t(l) : l}</button>}
            </For>
          </div>
        </Row>
        {/* web links: the panel's browser (signed in once, shared with the jobs) or the Mac's own */}
        <Row title={t("링크 열기")} desc={onWindows() ? t("Ctrl 클릭하면 기본 브라우저에서 열려요") : t("⌘ 클릭하면 기본 브라우저에서 열려요")}>
          <div class="seg">
            <button classList={{ on: cfg("links") === "inside" }} onClick={() => setCfg("links", "inside")}>{t("{name} 안에서", { name: appName() })}</button>
            <button classList={{ on: cfg("links") === "outside" }} onClick={() => setCfg("links", "outside")}>{t("기본 브라우저")}</button>
          </div>
        </Row>
      </div>

      {/* what every new task starts with: the same model and permission the composer shows (one store) */}
      <GroupTitle title={t("새 작업")} />
      <div class="set-group">
        <For each={far() ? [] : modelAccounts()}>
          {(a) => (
            <Row title={modelAccounts().length > 1 ? `${t("기본 모델")} · ${accountName(a, true)}` : t("기본 모델")}>
              <ModelPicker
                accountId={a.id}
                model={a.model ?? ""}
                thinking={effortFor(a.id) || ""}
                effortOf={(m) => effortFor(a.id, m) || ""}
                onChange={(m, e) => updateAccount(a.id, (x) => setModelEffort(x, m, e))}
              />
            </Row>
          )}
        </For>
        <For each={ex()?.models ?? []}>
          {(a) => (
            <Row title={(ex()?.models.length ?? 0) > 1 ? `${t("기본 모델")} · ${a.label}` : t("기본 모델")}>
              <ModelPicker
                accountId={a.id}
                remote={a.remote}
                model={a.model}
                thinking={a.thinking}
                effortOf={(m) => a.efforts[m] ?? ""}
                onChange={(m, e) => void extra!.write({ op: "model", id: a.id, model: m, effort: e })}
              />
            </Row>
          )}
        </For>
        <Row title={t("기본 권한")} desc={t(PERMISSIONS.find((p) => p.id === cfg("permission"))?.desc ?? "")}>
          <div class="seg">
            <For each={PERMISSIONS}>
              {(p) => <button classList={{ on: cfg("permission") === p.id }} title={t(p.desc)} onClick={() => setCfg("permission", p.id)}>{t(p.label)}</button>}
            </For>
          </div>
        </Row>
      </div>

      {/* how jobs work, by what it is about; a switch few change (PR review follow-up) is off the page:
          main switches it when asked (ondra_settings) */}
      <GroupTitle title={t("작업 폴더와 GitHub")} />
      <div class="set-group">
        <Row title={t("작업마다 새 워크트리")} desc={t("작업끼리 파일이 섞이지 않게 따로 폴더를 만들어요")}>
          <Switch_ label={t("작업마다 새 워크트리")} on={cfg<boolean>("isolate")} set={(v) => setCfg("isolate", v)} />
        </Row>
        <Row title={t("GitHub 푸시·PR 허용")} desc={t("끄면 읽기만 해요")}>
          <Switch_ label={t("GitHub 푸시·PR 허용")} on={cfg<boolean>("githubWrite")} set={(v) => setCfg("githubWrite", v)} />
        </Row>
        <Row title={t("확인된 버그 수정은 바로 병합")} desc={t("화면이 바뀌지 않는 버그·성능 수정은 다 확인되면 묻지 않고 병합해요. 메모리에 다르게 적혀 있으면 그걸 따라요")}>
          <Switch_ label={t("확인된 버그 수정은 바로 병합")} on={cfg<boolean>("autoMergeFixes")} set={(v) => setCfg("autoMergeFixes", v)} />
        </Row>
      </div>

      <GroupTitle title={t("확인과 메모리")} />
      <div class="set-group">
        <Row title={t("끝내기 전에 앱 직접 실행해 보기")} desc={t("앱을 바꾼 작업은 실제로 실행해서 써 보고 끝내요")}>
          <Switch_ label={t("끝내기 전에 앱 직접 실행해 보기")} on={cfg<boolean>("appCheck")} set={(v) => setCfg("appCheck", v)} />
        </Row>
        <Row title={t("메모리 자동 저장")} desc={t("작업에서 알게 된 것을 기억에 남겨요")}>
          <Switch_ label={t("메모리 자동 저장")} on={cfg<boolean>("learn")} set={(v) => setCfg("learn", v)} />
        </Row>
        <Row title={t("두 번 말한 규칙은 자동 검사로")} desc={t("프로젝트 규칙을 두 번 말하면, 작업이 린트·테스트 같은 자동 검사로 만들어요")}>
          <Switch_ label={t("두 번 말한 규칙은 자동 검사로")} on={cfg<boolean>("ruleChecks")} set={(v) => setCfg("ruleChecks", v)} />
        </Row>
        <Row title={t("스킬 고치기 제안")} desc={t("스킬을 쓴 작업이 잘 안 풀리면 스킬을 어떻게 고칠지 제안해요")}>
          <Switch_ label={t("스킬 고치기 제안")} on={cfg<boolean>("skillReflect")} set={(v) => setCfg("skillReflect", v)} />
        </Row>
      </div>

      <GroupTitle title={t("알림과 미리보기")} />
      <div class="set-group">
        <Row title={t("작업 브라우저 작게 띄우기")} desc={t("작업이 브라우저를 쓰면 구석에 작게 띄워요")}>
          <Switch_ label={t("작업 브라우저 작게 띄우기")} on={cfg<boolean>("browserPip")} set={(v) => setCfg("browserPip", v)} />
        </Row>
        <Row title={t("알림 소리")} desc={t("작업이 끝나거나 답이 필요하면 소리를 내요")}>
          <Switch_ label={t("알림 소리")} on={cfg<boolean>("jobSound")} set={(v) => (setCfg("jobSound", v), v && !far() && ring("done", { test: true }))} />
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
                onInput={(e) => !far() && setCfg("jobSoundVolume", Number(e.currentTarget.value))}
                onChange={(e) => (far() ? setCfg("jobSoundVolume", Number(e.currentTarget.value)) : ring("done", { test: true }))}
              />
              <span class="set-volume-n">{cfg<number>("jobSoundVolume")}%</span>
            </div>
          </Row>
        </Show>
      </div>

      {/* the picked device's own default models, checks and reviewers, as it lists them */}
      <Show when={far()} keyed fallback={<><LocalChecks /><ReviewSettings /></>}>
        {(host) => (
          <Show when={ex()} keyed fallback={<Show when={extra!.older()}><FarGroups host={host} tab="general" /></Show>}>
            {(g) => (
              <>
                <GroupTitle title={t("자동 검사")} />
                <div class="set-group">
                  <Show when={g.checks.length} fallback={<div class="set-row"><span class="set-note">{t("내 컴퓨터에만 두는 자동 검사가 아직 없어요")}</span></div>}>
                    <For each={g.checks}>
                      {(c) => (
                        <Row title={c.rule} desc={`${c.project} · ${c.command}`}>
                          <Switch_ label={c.rule} on={!c.off} set={(v) => void extra!.write({ op: "check", dir: c.dir, on: v })} />
                        </Row>
                      )}
                    </For>
                  </Show>
                </div>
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
          <Row title={t("익명 사용 통계 보내기")} desc={t("무엇을 시켰는지, 파일, 계정은 보내지 않아요")}>
            <Switch_ label={t("익명 사용 통계 보내기")} on={cfg<boolean>("telemetry")} set={(v) => setCfg("telemetry", v)} />
          </Row>
        </div>
      </Show>
      <Show when={!far()}>
      <GroupTitle title={t("정보|about")} />
      <div class="set-group">
        <UpdateRow />
        <Components />
        <Row title={t("오픈소스 라이선스")} desc={t("Ondra는 MIT 라이선스예요. 함께 쓰는 오픈소스의 라이선스를 봐요")}>
          <button class="btn ghost sm" onClick={() => void openNotices().catch((e) => toast(String(e), "bad"))}>{t("보기")}</button>
        </Row>
        {/* counts, versions and model ids only (docs/TELEMETRY.md); never what was asked or a file */}
        <Show when={canTrack}>
          <Row title={t("익명 사용 통계 보내기")} desc={t("무엇을 시켰는지, 파일, 계정은 보내지 않아요")}>
            <Switch_ label={t("익명 사용 통계 보내기")} on={state.settings.telemetry !== false} set={(v) => (v || track("telemetry_off", {}), setState("settings", "telemetry", v))} />
          </Row>
        </Show>
      </div>
      </Show>
    </>
  );
}

/** What Ondra runs with: the agent, the browser, app control, the analyzer. A version when known,
 *  how far its download is while one comes in, 없음 when missing. */
function Components() {
  const [status, { refetch }] = createResource(toolStatus);
  window.addEventListener("focus", refetch);
  onCleanup(() => window.removeEventListener("focus", refetch));
  // a component that just came in: its version shows now
  createEffect(on(() => componentOf("chrome")?.state, (s, was) => s === "ready" && was && was !== "ready" && void refetch()));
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
  // the Android SDK in use; Ondra's own comes in from the device hub (adb, then the emulator)
  const [android, { mutate }] = createResource(() => androidSdkStatus());
  const off = onAndroidSdk(mutate);
  onCleanup(() => void off.then((f) => f()));
  return (
    <>
      <Row title={t("에이전트")}>{part(engine.info.engineVersion, engine.ready, "engine")}</Row>
      <Row title={t("브라우저")}>{part(status()?.browserVersion, !!status()?.browserVersion && status()?.chromeReady, "chrome")}</Row>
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

/** a connected device's version and update, as its 일반 has them; checked and installed there */
function FarUpdateRow(props: { u: FarGeneral["update"]; act: (d: "check" | "install" | "whenIdle") => void }) {
  const u = () => props.u;
  return (
    <div class="set-row two about-row" data-set={t("업데이트 확인")}>
      <img class="about-icon" src={appIcon} alt="" />
      <div class="set-label">
        <b>{`${appName()} ${u().version}${isBeta(u().version) ? ` ${t("베타")}` : ""}`}</b>
        <Show when={u().note}><span class="set-sub">{u().note}</span></Show>
      </div>
      <div class="set-value">
        <button class="btn ghost sm" onClick={() => setNotesFor(u().available ?? u().version)}>{t("릴리스 노트")}</button>
        <Show when={!u().busy}>
          <Show when={u().available} fallback={<button class="btn sm" disabled={u().checking} onClick={() => props.act("check")}>{t("업데이트 확인")}</button>}>
            <Show when={!u().queued} fallback={<button class="btn sm" onClick={() => props.act("install")}>{t("지금 다시 시작")}</button>}>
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
  // outside the app (fixture) the package's own version
  const [version] = createResource(() => getVersion().catch(() => appVersion));
  onMount(freshen);
  const pct = () => { const p = updateProgress(); return p === null || p < 0 ? "" : ` ${p}%`; };
  const note = () => {
    const v = available() ?? "";
    return updateStatus() === "checking" ? t("확인 중")
      : updateProgress() !== null ? t("{v} 받는 중", { v }) + pct()
      : updateStatus() === "installing" ? t("다시 시작하는 중")
      : restartQueued() ? t("작업이 끝나면 다시 시작해요")
      : updateReady() && updateReady() === available() ? t("{v} 준비됨", { v })
      : available() ? t("{v} 있음", { v })
      : checkedAt() ? t("최신 버전")
      : "";
  };
  const busy = () => updateStatus() === "installing";
  return (
    <div class="set-row two about-row" data-set={t("업데이트 확인")}>
      <img class="about-icon" src={appIcon} alt="" />
      <div class="set-label">
        <b>{`${appName()} ${version() ?? appVersion}${isBeta(version() ?? appVersion) ? ` ${t("베타")}` : ""}`}</b>
        <Show when={note()}><span class="set-sub" title={checkedAt() ? ago(checkedAt()) : undefined}>{note()}</span></Show>
      </div>
      <div class="set-value">
      <button class="btn ghost sm" onClick={() => setNotesFor(available() ?? version() ?? "")}>{t("릴리스 노트")}</button>
      <Show when={!busy()}>
        <Show
          when={available()}
          fallback={<button class="btn sm" disabled={updateStatus() === "checking"} onClick={() => void checkUpdate(true)}>{t("업데이트 확인")}</button>}
        >
          {/* a restart cuts the jobs at work: by default it waits for them; queued, it can still go now */}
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

/** One space in a dialog: a new one, or editing an existing one. */
export { openAddAccount, removeAccount, renameAccount, renameSpace } from "./AccountsPage";

// ───────────────── import
/** "지침 3 · 스킬 2" / "3 instructions · 2 skills": the non-zero counts */
function counts(c: { rules?: number; skills?: number; memories?: number; sessions?: number }): string {
  const parts: [number | undefined, string][] = [[c.rules, "지침 {n}"], [c.skills, "스킬 {n}"], [c.memories, "메모리 {n}"], [c.sessions, "세션 {n}"]];
  return parts.filter(([n]) => n).map(([n, k]) => t(k, { n: n! })).join(" · ");
}
/** what the 가져오기 page reads and does: this device's other tools, or a connected device's (FarImport) */
export interface ImportView {
  sources: () => { id: string; name: string; found: boolean; loggedIn?: boolean; n: { rules: number; skills: number; memories: number; sessions: number } }[];
  scanning: () => boolean;
  scan: () => void;
  run: (pick: { rules: boolean; skills: boolean; memories: boolean }) => Promise<{ rules: number; skills: number; memories: number }>;
  sessions: () => { path: string; title: string; cwd: string; updatedAt: number; messages: number; sourceName: string; done: boolean }[];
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

/** Settings › 가져오기 of a connected device: what its other tools have, taken in there */
function FarImport(props: { host: string }) {
  const far = farData<{ sources: ReturnType<ImportView["sources"]>; sessions: ReturnType<ImportView["sessions"]>; scanning: boolean }>(props.host, "import");
  const [scanningHere, setScanning] = createSignal(false);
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
    sessions: () => far.data()?.sessions ?? [],
    pickUp: async (path) => {
      await far.ask({ op: "pickUp", path });
      toast(t("{name}에서 이어받았어요", { name: hostName(props.host) }));
      void far.load();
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
            <EmptyState icon="download" title={src.scanning() ? t("찾는 중") : t("가져올 게 아직 없어요")} desc={t("다른 AI 도구에서 쓰던 지침·스킬·세션을 찾으면 여기에 보여요")}>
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
        <Show when={src.sessions().length}>
          <label class="set-search">
            <Icon name="search" size={14} />
            <input placeholder={t("세션 검색")} value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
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

// ───────────────── permissions (macOS): what the agent may do lives in 일반 › 에이전트
function Permissions() {
  const [status, { refetch }] = createResource(toolStatus);
  const timer = setInterval(() => !document.hidden && refetch(), 3000);
  onCleanup(() => clearInterval(timer));
  return <PermissionsPage status={() => status()} ask={(k) => void askPermission(k)} />;
}

/** macOS 권한 of a connected Mac: asked there (its System Settings opens there, for someone at it) */
function FarPermissions(props: { host: string }) {
  const far = farData<{ mac: boolean; accessibility?: boolean; screenRecording?: boolean }>(props.host, "tools");
  const timer = setInterval(() => !document.hidden && void far.load(), 3000);
  onCleanup(() => clearInterval(timer));
  return (
    <FarLoaded host={props.host} tab="tools" ready={!!far.data()} older={far.older()}>
      <Show when={far.data()?.mac} fallback={<><PageHead tab="tools" /><div class="set-group"><div class="empty-line">{t("이 기기에는 macOS 권한이 없어요")}</div></div></>}>
        <PermissionsPage
          status={() => far.data()}
          ask={(k) => void far.write({ op: "ask", kind: k }).then((ok) => ok && toast(t("{name}에서 허용해 주세요", { name: hostName(props.host) })))}
          note={t("macOS 권한은 그 Mac 앞에서 허용해야 해요")}
        />
      </Show>
    </FarLoaded>
  );
}

function PermissionsPage(props: { status: () => { accessibility?: boolean; screenRecording?: boolean } | undefined; ask: (kind: "accessibility" | "screen") => void; note?: string }) {
  const perm = (granted: boolean | undefined, ask: () => void) => (
    <Show when={granted} fallback={<><span class="pill warn">{t("허용 필요")}</span><button class="btn sm" onClick={ask}>{t("허용")}</button></>}>
      <span class="pill ok">{t("허용됨")}</span>
    </Show>
  );
  return (
    <>
      <PageHead tab="tools" />
      <Show when={props.note}><p class="set-note">{props.note}</p></Show>
      <div class="set-group">
        <Row title={t("손쉬운 사용")} desc={t("작업이 다른 앱을 누르고 입력하려면 필요해요")}>
          {perm(props.status()?.accessibility, () => props.ask("accessibility"))}
        </Row>
        <Row title={t("화면 기록")} desc={t("작업이 앱 화면을 보려면 필요해요")}>
          {perm(props.status()?.screenRecording, () => props.ask("screen"))}
        </Row>
      </div>
    </>
  );
}

// ───────────────── shortcuts
interface KeyRow { id: ShortcutId; label: string; section: string; note?: string }

/**
 * Every key the app has, in the palette's section order, each one rebindable: the commands,
 * the keys that aren't commands (hints, quick input, quit) and ⌘1–9 by place in the sidebar.
 */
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
    // a workspace's command is bound by its place: the nine rows stand for them
    if (c.id.startsWith("sp-")) {
      if (!placed) rows.push(...places());
      placed = true;
    } else if (isShortcutId(c.id)) rows.push({ id: c.id, label: c.label, section: c.section });
  }
  if (!placed) rows.push(...places());
  if (!macsPlaced) rows.push(...macRows());
  // an id the table has but no row lists yet still gets one
  for (const id of Object.keys(shortcuts) as ShortcutId[]) if (!rows.some((r) => r.id === id)) rows.push({ id, label: id, section: t("기타") });
  return rows;
}

// while a chip records, the native side lets go of its keys (⌥Space, ⌘Q, ⌘W) so the page gets them (App.tsx)
const [recording, setRecording] = createSignal(false);
export { recording as recordingKeys };

export const writeBindings = (next: Record<string, string>) => setState("settings", { keybindings: next });
const mods = (e: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) =>
  chordLabel({ code: "", meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });

const modCount = (s: Shortcut) => [s.meta, s.ctrl, s.alt, s.shift].filter(Boolean).length;

type KeyNote = { id: string; text: string; chord?: Shortcut; other?: ShortcutId };

/** what the 단축키 page reads and writes: this device's keys, or a connected device's (FarShortcuts) */
interface KeySource { rows: () => KeyRow[]; o: () => Overrides; write: (next: Record<string, string>) => void }

function Shortcuts() {
  return <ShortcutsPage src={{ rows: keyRows, o: overrides, write: writeBindings }} />;
}

/** Settings › 단축키 of a connected device: its keys on this same page, written there */
function FarShortcuts(props: { host: string }) {
  const far = farData<{ rows: KeyRow[]; o: Record<string, string> }>(props.host, "shortcuts");
  const src: KeySource = {
    rows: () => far.data()?.rows ?? [],
    o: () => far.data()?.o ?? {},
    write: (next) => {
      far.show((v) => ({ ...v, o: next }));
      void far.write(next);
    },
  };
  return (
    <FarLoaded host={props.host} tab="shortcuts" ready={!!far.data()} older={far.older()}>
      <ShortcutsPage src={src} far />
    </FarLoaded>
  );
}

function ShortcutsPage(props: { src: KeySource; far?: boolean }) {
  const src = props.src;
  const overrides = () => src.o();
  const writeBindings = (next: Record<string, string>) => src.write(next);
  /** a row's keys as that device has them */
  const keyText = (id: ShortcutId, chord?: Shortcut) => {
    const b = chord ?? binding(id, overrides());
    return b ? keyTextOf(id, b) : "";
  };
  const [q, setQ] = createSignal("");
  const [rec, setRec] = createSignal<string | null>(null);
  const [held, setHeld] = createSignal("");
  const [note, setNote] = createSignal<KeyNote | null>(null);
  // a hold of modifiers alone (hints): the most held at once, kept until they are all let go
  let peak: Shortcut | null = null;
  const rows = createMemo(() => src.rows());
  // keys this device's own would take while one records: only for its own page
  createEffect(() => !props.far && setRecording(rec() !== null));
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
    // WebKit doesn't focus a button on click: the keys must reach the chip
    chip(id)?.focus();
  };
  const done = (id: string, next: Record<string, string>) => {
    writeBindings(next);
    stop();
    setNote(null);
    queueMicrotask(() => chip(id)?.focus());
  };
  /** the chord for `id`: refused, taken (바꾸기 offered), or set */
  const take = (id: ShortcutId, chord: Shortcut) => {
    const why = refusal(chord, id);
    if (why) return void setNote({ id, text: `${chordLabel(chord)} · ${t(why)}` });
    const other = conflictOf(chord, id, overrides());
    if (!other) return done(id, assign(overrides(), id, chord));
    const label = rows().find((r) => r.id === other)?.label ?? other;
    stop();
    setNote({ id, chord, other, text: `${chordLabel(chord)} · ${t("{name}에 쓰고 있어요", { name: label })}` });
    queueMicrotask(() => document.querySelector<HTMLElement>(".kb-note .btn")?.focus());
  };
  const onKey = (e: KeyboardEvent, id: ShortcutId) => {
    if (rec() !== id) return;
    // bare Tab leaves the row as it would anywhere
    if (e.code === "Tab" && noModifiers(e)) return stop();
    e.preventDefault();
    e.stopPropagation();
    if (modifierOnly(e.code)) {
      const now = chordOf({ code: "", metaKey: e.metaKey, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey });
      if (!peak || modCount(now) >= modCount(peak)) peak = now;
      return void setHeld(mods(e));
    }
    peak = null;
    if (noModifiers(e) && e.code === "Escape") return (stop(), setNote(null));
    if (noModifiers(e) && (e.code === "Backspace" || e.code === "Delete")) return done(id, assign(overrides(), id, null));
    take(id, chordOf(e));
  };
  const onKeyUp = (e: KeyboardEvent, id: ShortcutId) => {
    if (rec() !== id || !modifierOnly(e.code)) return;
    setHeld(mods(e));
    // modifiers let go with no key between: a hold, for the row that is one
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
      <For each={shown()} fallback={<div class="set-group"><div class="empty-line">{t("결과 없음")}</div></div>}>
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
                          <button class="btn ghost sm kb-reset" title={`${t("기본값으로")} (${keyText(r.id, defaultChord(r.id))})`} aria-label={t("{name} 기본값으로", { name: r.label })} onClick={() => done(r.id, reset(overrides(), r.id))}>
                            {t("기본값")}
                          </button>
                        </Show>
                        <button
                          id={`kb-${r.id}`}
                          class="kb-chip"
                          classList={{ rec: rec() === r.id, none: !binding(r.id, overrides()), changed: changed(overrides(), r.id) }}
                          data-shortcuts={rec() === r.id ? "local" : undefined}
                          title={rec() === r.id ? undefined : t("눌러서 바꾸기")}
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
                            <button class="btn sm" onClick={() => done(r.id, moveTo(overrides(), r.id, n().chord!))}>{t("바꾸기")}</button>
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

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: string; desc: string; group: string }[] = [
  { id: "general", label: "일반", icon: "gear", desc: "화면, 새 작업, 작업 방식을 정해요", group: "" },
  { id: "accounts", label: "계정과 워크스페이스", icon: "key", desc: "워크스페이스마다 쓸 AI 계정과 모델을 연결해요", group: "" },
  { id: "remote", label: "연결", icon: "monitor", desc: "기기를 연결해 서로의 프로젝트를 써요. 오가는 내용은 끝까지 암호화돼요.", group: "" },
  { id: "agent", label: "에이전트", icon: "message", desc: "디스코드에서 내 말로 일을 받고, 다른 사람과는 대화해요", group: "" },
  { id: "pet", label: "펫", icon: "pet", desc: "화면을 돌아다니며 작업 소식을 알려 주는 펫을 고르고 만들어요", group: "" },
  { id: "agent-tools", label: "도구", icon: "tools", desc: "작업이 쓸 수 있는 도구를 켜고 꺼요", group: "에이전트|group" },
  { id: "services", label: "서비스", icon: "link", desc: "Gmail·Slack·Notion 같은 서비스를 워크스페이스마다 연결해요", group: "에이전트|group" },
  { id: "skills", label: "스킬", icon: "skill", desc: "작업이 필요할 때 꺼내 쓰는 방법 모음이에요", group: "에이전트|group" },
  { id: "hooks", label: "훅", icon: "bolt", desc: "작업 중 정해진 때에 내 명령을 실행해요", group: "에이전트|group" },
  { id: "routines", label: "루틴", icon: "repeat", desc: "정해진 시간에 알려 주거나, 시간이나 GitHub 일에 맞춰 작업을 시작해요", group: "에이전트|group" },
  { id: "secrets", label: "시크릿", icon: "lock", desc: "API 키와 비밀번호를 작업이 쓰되, 에이전트는 값을 보지 못하게 해요", group: "에이전트|group" },
  { id: "tools", label: "macOS 권한", icon: "shield", desc: "작업이 화면을 보고 앱을 다루려면 필요해요", group: "이 Mac" },
  { id: "import", label: "가져오기", icon: "download", desc: "다른 AI 도구에서 쓰던 지침·스킬·세션을 가져와요", group: "이 Mac" },
  { id: "shortcuts", label: "단축키", icon: "keyboard", desc: "키를 눌러 바로 바꿔요", group: "이 Mac" },
];

/** Settings the search finds without the tab open: the tab, and the row's name as its Row shows it. */
const FINDABLE: [SettingsTab, string][] = [
  ["general", "테마"], ["general", "화면 크기"], ["general", "언어"], ["general", "링크 열기"],
  ["general", "기본 모델"], ["general", "기본 권한"],
  ["general", "작업마다 새 워크트리"], ["general", "GitHub 푸시·PR 허용"], ["general", "확인된 버그 수정은 바로 병합"], ["general", "끝내기 전에 앱 직접 실행해 보기"],
  ["general", "메모리 자동 저장"], ["general", "두 번 말한 규칙은 자동 검사로"], ["general", "스킬 고치기 제안"],
  ["general", "작업 브라우저 작게 띄우기"], ["general", "알림 소리"], ["general", "소리 크기"], ["general", "공통 지침"], ["general", "업데이트 확인"],
  ["general", "익명 사용 통계 보내기"],
  ["pet", "화면에 펫 띄우기"], ["pet", "펫 고르기"], ["pet", "펫 크기"], ["pet", "새 펫 만들기"],
  ["tools", "손쉬운 사용"], ["tools", "화면 기록"],
  ["agent", "디스코드에서 쓰기"], ["agent", "봇 토큰"], ["agent", "말투와 성격"],
  ["remote", "기기 추가"], ["remote", "잠자기 방지"],
];

/** a row asked for from the search: the tab opens, then the row is brought into view and lit */
const [jump, setJump] = createSignal<string | null>(null);

const settingsTab = () => {
  const v = view();
  return (v.name === "settings" && v.tab) || "general";
};

/** Settings take the whole window. The sidebar becomes the list of sections, with a search on top. */
export function SettingsNav(props: { onBack: () => void }) {
  const [q, setQ] = createSignal("");
  let input!: HTMLInputElement;
  const tabOf = (id: SettingsTab) => SETTINGS_TABS.find((x) => x.id === id)!;
  type Hit = { tab: SettingsTab; label: string; row?: string };
  const hits = createMemo((): Hit[] => {
    const query = q().trim().toLowerCase();
    if (!query) return [];
    const has = (...s: string[]) => s.some((x) => x.toLowerCase().includes(query));
    const out: Hit[] = SETTINGS_TABS.filter((x) => has(t(x.label), t(x.desc))).map((x) => ({ tab: x.id, label: t(x.label) }));
    for (const [tab, k] of FINDABLE) if (has(t(k))) out.push({ tab, label: t(k), row: t(k) });
    for (const r of keyRows()) if (has(r.label)) out.push({ tab: "shortcuts", label: r.label, row: r.label });
    return out.slice(0, 30);
  });
  const go = (h: Hit) => {
    setView({ name: "settings", tab: h.tab });
    setJump(h.row ?? null);
  };
  // ⌘F finds in Settings
  const key = (e: KeyboardEvent) => {
    if (matchesShortcut(e, primaryChord("KeyF"))) {
      e.preventDefault();
      input.focus();
      input.select();
    }
  };
  onMount(() => window.addEventListener("keydown", key));
  onCleanup(() => window.removeEventListener("keydown", key));
  // macOS permissions mean nothing elsewhere; the group is named for this computer
  // (another device picked: its page says whether it has them)
  const mac = /Macintosh/.test(navigator.userAgent);
  const shown = () => SETTINGS_TABS.filter((x) => mac || farNow() || x.id !== "tools");
  const groups = () => [...new Set(shown().map((x) => x.group))];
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
        {/* whose settings every page shows: this device or a connected one */}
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
              <For each={groups()}>
                {(g) => (
                  <>
                    <Show when={g}><div class="set-nav-group">{g === "이 Mac" ? (farNow() ? hostName(farNow()!) : thisComputer()) : t(g)}</div></Show>
                    <For each={shown().filter((x) => x.group === g)}>
                      {(tab) => (
                        <button class="sb-row sb-main set-nav" classList={{ on: settingsTab() === tab.id }} onClick={() => setView({ name: "settings", tab: tab.id })}>
                          <span class="set-nav-icon"><Icon name={tab.icon} size={14} /></span>
                          <span class="sb-title">{t(tab.label)}</span>
                        </button>
                      )}
                    </For>
                  </>
                )}
              </For>
            </div>
          }
        >
          <div class="settings-side-list set-hits">
            <For each={hits()} fallback={<div class="set-nav-none">{t("찾는 설정이 없어요")}</div>}>
              {(h, i) => (
                <button class="sb-row sb-main set-hit" classList={{ first: i() === 0 }} onClick={() => go(h)}>
                  <span class="set-nav-icon"><Icon name={tabOf(h.tab).icon} size={14} /></span>
                  <span class="set-hit-text">
                    <span class="sb-title">{h.label}</span>
                    <Show when={h.row}><span class="set-hit-tab">{t(tabOf(h.tab).label)}</span></Show>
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

/** the tabs whose page is the same for another device's settings (each reads them through its source) */
const DRAWN_SAME = new Set(["general", "agent", "routines", "hooks", "secrets", "services", "skills", "pet", "agent-tools", "tools", "import", "shortcuts", "remote", "accounts"]);

export function SettingsPage(props: { onBack: () => void }) {
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !viewKey(e) || !noModifiers(e)) return;
    e.preventDefault();
    props.onBack();
  };
  onMount(() => window.addEventListener("keydown", key, true));
  onCleanup(() => window.removeEventListener("keydown", key, true));
  let body!: HTMLDivElement;
  // the page another device's settings show, when it isn't drawn as this device's own: "<device>\n<tab>"
  const farPage = createMemo(() => {
    const h = farNow();
    const tab = settingsTab();
    return h && !DRAWN_SAME.has(tab) ? `${h}\n${tab}` : undefined;
  });
  // each tab opens where it was left, at its top the first time; a row found by the search wins
  // a row found by the search: once its tab is drawn, bring it into view and light it for a moment
  createEffect(on(jump, (row) => {
    if (!row) return;
    setTimeout(() => {
      setJump(null);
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
          {/* another device picked: its page, but 일반 and 에이전트 show it themselves */}
          <Show when={farPage()} keyed fallback={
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
            <Match when={settingsTab() === "pet"}>
              <Show when={farNow()} keyed fallback={<PetSettings />}>{(h) => <FarPets host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "agent"}><AgentPage /></Match>
            <Match when={settingsTab() === "skills"}>
              <Show when={farNow()} keyed fallback={<SkillsTab />}>{(h) => <FarSkills host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "hooks"}>
              <Show when={farNow()} keyed fallback={<HooksTab />}>{(h) => <FarHooks host={h} />}</Show>
            </Match>
            <Match when={settingsTab() === "tools"}>
              <Show when={farNow()} keyed fallback={<Permissions />}>{(h) => <FarPermissions host={h} />}</Show>
            </Match>
          </Switch>
          }>
            {(f) => <FarSettingsPage host={f.split("\n")[0]} tab={f.split("\n")[1] as SettingsTab} />}
          </Show>
        </div>
      </div>
      <FolderWalk />
    </div>
  );
}

export { LoginSheet };
