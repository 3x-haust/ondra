import { nowText } from "../engine/describe";
import { Markdown } from "../ui/Markdown";
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack } from "solid-js";
import { accountById, homeDir, kidsOf, projectById, projectsIn, spaceById, state, taskById } from "../state/store";
import { kept, ofJob, scrollKept } from "../state/viewState";
import { hostAccount } from "../ui/ComputerPicker";
import { mirror, splitSpaceId } from "../state/mirror";
import type { Priority, Task } from "../state/types";
import { animating, BrowserView, matchCorners } from "./Browser";
import { chromeReady } from "./ChromeTools";
import { paintStill, useBrowserStream } from "../ui/browserStream";
import { openLink, openOutside } from "../ui/links";
import { StreamView } from "../ui/StreamView";
import { farBrowserHold } from "../engine/farBrowser";
import { panelGone } from "../ui/shellMotion";
import { view, toast, paletteOpen, sheetsOpen, isMainPlace, panelWide, setPanelWide, activeTab, closePanelTab, newPanelTab, panelShared, setBrowserPage, setBrowserTarget, panelTab, previewPlace, ptabs, setActiveTab, setPanelLeave, setPanelShared, setPanelTab, setPtabs, setTabFits, type PanelTab } from "../state/ui";
import { gitEnv, prOf, setPriority, setTaskAccount, setWeight } from "../engine/tasks";
import { expand, tilde } from "../engine/rpc";
import { browserHold, browserTabAlive, browserTabHide, browserTabShow, chromeDim, chromeSnapshot, gitCommit, gitPr, gitPush, pageSrc, pdfSrc, revealLabel } from "../lib/native";
import { farError, HostCtx, localCopy, onMac, pageSrcOf, pageTooBig, readText, revealOn, srcOf, tooBig } from "../engine/far";
import { ShellPane } from "../ui/ShellPane";
import { hasApp } from "../state/shelf";
import { shellName, type ShellPlace } from "../ui/shells";
import { PanelButton } from "./PaneControls";
import { NewTab, type Tool } from "./NewTab";
import { artifacts, kindOf, loadArtifacts } from "../state/artifacts";
import { Drawing } from "../ui/Drawing";
import { openImage } from "../ui/Lightbox";
import { ago, now, priorityLabel, short } from "../ui/bits";
import { discarded, ended, legTimes, planCount, workedMs } from "../state/progress";
import { Icon } from "../ui/Icon";
import { PlanList } from "../ui/PlanList";
import { anyPop, prettyModel, usePop } from "../ui/ModelPicker";
import { SideChat } from "../ui/Aside";
import { Flow } from "./Flow";
import { DevicePane } from "./Devices";
import { ReversePane } from "./Reverse";
import { usesReverse } from "../engine/reverse";
import { lastPage } from "../engine/lastPage";
import { ChangesPane, DiscardGlyph, FilesPane, PreviewPane } from "../ui/Review";
import { IssuesPane } from "../ui/IssuesPane";
import { PrPane } from "../ui/PrPane";
import { ignoredKey, noModifiers, viewKey, withHint } from "../lib/shortcuts";
import { lang, t as tr } from "../i18n";
import { accountName } from "../ui/AccountPicker";
import { Empty, Seg } from "../ui/kit";

function BranchCard(props: { t: Task }) {
  return <Show when={props.t.worktree}>{(wt) => <BranchCardIn t={props.t} w={wt()} />}</Show>;
}
function BranchCardIn(props: { t: Task; w: NonNullable<Task["worktree"]> }) {
  const w = () => props.w;
  const actionable = () => w().state === "open" && props.t.status !== "running" && props.t.status !== "queued";
  return (
    <Switch>
      <Match when={actionable()}>
        <div class="bc">
          <ShipMenu t={props.t} />
          <span class="bc-branch" title={w().branch}>{w().branch}</span>
          <span class="spacer" />
          <Show when={prOf(props.t)}>
            {(pr) => <button class="btn sm primary" onClick={() => setPanelTab("pr")}>PR #{pr().n}</button>}
          </Show>
        </div>
      </Match>
      <Match when={w().state === "merged"}>
        <div class="bc quiet">
          <Icon name="merge" size={14} />
          <span>{w().into?.startsWith("PR ") ? tr("{pr} 병합됨", { pr: w().into! }) : tr("{into}에 병합됨", { into: w().into ?? "" })}</span>
        </div>
      </Match>
      <Match when={w().state === "discarded"}>
        <div class="bc quiet">
          <DiscardGlyph />
          <span>{tr("변경 버림")}</span>
        </div>
      </Match>
    </Switch>
  );
}

async function makePr(t: Task) {
  const url = await onMac(t.host, "far.pr", [t.id], async () => gitPr(expand(t.cwd), t.title, `${t.ask}\n\n— Ondra`, await gitEnv(t)));
  if (url.startsWith("http")) openLink(url);
  return url;
}
const prDone = (u: string) => (u ? tr("PR을 열었어요 · {url}", { url: u }) : tr("PR을 열었어요"));

function NoPr(props: { t: Task }) {
  const [busy, setBusy] = createSignal(false);
  const branch = () => props.t.worktree?.state === "open";
  const working = () => props.t.status === "running" || props.t.status === "queued";
  return (
    <Empty>
      <span>{tr("PR 없음")}</span>
      <Show when={branch()}>
        <button
          class="btn sm"
          disabled={busy() || working()}
          title={working() ? tr("작업이 끝나면 만들 수 있어요") : props.t.worktree!.branch}
          onClick={async () => {
            setBusy(true);
            try {
              toast(prDone(String((await makePr(props.t)) ?? "")));
            } catch (e) {
              toast(e instanceof Error ? e.message : String(e), "bad");
            } finally {
              setBusy(false);
            }
          }}
        >
          <Icon name="pr" size={14} />
          {busy() ? tr("PR 만드는 중") : tr("PR 만들기")}
        </button>
      </Show>
    </Empty>
  );
}

function ShipMenu(props: { t: Task }) {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal<string | null>(null);
  const cwd = () => expand(props.t.cwd);
  const run = async (label: string, f: () => Promise<string | void>, done: (r: string) => string) => {
    setOpen(false);
    setBusy(label);
    try {
      const r = await f();
      toast(done(String(r ?? "")));
    } catch (e) {
      toast(farError(e), "bad");
    } finally {
      setBusy(null);
    }
  };
  const close = () => setOpen(false);
  window.addEventListener("click", close);
  onCleanup(() => window.removeEventListener("click", close));
  return (
    <div class="ship" onClick={(e) => e.stopPropagation()}>
      <button class="btn sm" disabled={!!busy()} onClick={() => setOpen(!open())}>
        <Icon name="branch" size={13} />
        {busy() ?? "Git"}
        <Icon name="down" size={12} />
      </button>
      <Show when={open()}>
        <div class="menu ship-menu">
          <button onClick={() => void run(tr("커밋 중"), () => onMac(props.t.host, "far.commit", [props.t.id], async () => gitCommit(cwd(), props.t.title, await gitEnv(props.t))), (h) => tr("커밋했어요 · {hash}", { hash: h }))}>
            <Icon name="commit" size={14} class="muted" /><span class="row-title">{tr("커밋")}</span><span class="row-hint">{tr("변경 전체")}</span>
          </button>
          <button onClick={() => void run(tr("푸시 중"), () => onMac(props.t.host, "far.push", [props.t.id], async () => gitPush(cwd(), await gitEnv(props.t))), (b) => tr("{branch} 푸시했어요", { branch: b }))}>
            <Icon name="push" size={14} class="muted" /><span class="row-title">{tr("푸시")}</span><span class="row-hint">origin</span>
          </button>
          <button onClick={() => void run(tr("PR 만드는 중"), () => makePr(props.t), prDone)}>
            <Icon name="pr" size={14} class="muted" /><span class="row-title">{tr("PR 만들기")}</span><span class="row-hint">gh</span>
          </button>
        </div>
      </Show>
    </div>
  );
}

const folderName = (t: Task) => {
  const own = t.project ? projectById(t.project, t.space) : undefined;
  if (own) return own.name;
  const p = homeDir(t);
  const space = t.space;
  const full = tilde(expand(p)).replace(/\/+$/, "");
  if (full === "~" || !full || /^\/(Users|home)\/[^/]+$/.test(full)) return tr("홈");
  const proj = projectsIn(space).find((x) => tilde(expand(x.folder)).replace(/\/+$/, "") === full);
  if (proj) return proj.name;
  const parts = full.split("/");
  const name = parts.pop()!;
  const dir = parts.join("/");
  const parent = dir === "~" || !dir || /^\/(Users|home)\/[^/]+$/.test(dir) ? tr("홈") : parts[parts.length - 1];
  return parent ? `${name} · ${parent}` : name;
};

function accountChoices(t: Task): { id: string; name: string }[] {
  if (!t.host) return state.accounts.filter((a) => a.space === t.space || a.id === t.accountId).map((a) => ({ id: a.id, name: accountName(a) }));
  const all = mirror.hosts[t.host]?.info?.accounts ?? [];
  const own = all.find((a) => a.id === t.accountId);
  const list = all.filter((a) => !own || a.space === own.space);
  return own || !t.accountId ? list : [...list, { id: t.accountId, name: t.accountId }];
}

function Overview(props: { t: Task }) {
  const t = () => props.t;
  return (
    <div class="pane">
      <Switch>
        <Match when={discarded(t())}>
          <div class="now-box">
            <div class="pane-title">{tr("결과")}</div>
            <div class="now-text">{tr("변경 버림")}</div>
            <Show when={t().summary}><div class="now-sub">{t().summary}</div></Show>
          </div>
        </Match>
        <Match when={t().status === "done"}>
          <div class="now-box">
            <div class="pane-title">{tr("결과")}</div>
            <div class="now-text">{t().summary || nowText(t().now)}</div>
          </div>
        </Match>
        <Match when={t().status === "running" && !t().plan.length && nowText(t().now)}>
          <div class="now-box">
            <div class="pane-title">{tr("지금")}</div>
            <div class="now-text">{nowText(t().now)}</div>
          </div>
        </Match>
      </Switch>
      <Show when={t().plan.length}>
        <div>
          <div class="pane-title">{tr("할 일")} <span class="pane-count">{planCount(t().plan).label}</span></div>
          <PlanList t={t()} class="plan-list" />
        </div>
      </Show>
      <Show when={t().legs.length > 1}>
        <div>
          <div class="pane-title">{tr("실행 기록")} <span class="pane-count">{t().legs.length}</span></div>
          <div class="legs">
            <For each={t().legs}>
              {(l, i) => (
                <div class="leg" classList={{ live: !l.endedAt && t().status === "running" }}>
                  <span class="leg-n">{i() + 1}</span>
                  <span class="leg-text">{l.handoff ? l.handoff.did[l.handoff.did.length - 1] ?? l.handoff.next : i() === t().legs.length - 1 && t().status === "running" ? nowText(t().now) : tr("이어서 작업")}</span>
                  <span class="leg-time" title={ago(l.startedAt)}>
                    <Show when={legTimes(t(), now())[i()] >= 1000}>{short(legTimes(t(), now())[i()])}</Show>
                  </span>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
      <div>
        <dl class="kv">
          <dt>{tr("폴더")}</dt>
          <dd>
            <button class="kv-folder" onClick={() => void revealOn(t().host, expand(homeDir(t())))} title={tilde(expand(homeDir(t())))}>{folderName(t())}</button>
          </dd>
          <Show when={t().status !== "done"}>
          <dt>{tr("우선순위")}</dt>
          <dd>
            <Seg value={t().priority} options={([0, 1, 2, 3] as Priority[]).map((p) => [p, tr(priorityLabel[p])] as const)} pick={(p) => setPriority(t().id, p)} />
          </dd>
          <dt>{tr("크기")}</dt>
          <dd>
            <Seg value={t().weight} options={[["light", tr("보통|size")], ["heavy", tr("큼")]]} pick={(w) => setWeight(t().id, w)} />
          </dd>
          </Show>
          <dt>{tr("계정|one")}</dt>
          <dd>
            <select class="select" value={t().accountId} onChange={(e) => setTaskAccount(t().id, e.currentTarget.value)}>
              <For each={accountChoices(t())}>{(a) => <option value={a.id}>{a.name}</option>}</For>
            </select>
            <span class="muted nowrap">{prettyModel(t().model || (t().host ? hostAccount({ host: t().host! }, t().space, t().accountId)?.model : accountById(t().accountId)?.model) || "") || tr("자동")}</span>
          </dd>
          <Show when={t().startedAt && t().status !== "queued"}>
            <dt>{ended(t()) ? tr("걸린 시간") : t().status === "running" || t().status === "waiting" ? tr("진행 시간") : tr("작업 시간")}</dt>
            <dd class="muted">{short(workedMs(t(), now()))}</dd>
          </Show>
          <Show when={t().origin}>
            <dt>{tr("가져온 곳")}</dt>
            <dd class="muted"><span class="path">{tilde(t().origin!.path)}</span></dd>
          </Show>
        </dl>
      </div>
    </div>
  );
}

function BrowserPane(props: { t: Task }) {
  const [native, setNative] = createSignal<boolean | null>(null);
  const [held, setHeld] = createSignal(false);
  const acting = () => {
    if (props.t.status !== "running") return false;
    const es = props.t.entries;
    for (let i = es.length - 1; i >= Math.max(0, es.length - 40); i--) {
      const e = es[i];
      if (e.kind === "tool" && !e.tool.endedAt) return e.tool.kind === "browser";
      if (e.kind === "turn" || e.kind === "text") return false;
    }
    return false;
  };
  let heldFor: [string, string | undefined, string | undefined] | null = null;
  const holdOn = (id: string, space: string | undefined, host: string | undefined, on: boolean) => (host ? farBrowserHold(host, id, on) : browserHold(id, space, on));
  const hold = (want: boolean) => {
    if (!want) return release();
    const at: [string, string | undefined, string | undefined] = [props.t.id, props.t.space, props.t.host];
    void holdOn(...at, true)
      .then((v) => {
        heldFor = v ? at : null;
        setHeld(v);
      })
      .catch(() => {});
  };
  const release = () => {
    if (!heldFor) return;
    const at = heldFor;
    heldFor = null;
    setHeld(false);
    void holdOn(...at, false).catch(() => {});
  };
  createEffect(on(() => props.t.id, release, { defer: true }));
  createEffect(() => (props.t.status === "done" || props.t.status === "failed") && untrack(release));
  onCleanup(release);
  createEffect(() => {
    if (!props.t.host || mirror.hosts[props.t.host]?.status === "ok") return;
    heldFor = null;
    setHeld(false);
  });
  const [still, setStill] = createSignal("");
  const mine = () => chromeReady() && !props.t.host;
  const stream = useBrowserStream(() => (native() === false && !mine() ? props.t : undefined));
  const { frame, url, fit } = stream;
  let view!: HTMLDivElement;
  let settle: ReturnType<typeof setTimeout> | undefined;
  let placed = "";
  let alive = true;
  let rect = "";
  let since = 0;
  let shot = 0;
  let cached: { src: string; at: number } | undefined;
  const place = () => {
    if (!alive || !view) return;
    if (props.t.host) return void (native() !== false && setNative(false));
    const r = view.getBoundingClientRect();
    const now = performance.now();
    const at = `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (at !== rect) (rect = at), (since = now);
    const covered = paletteOpen() || anyPop() || sheetsOpen() > 0;
    const outside = r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1;
    const moving = now - since < 100 || (animating(view) && now - since < 1000);
    if (moving) wake();
    const hidden = covered || moving || outside || r.width < 20 || r.height < 20 || !view.isConnected;
    const key = hidden ? "hidden" : `${props.t.id}:${at}`;
    if (key === placed && native() !== null) return;
    const was = placed;
    placed = key;
    const seq = ++shot;
    if (hidden) {
      const soft = view.isConnected && r.width >= 20 && r.height >= 20;
      const off = () => void (soft ? chromeDim(true).catch(() => browserTabHide()) : browserTabHide());
      if (!native()) return void browserTabHide();
      if (!was || was === "hidden") return off();
      const swap = (src: string) => paintStill(src, () => seq === shot && setStill(src));
      if (cached && now - cached.at < 1500 && !covered) return void swap(cached.src).then(() => seq === shot && off());
      let gone = false;
      const done = () => !gone && seq === shot && ((gone = true), off());
      setTimeout(done, covered ? 600 : 120);
      void chromeSnapshot(true)
        .then((img) => (img ? swap(img) : undefined))
        .catch(() => {})
        .finally(done);
      return;
    }
    matchCorners(view);
    void browserTabShow(props.t.id, props.t.space, { x: r.left, y: r.top, w: r.width, h: r.height }).then((ok) => {
      if (!alive) return;
      if (!ok) placed = "";
      setNative(ok);
      if (seq === shot) setTimeout(() => seq === shot && setStill(""), 80);
    });
  };
  let raf = 0;
  let until = 0;
  const tick = () => {
    place();
    raf = performance.now() < until ? requestAnimationFrame(tick) : 0;
  };
  const wake = () => {
    until = performance.now() + 700;
    if (!raf) raf = requestAnimationFrame(tick);
  };
  createEffect(() => (paletteOpen(), anyPop(), sheetsOpen(), props.t.id, wake()));
  onMount(() => {
    let first = true;
    const ro = new ResizeObserver(([e]) => {
      wake();
      if (native()) return;
      clearTimeout(settle);
      if (first && e.contentRect.width >= 50) return void ((first = false), fit(e.contentRect.width, e.contentRect.height));
      settle = setTimeout(() => fit(e.contentRect.width, e.contentRect.height), 250);
    });
    ro.observe(view);
    ro.observe(document.body);
    const moving = ["resize", "transitionrun", "transitionend", "animationend"] as const;
    for (const e of moving) window.addEventListener(e, wake, true);
    const slow = setInterval(place, 1000);
    let last = 0;
    const outsidePage = () => {
      const now = performance.now();
      if (!native() || placed === "hidden" || !placed || now - last < 1000) return;
      last = now;
      const seq = shot;
      void chromeSnapshot(true)
        .then((img) => img && seq === shot && placed !== "hidden" && (cached = { src: img, at: performance.now() }))
        .catch(() => {});
    };
    document.addEventListener("mousemove", outsidePage, true);
    onCleanup(() => {
      document.removeEventListener("mousemove", outsidePage, true);
      alive = false;
      ro.disconnect();
      clearTimeout(settle);
      clearInterval(slow);
      cancelAnimationFrame(raf);
      for (const e of moving) window.removeEventListener(e, wake, true);
      void browserTabHide();
    });
  });
  const browsing = () => props.t.entries.flatMap((e) => (e.kind === "tool" && e.tool.kind === "browser" ? [{ ...e.tool, at: e.at }] : []));
  const page = () => lastPage(browsing().map((b) => b.target));

  const shown = () => url() || page() || "";
  createEffect(() => setBrowserPage(shown()));
  onCleanup(() => setBrowserPage(""));
  return (
    <div class="bpane">
      <div class="bbar">
        <span class="bdot" classList={{ live: !!native() || !!frame() || (!!props.t.browser && props.t.status === "running") }} title={!!native() || !!frame() || (!!props.t.browser && props.t.status === "running") ? tr("실시간") : tr("멈춤")} />
        <div class="burl" title={shown()}>
          <Icon name="globe" size={13} />
          <span>{shown().replace(/^https?:\/\//, "") || tr("열린 페이지 없음")}</span>
        </div>
        <Show when={acting() && !held()}>
          <span class="bacting">
            <span class="bdot live" />
            {tr("AI 조작 중")}
          </span>
        </Show>
        <Show when={held() || ((!!native() || !!frame()) && props.t.status === "running")}>
          <button class="bhold" classList={{ on: held() }} onClick={() => hold(!held())}>
            <Icon name={held() ? "play" : "hand"} size={13} />
            {held() ? tr("AI에게 돌려주기") : tr("직접 하기")}
          </button>
        </Show>
        <button class="icon-btn sm" title={tr("주소 복사")} disabled={!shown()} onClick={() => void navigator.clipboard.writeText(shown())}>
          <Icon name="copy" size={14} />
        </button>
        <button class="icon-btn sm" title={tr("기본 브라우저에서 열기")} disabled={!shown()} onClick={() => openOutside(shown(), props.t.host)}>
          <Icon name="external" size={14} />
        </button>
        <Show when={!chromeReady()}>
          <button class="icon-btn sm" title={tr("브라우저")} onClick={() => setPanelShared(true)}>
            <Icon name="key" size={14} />
          </button>
        </Show>
      </div>
      <div class="bview" ref={view}>
        <Show when={still()}>{(src) => <img class="bstill" src={src()} alt="" />}</Show>
        <Show
          when={!native() && frame()}
          fallback={
            <Show when={!mine()} fallback={<div class="bempty">{tr("연결 중")}</div>}>
              <Show when={props.t.shot} fallback={<div class="bempty">{!props.t.browser ? tr("브라우저 없음") : props.t.status === "running" ? tr("연결 중") : tr("브라우저 닫힘")}</div>}>
                {(p) => <img src={srcOf(p(), props.t.host)} alt={tr("마지막 스크린샷")} onLoad={(e) => (e.currentTarget.style.visibility = "")} onError={(e) => (e.currentTarget.style.visibility = "hidden")} />}
              </Show>
            </Show>
          }
        >
          {(f) => <StreamView stream={stream} src={f()} held={held()} />}
        </Show>
      </div>
    </div>
  );
}

function ArtifactsPane(props: { t: Task }) {
  const list = () => artifacts[props.t.id] ?? [];
  const [pick, setPick] = kept<string | undefined>(() => ofJob(props.t.id, "artifact"), undefined);
  const idx = () => list().findIndex((a) => a.path === pick());
  const cur = () => (idx() >= 0 ? list()[idx()] : undefined);
  const step = (d: number) => {
    const n = list().length;
    if (n && idx() >= 0) setPick(list()[(idx() + d + n) % n].path);
  };
  const [text, setText] = createSignal<string | null>(null);
  void loadArtifacts(props.t.id);
  const timer = setInterval(() => props.t.status === "running" && void loadArtifacts(props.t.id), 3000);
  onCleanup(() => clearInterval(timer));
  createEffect(() => {
    const a = cur();
    setText(null);
    if (a && kindOf(a.name) === "text") void readText(props.t.host, a.path).then((r) => setText(r.text ?? ""), (e) => setText(props.t.host ? farError(e) : ""));
  });
  const onKey = (e: KeyboardEvent) => {
    if (!cur() || !viewKey(e) || !noModifiers(e)) return;
    if (e.key === "ArrowRight") (e.preventDefault(), step(1));
    else if (e.key === "ArrowLeft") (e.preventDefault(), step(-1));
    else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), setPick(undefined));
  };
  window.addEventListener("keydown", onKey, true);
  onCleanup(() => window.removeEventListener("keydown", onKey, true));
  const icon = (name: string) => (kindOf(name) === "page" ? "globe" : kindOf(name) === "video" ? "video" : "file");
  return (
    <div class="apane">
      <Show when={list().length} fallback={<Empty>{tr("결과물 없음")}</Empty>}>
        <Show
          when={cur()}
          keyed
          fallback={
            <>
              <div class="abar">
                <span class="acount">{tr("{n}개", { n: list().length })}</span>
                <button class="icon-btn sm" title={props.t.host ? tr("그 기기에서 보기") : revealLabel()} onClick={() => void revealOn(props.t.host, list()[0].path.replace(/\/[^/]*$/, ""))}>
                  <Icon name="open" size={14} />
                </button>
              </div>
              <div class="agrid">
                <For each={list()}>
                  {(a) => (
                    <button
                      class="acell"
                      onClick={() => (kindOf(a.name) === "image" ? openImage(a.path, list().filter((x) => kindOf(x.name) === "image").map((x) => x.path), props.t.host) : setPick(a.path))}
                      title={a.name}
                    >
                      <span class="athumb">
                        <Switch fallback={<Icon name={icon(a.name)} size={20} />}>
                          <Match when={kindOf(a.name) === "image"}><img src={srcOf(a.path, props.t.host)} alt="" loading="lazy" /></Match>
                          <Match when={kindOf(a.name) === "video" && !props.t.host}><video src={`${srcOf(a.path, undefined)}#t=0.1`} preload="metadata" muted /></Match>
                        </Switch>
                      </span>
                      <span class="aname">{a.name}</span>
                    </button>
                  )}
                </For>
              </div>
            </>
          }
        >
          {(a) => (
            <>
              <div class="abar">
                <button class="icon-btn sm" title={`${tr("모두 보기")} (esc)`} onClick={() => setPick(undefined)}><Icon name="back" size={14} /></button>
                <span class="aname-cur" title={a.name}>{a.name}</span>
                <span class="acount">{idx() + 1}/{list().length}</span>
                <Show when={list().length > 1}>
                  <button class="icon-btn sm" title={`${tr("이전")} (←)`} onClick={() => step(-1)}><Icon name="back" size={14} /></button>
                  <button class="icon-btn sm" title={`${tr("다음")} (→)`} onClick={() => step(1)}><Icon name="arrow" size={14} /></button>
                </Show>
                <button class="icon-btn sm" title={props.t.host ? tr("그 기기에서 보기") : revealLabel()} onClick={() => void revealOn(props.t.host, a.path)}><Icon name="open" size={14} /></button>
              </div>
              <div class="aview">
                <Switch fallback={<Empty>{tr("미리 볼 수 없음")}</Empty>}>
                  <Match when={kindOf(a.name) !== "text" && kindOf(a.name) !== "drawing" && tooBig(a.path, props.t.host)}><Empty>{tr("파일이 너무 커서 그 기기에서 가져오지 않았어요")}</Empty></Match>
                  <Match when={kindOf(a.name) === "page" && pageTooBig(a.path, props.t.host)}><Empty>{tr("파일이 너무 커서 그 기기에서 가져오지 않았어요")}</Empty></Match>
                  <Match when={kindOf(a.name) === "page"}>
                    <Show when={/\.pdf$/i.test(a.path)} fallback={
                      <Show when={props.t.host ? pageSrcOf(a.path, props.t.host) : `${pageSrc(a.path)}?v=${a.modified}`} fallback={<Empty />}>
                        {(src) => <iframe class="aframe" src={src()} sandbox="allow-scripts allow-popups allow-forms" title={a.name} />}
                      </Show>
                    }>
                      <Show when={props.t.host ? localCopy(a.path, props.t.host) : a.path} fallback={<Empty />}>
                        {(at) => <iframe class="aframe" src={pdfSrc(at(), a.modified)} title={a.name} />}
                      </Show>
                    </Show>
                  </Match>
                  <Match when={kindOf(a.name) === "drawing"}><Drawing path={a.path} host={props.t.host} /></Match>
                  <Match when={kindOf(a.name) === "image"}>
                    <div class="aimg"><img src={srcOf(a.path, props.t.host)} alt="" onClick={() => openImage(a.path, list().filter((x) => kindOf(x.name) === "image").map((x) => x.path), props.t.host)} /></div>
                  </Match>
                  <Match when={kindOf(a.name) === "video"}>
                    <div class="aimg"><video src={srcOf(a.path, props.t.host)} controls /></div>
                  </Match>
                  <Match when={kindOf(a.name) === "text"}>
                    <div class="atext">
                      <Show when={/\.md$/i.test(a.name)} fallback={<pre>{text() ?? ""}</pre>}>
                        <Markdown class="msg-text" text={text() ?? ""} />
                      </Show>
                    </div>
                  </Match>
                </Switch>
              </div>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
}

const TOOLS: Tool[] = [
  { kind: "flow", label: "작업 흐름", icon: "branch", keys: "flow" },
  { kind: "side", label: "사이드 채팅", icon: "message", keys: "side" },
  { kind: "artifacts", label: "결과물", icon: "inbox", keys: "artifacts", job: true },
  { kind: "changes", label: "변경 사항", icon: "diff", keys: "changes", job: true },
  { kind: "pr", label: "PR", icon: "pr", keys: "pr", job: true },
  { kind: "issues", label: "이슈", icon: "issue" },
  { kind: "terminal", label: "터미널", icon: "shell", keys: "terminal" },
  { kind: "files", label: "파일", icon: "file", keys: "files", job: true },
  { kind: "browser", label: "브라우저", icon: "globe", keys: "browser" },
  { kind: "device", label: "디바이스", icon: "phone" },
  { kind: "overview", label: "작업 정보", icon: "list", keys: "overview", job: true },
  { kind: "reverse", label: "바이너리 분석", icon: "binary", job: true },
  { kind: "preview", label: "미리보기", icon: "monitor" },
];
const toolOf = (k: PanelTab): Tool => TOOLS.find((x) => x.kind === k) ?? { kind: "new", label: "새 탭", icon: "plus" };

function placeHere(t?: Task): ShellPlace {
  if (t) return { dir: expand(homeDir(t) || t.cwd), space: t.space, host: t.host, task: t.id };
  const v = view();
  const p = v.name === "main" && v.project ? projectById(v.project, state.space) : undefined;
  const far = splitSpaceId(state.space)?.host;
  return { dir: expand(p?.folder || spaceById(state.space).folder || "~"), space: state.space, host: p?.host ?? far, project: p?.id };
}

const jobOnly = (k: PanelTab) => !!TOOLS.find((x) => x.kind === k)?.job;
const hasPage = (t: Task) => !!t.browser || !!t.shot || t.entries.some((e) => e.kind === "tool" && e.tool.kind === "browser");
setTabFits((place, kind) => {
  if (kind === "preview") return previewPlace() === place ? "use" : "drop";
  if (isMainPlace(place) || place === "results") return jobOnly(kind) ? "keep" : "use";
  const t = taskById(place);
  if (!t) return "use";
  if (kind === "browser") return hasPage(t) || panelShared() ? "use" : "drop";
  if (kind === "reverse") return usesReverse(t, kidsOf(t.id)) ? "use" : "drop";
  if (kind === "pr") return t.worktree || prOf(t) ? "use" : "drop";
  return "use";
});

export function Panel(props: { t?: Task; onClose: () => void }) {
  let el!: HTMLElement;
  onMount(() => setPanelLeave(panelGone));
  onCleanup(() => setPanelLeave(null));
  const place = createMemo(() => placeHere(props.t), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const usable = (x: { kind: PanelTab }) => !!props.t || (x.kind === "terminal" ? !place().host || hasApp(place().host!) : !jobOnly(x.kind));
  const nameOf = (kind: PanelTab) => (kind === "terminal" ? shellName(place().dir) : tr(toolOf(kind).label));
  createEffect(
    on([() => !!props.t, activeTab], ([job, cur]) => {
      const at = ptabs().find((x) => x.id === cur);
      if (job || !at || usable(at)) return;
      const alt = ptabs().find(usable);
      if (alt) setActiveTab(alt.id);
      else setPanelTab("new");
    }),
  );
  const tab = panelTab;
  let bar!: HTMLDivElement;
  const [ind, setInd] = createSignal({ x: 0, w: 0, on: false });
  const measure = () => {
    const on = bar?.querySelector<HTMLElement>(".ptab.on");
    if (on) setInd({ x: on.offsetLeft, w: on.offsetWidth, on: true });
    else setInd((v) => ({ ...v, on: false }));
  };
  const widths = new Map<number, number>();
  const [over, setOver] = createSignal<number[]>([]);
  const [more, setMore] = usePop();
  createEffect(
    on(activeTab, (cur) => {
      if (ptabs().some((x) => x.kind === "new" && x.id !== cur)) setPtabs((l) => l.filter((x) => x.kind !== "new" || x.id === cur));
    }),
  );
  onMount(() => {
    const settle = () => {
      measure();
      bar?.querySelector<HTMLElement>(".ptab.on")?.scrollIntoView({ inline: "nearest", block: "nearest" });
    };
    const fit = (again = true) => {
      const strip = bar?.parentElement;
      if (!strip) return;
      for (const el of bar.querySelectorAll<HTMLElement>(".ptab")) if (el.offsetWidth) widths.set(Number(el.dataset.id), el.offsetWidth);
      const list = ptabs().filter(usable);
      const w = (id: number) => (widths.get(id) ?? 120) + 2;
      const add = strip.querySelector<HTMLElement>(".ptab-add")?.offsetWidth ?? 0;
      const room = strip.clientWidth - 16 - add - 4;
      let hide: number[] = [];
      if (list.reduce((n, x) => n + w(x.id), 0) > room) {
        let left = room - 32 - w(activeTab());
        let full = false;
        for (const x of list) {
          if (x.id === activeTab()) continue;
          if (!full && w(x.id) <= left) left -= w(x.id);
          else (full = true), hide.push(x.id);
        }
      }
      if (hide.join() !== over().join()) setOver(hide);
      requestAnimationFrame(() => (again && bar && bar.scrollWidth > bar.clientWidth + 1 ? fit(false) : settle()));
    };
    const ro = new ResizeObserver(() => fit());
    ro.observe(bar.parentElement!);
    createEffect(on([() => ptabs().map((x) => `${x.id}:${x.kind}`).join(), activeTab, () => !!props.t], () => requestAnimationFrame(() => fit())));
    createEffect(on(lang, () => (widths.clear(), setOver([]), requestAnimationFrame(() => fit())), { defer: true }));
    onCleanup(() => ro.disconnect());
  });
  const hidden = () => ptabs().filter((x) => usable(x) && over().includes(x.id));
  const KEY = "ondra.jobW";
  try {
    const w = Number(localStorage.getItem(KEY));
    if (w >= 320 && w <= 4000) document.documentElement.style.setProperty("--job-w", `${w}px`);
  } catch {
  }
  const CHAT_MIN = 360;
  const drag = (e: PointerEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = el.getBoundingClientRect().width;
    const room = startW + (panelWide() ? 0 : (document.querySelector(".app > .main")?.getBoundingClientRect().width ?? 0));
    let w = Number(getComputedStyle(document.documentElement).getPropertyValue("--job-w").replace("px", "")) || 560;
    const move = (ev: PointerEvent) => {
      const want = startW + startX - ev.clientX;
      const wide = room - want < CHAT_MIN / 2;
      if (wide !== panelWide()) setPanelWide(wide);
      if (wide) return;
      w = Math.max(320, Math.min(room - CHAT_MIN, want));
      document.documentElement.style.setProperty("--job-w", `${w}px`);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("resizing");
      try {
        localStorage.setItem(KEY, String(Math.round(w)));
      } catch {
      }
    };
    document.body.classList.add("resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const needsJob = () => !props.t && !usable({ kind: tab() });
  const probe = createMemo(() => (props.t?.browser && !props.t.host && tab() === "browser" && chromeReady() ? `${props.t.id}\n${props.t.space ?? ""}` : ""));
  const [alive, setAlive] = createSignal<boolean | null>(null);
  createEffect(
    on(probe, (key) => {
      setAlive(null);
      if (!key) return;
      const [id, space] = key.split("\n");
      let on = true;
      const poll = () => void browserTabAlive(id, space || undefined).then((a) => on && setAlive(a));
      poll();
      const timer = setInterval(poll, 2000);
      onCleanup(() => ((on = false), clearInterval(timer)));
    }),
  );
  const gone = () => !props.t?.host && chromeReady() && alive() === false;
  const shared = () => tab() === "browser" && (!props.t?.browser || panelShared() || gone());
  const opened = new Set<string>();
  createEffect(() => {
    const id = props.t?.id;
    if (!id || !gone() || tab() !== "browser" || opened.has(id)) return;
    opened.add(id);
    const page = untrack(() => lastPage((props.t?.entries ?? []).flatMap((e) => (e.kind === "tool" && e.tool.kind === "browser" ? [e.tool.target] : []))));
    if (page) setBrowserTarget(page);
  });
  return (
    <>
    <div class="panel-resize" onPointerDown={drag} onDblClick={() => setPanelWide(!panelWide())} />
    <HostCtx.Provider value={() => place().host}>
    <aside class="panel" ref={el} classList={{ "flow-only": !props.t && tab() === "flow" }}>
      <div class="panel-bar" data-tauri-drag-region>
        <div class="ptabs" ref={bar} role="tablist" data-tauri-drag-region>
          <span class="tab-ind" classList={{ on: ind().on }} style={{ transform: `translateX(${ind().x}px)`, width: `${ind().w}px` }} />
          <For each={ptabs()}>
            {(x) => {
              const tool = () => toolOf(x.kind);
              return (
                <div
                  class="ptab"
                  classList={{ on: activeTab() === x.id, over: over().includes(x.id) || !usable(x) }}
                  data-id={x.id}
                  role="tab"
                  tabindex="0"
                  aria-label={tr(tool().label)}
                  aria-selected={activeTab() === x.id}
                  data-shortcut={x.kind}
                  title={tool().keys ? withHint(tr(tool().label), tool().keys!) : tr(tool().label)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget || ignoredKey(e) || !noModifiers(e) || (e.key !== "Enter" && e.key !== " ")) return;
                    e.preventDefault();
                    setActiveTab(x.id);
                  }}
                  onClick={() => setActiveTab(x.id)}
                  onAuxClick={(e) => e.button === 1 && closePanelTab(x.id)}
                >
                  <Show when={tool().icon}><Icon name={tool().icon} size={14} /></Show>
                  <span class="ptab-label">{nameOf(x.kind)}</span>
                  <Show when={x.kind === "browser" && props.t?.browser && props.t?.status === "running"}><span class="screen-live" /></Show>
                  <button
                    class="ptab-x"
                    data-shortcut={activeTab() === x.id ? "closeTab" : undefined}
                    title={activeTab() === x.id ? withHint(tr("탭 닫기"), "closeTab") : tr("탭 닫기")}
                    aria-label={tr("{name} 닫기", { name: nameOf(x.kind) })}
                    onClick={(e) => {
                      e.stopPropagation();
                      closePanelTab(x.id);
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={hidden().length}>
          <div class="ptab-more">
            <button
              class="icon-btn sm"
              classList={{ on: more() }}
              title={tr("탭 {n}개 더", { n: hidden().length })}
              aria-label={tr("탭 {n}개 더", { n: hidden().length })}
              aria-haspopup="menu"
              aria-expanded={more()}
              onClick={(e) => (e.stopPropagation(), setMore(!more()))}
            >
              <Icon name="down" size={14} />
            </button>
            <Show when={more()}>
              <div class="menu ptab-menu" role="menu" onClick={(e) => e.stopPropagation()}>
                <For each={hidden()}>
                  {(x) => (
                    <div class="ptab-menu-row" role="none">
                      <button role="menuitem" onClick={() => (setActiveTab(x.id), setMore(false))}>
                        <Show when={toolOf(x.kind).icon}><Icon name={toolOf(x.kind).icon} size={16} class="muted" /></Show>
                        <span class="row-title">{nameOf(x.kind)}</span>
                            </button>
                      <button
                        class="ptab-menu-x"
                        title={tr("탭 닫기")}
                        aria-label={tr("{name} 닫기", { name: nameOf(x.kind) })}
                        onClick={(e) => (e.stopPropagation(), closePanelTab(x.id), hidden().length || setMore(false))}
                      >
                        <Icon name="x" size={12} />
                      </button>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
        <Show when={!ptabs().some((x) => x.kind === "new")}>
          <button class="icon-btn sm ptab-add" data-shortcut="newTab" title={withHint(tr("새 탭"), "newTab")} aria-label={tr("새 탭")} onClick={newPanelTab}>
            <Icon name="plus" size={14} />
          </button>
        </Show>
        <span class="spacer" data-tauri-drag-region />
        <button
          class="icon-btn sm panel-wide-btn"
          title={panelWide() ? tr("대화 옆에 두기") : tr("넓게 보기")}
          aria-label={panelWide() ? tr("대화 옆에 두기") : tr("넓게 보기")}
          aria-pressed={panelWide()}
          onClick={() => setPanelWide(!panelWide())}
        >
          <Icon name={panelWide() ? "compact" : "zoom"} size={14} />
        </button>
        <PanelButton within />
      </div>
      <div class="panel-body" ref={scrollKept(() => (props.t ? ofJob(props.t.id, `panel/${tab()}`) : `panel/${tab()}`))}>
        <Switch>
          <Match when={tab() === "new" || needsJob()}><NewTab t={props.t} place={place()} tools={TOOLS} /></Match>
          <Match when={tab() === "terminal"}><ShellPane t={props.t} place={place()} /></Match>
          <Match when={tab() === "flow"}><div class="flow-pane"><Flow /></div></Match>
          <Match when={tab() === "side"}><SideChat /></Match>
          <Match when={tab() === "preview"}><PreviewPane /></Match>
          <Match when={tab() === "device"}><DevicePane /></Match>
          <Match when={shared()}>
            <div class="pbrowser">
              <Show when={props.t?.browser && !gone()}>
                <button class="pbrowser-back" onClick={() => setPanelShared(false)}>
                  <Icon name="back" size={14} />{tr("작업 화면")}
                </button>
              </Show>
              <BrowserView embedded />
            </div>
          </Match>
          <Match when={tab() === "issues"}><IssuesPane t={props.t} /></Match>
          <Match when={props.t}>
            {(t) => (
              <Switch>
                <Match when={tab() === "overview"}><Overview t={t()} /></Match>
                <Match when={tab() === "changes"}><ChangesPane t={t()} top={t().worktree ? <BranchCard t={t()} /> : undefined} /></Match>
                <Match when={tab() === "pr"}>
                  <Show when={prOf(t())?.url} keyed fallback={<NoPr t={t()} />}>
                    {(_url) => <PrPane t={t()} />}
                  </Show>
                </Match>
                <Match when={tab() === "files"}><FilesPane t={t()} /></Match>
                <Match when={tab() === "browser"}><BrowserPane t={t()} /></Match>
                <Match when={tab() === "artifacts"}><ArtifactsPane t={t()} /></Match>
                <Match when={tab() === "reverse"}><ReversePane t={t()} /></Match>
              </Switch>
            )}
          </Match>
        </Switch>
      </div>
    </aside>
    </HostCtx.Provider>
    </>
  );
}
