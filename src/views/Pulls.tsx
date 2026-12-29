import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, onMount, Show, Switch, untrack, type JSX } from "solid-js";
import { filtersOn, narrowPulls, NO_FILTER, sortPulls, waitOf, type PullFilter, type PullRow, type PullSort, type Wait } from "../engine/pulls";
import { useView } from "../state/panes";
import { loadPulls, pullAt, pullsIn, pullTitle, pullWide, rowOf, setPullWide, stackIn, stackPull, unstackPull, viewerIn } from "../state/pulls";
import { issueKey, issuePlaces, issueRow, issuesAt, isIssue, loadIssues, type IssueState } from "../state/issues";
import { state } from "../state/store";
import { paneCount, setView, sidebarAway } from "../state/ui";
import { kept } from "../state/viewState";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import { ago } from "../ui/bits";
import { noMotion, play, settle, slideIn, slideOut } from "../ui/glide";
import { Icon } from "../ui/Icon";
import { linkMenu } from "../ui/links";
import { Face, StateGlyph, Waiting } from "../ui/PullBits";
import { openMenuAt } from "../ui/taskMenu";
import { t } from "../i18n";
import { PaneControls } from "./PaneControls";
import { Pull } from "./Pull";
import { IssueGlyph, IssueList, IssueView, ISSUE_STATES } from "./Issues";
import { Empty, Failed, Seg } from "../ui/kit";

const GROUPS = [["mine", "내가 올렸어요"], ["review", "내 리뷰를 기다려요"], ["rest", "다른 PR"]] as const;
const SORTS: [PullSort, string][] = [["ready", "병합 준비된 순"], ["blocked", "내가 할 것 먼저"], ["updated", "최근에 바뀐 순"], ["newest", "새로 올린 순"], ["oldest", "오래된 순"], ["largest", "변경 큰 순"], ["smallest", "변경 작은 순"]];
const SIDE_MIN = 420;
const LIST_MIN = 340;
const MINUTE = 60_000;

export function Pulls() {
  let host!: HTMLDivElement;
  let side: HTMLElement | undefined;
  let live = false;
  const view = useView();
  const [width, setWidth] = createSignal(0);
  const [find, setFind] = createSignal("");
  const [filter, setFilter] = kept<PullFilter>("pulls/filter", NO_FILTER);
  const [sort, setSort] = kept<PullSort>("pulls/sort", "ready");
  const [room, setRoom] = kept("pulls/side", 0);
  const [leaving, setLeaving] = createSignal(false);
  const [dragging, setDragging] = createSignal(false);
  const [kind, setKind] = kept<"pr" | "issue">("pulls/kind", "pr");
  const [which, setWhich] = kept<IssueState>("pulls/issues", "open");
  const issues = () => kind() === "issue";
  const places = createMemo(() => issuePlaces(state.space), [], { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const nameOf = (url: string) => (isIssue(url) ? (issueRow(url)?.title ?? `#${url.split("/").pop()}`) : pullTitle(url));
  const switcher = () => (
    <Seg tabs class="pulls-kind" label={t("PR과 이슈")} value={kind()} options={[["pr", "PR"], ["issue", t("이슈")]]} pick={(id) => (setFind(""), setKind(id))} />
  );
  const list = () => pullsIn(state.space, filter().state);
  const rows = () => list().rows ?? [];
  const cur = () => (view().name === "prs" ? (view() as { url?: string }).url : undefined);
  const narrow = () => width() > 0 && width() < SIDE_MIN + LIST_MIN;
  const full = () => narrow() || pullWide();
  const sideW = () => Math.round(Math.min(width() - LIST_MIN, Math.max(SIDE_MIN, room() || innerWidth / 2)));
  const tall = () => paneCount() === 1 && !sidebarAway();
  const shown = createMemo(() => sortPulls(narrowPulls(rows(), filter(), find()), sort()));
  const groups = createMemo(() => (filter().who === "all" ? GROUPS.map(([g, label]) => ({ label, rows: shown().filter((r) => r.group === g) })) : [{ label: "", rows: shown() }]).filter((g) => g.rows.length));
  const reload = () => loadPulls(state.space, filter().state);
  const fresh = () => {
    if (Date.now() - list().at > MINUTE) void reload();
  };
  onMount(() => {
    setWidth(host.clientWidth);
    const ro = new ResizeObserver(() => setWidth(host.clientWidth));
    ro.observe(host);
    window.addEventListener("focus", fresh);
    onCleanup(() => (ro.disconnect(), window.removeEventListener("focus", fresh)));
    live = true;
  });
  createEffect(on([() => state.space, () => filter().state], fresh));
  createEffect(() => {
    const url = cur();
    if (url) untrack(() => stackPull(state.space, url));
  });
  let turn = 0;
  const open = (url: string) => {
    turn++;
    if (leaving() && side) (setLeaving(false), void slideIn(side, full()));
    setView({ name: "prs", url });
  };
  const shut = async () => {
    if (!side || leaving()) return;
    const mine = ++turn;
    setLeaving(true);
    await slideOut(side, full());
    if (mine !== turn) return;
    setView({ name: "prs" });
    setLeaving(false);
    setPullWide(false);
  };
  const widen = () => {
    if (!side || narrow()) return;
    const was = side.getBoundingClientRect();
    settle(side);
    setPullWide(!pullWide());
    if (noMotion()) return;
    const now = side.getBoundingClientRect();
    const by = was.left - now.left;
    if (pullWide()) void play(side, { left: `${by}px` }, { left: "0px" });
    else void play(side, { marginLeft: `${by}px`, flexBasis: `${now.width - by}px` }, { marginLeft: "0px", flexBasis: `${now.width}px` });
  };
  const closeTab = (url: string) => {
    if (cur() !== url) return void unstackPull(state.space, url);
    if (stackIn(state.space).length < 2) return void shut().then(() => unstackPull(state.space, url));
    const next = unstackPull(state.space, url);
    if (next) open(next);
  };
  const step = (by: number) => {
    const all = [...host.querySelectorAll<HTMLElement>(".pulls-row")];
    all[Math.min(all.length - 1, Math.max(0, all.findIndex((r) => r.classList.contains("on")) + by))]?.click();
    requestAnimationFrame(() => host.querySelector<HTMLElement>(".pulls-row.on")?.focus());
  };
  const drag = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    const right = host.getBoundingClientRect().right;
    el.setPointerCapture(e.pointerId);
    setDragging(true);
    const move = (m: PointerEvent) => setRoom(Math.round(Math.min(width() - LIST_MIN, Math.max(SIDE_MIN, right - m.clientX))));
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDragging(false);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  const again = () => <Show when={!cur() && stackIn(state.space).length}><button class="icon-btn sm" title={t("보던 것 열기")} aria-label={t("보던 것 열기")} onClick={() => open(stackIn(state.space).slice(-1)[0])}><Icon name="panel" size={16} /></button></Show>;
  const pickSort = (e: MouseEvent) => openMenuAt("pulls:sort", () => SORTS.map(([id, label]) => ({ id, label: t(label), icon: "sort", checked: sort() === id, run: () => setSort(id) })), (e.currentTarget as HTMLElement).getBoundingClientRect());
  return (
    <div
      class="pulls"
      classList={{ full: full() && !!cur(), kept: pullWide() && !narrow() && !!cur() && !leaving(), dragging: dragging() }}
      ref={host}
      style={{ "--side": `${sideW()}px` }}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !cur() || e.defaultPrevented || ignoredKey(e) || !noModifiers(e) || (e.target as HTMLElement).closest("textarea, input")) return;
        e.preventDefault();
        if (pullWide() && !narrow()) widen();
        else void shut();
      }}
    >
      <div
        class="pulls-list"
        inert={(full() && !!cur() && !leaving()) || undefined}
        onKeyDown={(e) => {
          if ((e.key !== "ArrowDown" && e.key !== "ArrowUp") || (e.target as HTMLElement).closest(".pl-filter")) return;
          e.preventDefault();
          if (cur()) step(e.key === "ArrowDown" ? 1 : -1);
          else {
            const all = [...host.querySelectorAll<HTMLElement>(".pulls-row")];
            all[Math.min(all.length - 1, Math.max(0, all.indexOf(document.activeElement as HTMLElement) + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
          }
        }}
      >
        <Show when={tall()}>
          <header class="pulls-head" data-tauri-drag-region><span class="wtabs-title" data-tauri-drag-region>{t("PR과 이슈")}</span><span class="spacer" data-tauri-drag-region />{again()}</header>
        </Show>
        <div class="pulls-scroll">
          <div class="pulls-in">
            <div class="pulls-bar">
              {switcher()}
              <label class="pulls-find">
                <Icon name="search" size={15} />
                <input placeholder={issues() ? t("이슈 찾기") : t("PR 찾기")} aria-label={issues() ? t("이슈 찾기") : t("PR 찾기")} spellcheck={false} value={find()} onInput={(e) => setFind(e.currentTarget.value)} />
              </label>
              <div class="pulls-tools">
                <Show when={issues()} fallback={<>
                <button class="btn" aria-haspopup="menu" aria-label={t("정렬")} title={`${t("정렬")} · ${t(SORTS.find(([id]) => id === sort())![1])}`} onClick={pickSort}><Icon name="sort" size={16} /></button>
                <Filters rows={rows()} f={filter()} set={setFilter} />
                <button class="btn pulls-again" title={t("새로고침")} aria-label={t("새로고침")} disabled={list().busy} onClick={() => void reload()}>
                  <Show when={list().busy} fallback={<Icon name="refresh" size={15} />}><span class="spin xs" /></Show>
                </button>
                </>}>
                  <button class="btn" classList={{ on: which() !== "open" }} aria-haspopup="menu" aria-label={t("필터")} title={t(ISSUE_STATES.find(([id]) => id === which())![1])} onClick={(e) => openMenuAt("issues:state", () => ISSUE_STATES.map(([id, label]) => ({ id, label: t(label), icon: "issue", checked: which() === id, run: () => setWhich(id) })), e.currentTarget.getBoundingClientRect(), e.detail === 0)}><Icon name="filter" size={16} /></button>
                  <button class="btn pulls-again" title={t("새로고침")} aria-label={t("새로고침")} disabled={issuesAt(issueKey(places(), which())).busy} onClick={() => void loadIssues(places(), which())}>
                    <Show when={issuesAt(issueKey(places(), which())).busy} fallback={<Icon name="refresh" size={15} />}><span class="spin xs" /></Show>
                  </button>
                </Show>
                <Show when={!tall()}>{again()}</Show>
              </div>
            </div>
            <Show when={!issues()} fallback={<IssueList places={places()} which={which()} words={find()} me={viewerIn(state.space)} at={cur()} open={open} />}>
            <Switch>
              <Match when={list().err && !rows().length}>
                <Failed title={t("PR을 불러오지 못했어요")} error={list().err} retry={() => void reload()} />
              </Match>
              <Match when={list().rows && !shown().length}>
                <Empty>
                  {find() || filtersOn(filter()) ? t("찾는 PR이 없어요") : t("열린 PR이 없어요")}
                  <Show when={filtersOn(filter())}><button class="btn sm" onClick={() => setFilter(NO_FILTER)}>{t("필터 지우기")}</button></Show>
                </Empty>
              </Match>
              <Match when={!list().rows}><Empty>{t("불러오는 중…")}</Empty></Match>
            </Switch>
            <For each={groups()}>
              {(g) => (
                <section class="pulls-group" aria-label={t(g.label || "PR")}>
                  <Show when={g.label}><h2>{t(g.label)}<span>{g.rows.length}</span></h2></Show>
                  <For each={g.rows}>{(r) => <PullItem r={r} on={cur() === r.url} open={() => open(r.url)} />}</For>
                </section>
              )}
            </For>
            </Show>
          </div>
        </div>
      </div>
      <Show when={cur()}>
        <aside
          class="pulls-side"
          ref={(el) => {
            side = el;
            if (live) queueMicrotask(() => void slideIn(el, full()));
            onCleanup(() => (side = undefined));
          }}
        >
          <Show when={!full()}><div class="pulls-grip" onPointerDown={drag} onDblClick={widen} /></Show>
          <div class="pulls-strip" data-tauri-drag-region>
            <div class="pulls-open" role="tablist" aria-label={t("연 것")}>
              <For each={stackIn(state.space)}>
                {(url) => (
                  <div class="pl-tab" classList={{ on: cur() === url }} title={nameOf(url)} onContextMenu={linkMenu(url)} onAuxClick={(e) => e.button === 1 && closeTab(url)}>
                    <button role="tab" aria-selected={cur() === url} onClick={() => open(url)}>
                      <Show when={isIssue(url)} fallback={<StateGlyph state={pullAt(url).v?.state ?? rowOf(url)?.state ?? "OPEN"} draft={pullAt(url).v?.draft ?? !!rowOf(url)?.draft} size={14} />}><IssueGlyph url={url} open={issueRow(url)?.open !== false} size={14} /></Show>#{url.split("/").pop()}
                    </button>
                    <button class="pl-tab-x" title={t("탭 닫기")} aria-label={t("{name} 닫기", { name: `#${url.split("/").pop()}` })} onClick={() => closeTab(url)}><Icon name="x" size={12} /></button>
                  </div>
                )}
              </For>
            </div>
            <span class="spacer" data-tauri-drag-region />
            <Show when={!narrow()}>
              <button class="icon-btn sm" aria-pressed={pullWide()} title={pullWide() ? t("원래 크기로") : t("전체 화면으로")} aria-label={pullWide() ? t("원래 크기로") : t("전체 화면으로")} onClick={widen}><Icon name={pullWide() ? "compact" : "zoom"} size={15} /></button>
            </Show>
            <button class="icon-btn sm" title={t("패널 닫기")} aria-label={t("패널 닫기")} onClick={() => void shut()}><Icon name="panel" size={16} /></button>
            <Show when={paneCount() > 1}><PaneControls /></Show>
          </div>
          <Show when={cur()} keyed>{(url) => (isIssue(url) ? <IssueView url={url} /> : <Pull url={url} />)}</Show>
        </aside>
      </Show>
    </div>
  );
}

const LOUD = new Set<Wait>(["bad", "conflict", "ask", "run", "ready"]);

function PullItem(props: { r: PullRow; on: boolean; open: () => void }) {
  const r = () => props.r;
  return (
    <button class="pulls-row" classList={{ on: props.on }} aria-current={props.on} onClick={props.open} onContextMenu={linkMenu(r().url)}>
      <StateGlyph state={r().state} draft={r().draft} conflict={r().conflict} />
      <span class="pulls-lines">
        <span class="pulls-one">
          <span class="pulls-title">{r().title}</span>
          <span class="pulls-num">#{r().number}</span>
        </span>
        <span class="pulls-two">{[r().repo, r().group === "mine" ? "" : r().author, ago(r().at)].filter(Boolean).join(" · ")}</span>
      </span>
      <Show when={LOUD.has(waitOf(r()) ?? "ok")}><Waiting r={r()} /></Show>
    </button>
  );
}

function Filters(props: { rows: PullRow[]; f: PullFilter; set: (f: PullFilter) => void }) {
  let host!: HTMLDivElement;
  const [on, setOn] = createSignal(false);
  const n = () => filtersOn(props.f);
  const put = (some: Partial<PullFilter>) => props.set({ ...props.f, ...some });
  const authors = () => [...new Set([...(props.f.author ? [props.f.author] : []), ...props.rows.map((r) => r.author)])];
  const labels = () => [...new Set([...props.f.labels, ...props.rows.flatMap((r) => r.labels.map((l) => l.name))])];
  const away = (e: PointerEvent) => !host.contains(e.target as Node) && setOn(false);
  onMount(() => document.addEventListener("pointerdown", away));
  onCleanup(() => document.removeEventListener("pointerdown", away));
  const Line = (p: { name: string; children: JSX.Element }) => <div class="pl-filter-line"><span>{p.name}</span><div>{p.children}</div></div>;
  const Seg = <K extends string>(p: { all: [K, string][]; at: K; pick: (k: K) => void }) => <div class="seg sm"><For each={p.all}>{([k, label]) => <button aria-pressed={p.at === k} classList={{ on: p.at === k }} onClick={() => p.pick(k)}>{t(label)}</button>}</For></div>;
  return (
    <div
      class="pl-filter-at"
      ref={host}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !on()) return;
        e.preventDefault();
        e.stopPropagation();
        setOn(false);
        host.querySelector<HTMLElement>(":scope > .btn")?.focus();
      }}
    >
      <button class="btn" classList={{ on: n() > 0 }} aria-expanded={on()} aria-label={t("필터")} title={t("필터")} onClick={() => setOn(!on())}><Icon name="filter" size={16} /><Show when={n()}><b>{n()}</b></Show></button>
      <Show when={on()}>
        <div class="pl-filter" role="dialog" aria-label={t("필터")}>
          <Line name={t("상태")}><Seg all={[["open", "열림"], ["closed", "닫힘"], ["merged", "병합됨"], ["all", "모두"]]} at={props.f.state} pick={(state) => put({ state })} /></Line>
          <Line name={t("누구 것")}><Seg all={[["all", "모두"], ["review", "내 리뷰"], ["mine", "내 PR"]]} at={props.f.who} pick={(who) => put({ who })} /></Line>
          <Line name={t("검사")}><Seg all={[["", "모두"], ["ok", "통과"], ["bad", "실패"], ["run", "도는 중"]]} at={props.f.checks} pick={(checks) => put({ checks })} /></Line>
          <Show when={authors().length > 1}>
            <Line name={t("올린 사람")}><For each={authors()}>{(a) => <button class="pl-chip" aria-pressed={props.f.author === a} classList={{ on: props.f.author === a }} onClick={() => put({ author: props.f.author === a ? "" : a })}><Face who={a} size={14} />{a}</button>}</For></Line>
          </Show>
          <Show when={labels().length}>
            <Line name={t("라벨")}><For each={labels()}>{(l) => <button class="pl-chip" aria-pressed={props.f.labels.includes(l)} classList={{ on: props.f.labels.includes(l) }} onClick={() => put({ labels: props.f.labels.includes(l) ? props.f.labels.filter((x) => x !== l) : [...props.f.labels, l] })}>{l}</button>}</For></Line>
          </Show>
          <Show when={n()}><button class="pl-filter-clear" onClick={() => (props.set(NO_FILTER), setOn(false))}>{t("필터 지우기")}</button></Show>
        </div>
      </Show>
    </div>
  );
}
