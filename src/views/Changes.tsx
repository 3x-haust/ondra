import { revealLabel } from "../lib/native";
import { createEffect, createMemo, createResource, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense, type JSX } from "solid-js";
import { taskById } from "../state/store";
import { kept, ofJob, scrollKept } from "../state/viewState";
import type { Task } from "../state/types";
import { openTask, setPaneView, shownIn } from "../state/ui";
import { usePane, usePaneFocused, useView } from "../state/panes";
import { discarded } from "../state/progress";
import { expand } from "../engine/rpc";
import type { FileAt } from "../lib/native";
import { editorOn, fileAtRev, mergedIn, revealOn, srcOf } from "../engine/far";
import { ignoredKey, matchesShortcut, withHint } from "../lib/shortcuts";
import { useChanges } from "../ui/Review";
import {
  buildTree, capText, changedFiles, closeTab, cycleTab, fileOrder, folderKeys, foldersOf, listRows, MAX_LINES, openTab, pinTab, splitPath, stepAcross, stepFile,
  treeRows, type ChangedFile, type FileStatus, type Row, type Tab,
} from "../ui/diffModel";
import type { DiffApi } from "../ui/DiffEditor";
import { copyPath as copy, OpenWith } from "../ui/FileBar";
import { Icon } from "../ui/Icon";
import { openImage } from "../ui/Lightbox";
import { openMenuAt, type MenuEntry } from "../ui/taskMenu";
import { claimClose, closedHere, openInSplit, PaneControls } from "./PaneControls";
import { PageBar } from "./PageBar";
import { t } from "../i18n";
import { Empty } from "../ui/kit";

const DiffEditor = lazy(() => import("../ui/DiffEditor").then((m) => ({ default: m.DiffEditor })));

const STATUS: Record<FileStatus, string> = { A: "추가됨", M: "수정됨|status", D: "삭제됨", R: "이름 바뀜", U: "추적 안 됨" };

interface Prefs {
  view: "tree" | "list";
  collapse: boolean;
  wrap: boolean;
  scm: { wide: boolean; narrow: boolean };
  scmWidth: number;
}
const PREFS = "ondra.changes";
const DEFAULTS: Prefs = { view: "tree", collapse: true, wrap: false, scm: { wide: true, narrow: false }, scmWidth: 260 };
function readPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS) ?? "{}") ?? {};
    return { ...DEFAULTS, ...p, scm: { ...DEFAULTS.scm, ...p.scm } };
  } catch {
    return DEFAULTS;
  }
}
function keepPrefs(p: Prefs) {
  try {
    localStorage.setItem(PREFS, JSON.stringify(p));
  } catch {
  }
}
const NARROW = 720;


const IMG = /\.(png|jpe?g|gif|webp|ico|svg|avif|bmp)$/i;
const Lines = (props: { add: number; del: number }) => (
  <span class="cg-lines">
    <Show when={props.add}><span class="add">+{props.add}</span></Show>
    <Show when={props.del}><span class="del">−{props.del}</span></Show>
  </span>
);

export function ChangesView() {
  const v = useView();
  const task = () => {
    const x = v();
    return x.name === "changes" ? taskById(x.id) : undefined;
  };
  return (
    <Show when={task()} keyed fallback={<div class="view cg-view"><Empty>{t("작업이 없어요")}</Empty></div>}>
      {(x) => <Body t={x} />}
    </Show>
  );
}

interface Source {
  cwd: string;
  root: string;
  from: string | null;
  to: string | null;
  files: ChangedFile[];
}
const MISSING: FileAt = { text: null, size: 0, binary: false, missing: true, cut: false };
type Sides = { key: string; path: string; binary: true } | { key: string; path: string; binary: false; a: string; b: string; cut: boolean; unread: boolean };
const readable = (s: Sides) => (s.binary ? undefined : s);

function Body(props: { t: Task }) {
  const pane = usePane();
  const focused = usePaneFocused();
  const v = useView();
  const w = () => props.t.worktree;
  const gone = () => discarded(props.t);
  const merged = () => w()?.state === "merged";
  const mergedRoot = () => props.t.host && w()!.sub ? `${w()!.repo}/${w()!.sub}` : w()!.repo;

  const [live, refetch] = useChanges(() => props.t, () => !gone() && !merged());
  const [mergedData] = createResource(
    () => (merged() && w() ? ([mergedRoot(), w()!.branch, w()!.into, w()!.base, props.t.host] as const) : false),
    ([repo, branch, into, base, host]) => mergedIn(host, repo, branch, into, base).catch(() => null),
  );
  const source = createMemo<Source | null | undefined>(() => {
    if (gone()) return null;
    if (merged()) {
      const m = mergedData();
      if (m === undefined) return undefined;
      return m && { cwd: mergedRoot(), root: mergedRoot(), from: m.from, to: m.to, files: changedFiles(m.changes.files, m.changes.patch) };
    }
    const d = live();
    if (!d) return undefined;
    if (!d.isRepo) return null;
    const open = w()?.state === "open";
    return { cwd: expand(props.t.cwd), root: open && !props.t.host ? expand(w()!.path) : expand(props.t.cwd), from: open ? w()!.base : "HEAD", to: null, files: changedFiles(d.files, d.patch) };
  });
  const why = () =>
    gone() ? t("버린 작업이라 볼 변경 사항이 없어요") : merged() ? t("병합된 변경을 찾지 못했어요") : live()?.isRepo === false ? t("git 저장소가 아니라 비교할 수 없어요") : "";
  const files = () => source()?.files ?? [];

  const [prefs, setPrefs] = createSignal(readPrefs());
  const set = (p: Partial<Prefs>) => setPrefs({ ...prefs(), ...p });
  createEffect(() => keepPrefs(prefs()));
  let root!: HTMLDivElement;
  const [width, setWidth] = createSignal(1200);
  const narrow = () => width() < NARROW;
  onMount(() => {
    setWidth(root.clientWidth);
    const ro = new ResizeObserver(() => setWidth(root.clientWidth));
    ro.observe(root);
    onCleanup(() => ro.disconnect());
  });
  const scmShown = () => (narrow() ? prefs().scm.narrow : prefs().scm.wide);
  const toggleScm = () => set({ scm: { ...prefs().scm, [narrow() ? "narrow" : "wide"]: !scmShown() } });
  const scmWidth = () => Math.max(170, Math.min(prefs().scmWidth, Math.round(width() * 0.5)));

  const tree = createMemo(() => buildTree(files()));
  const [shut, setShut] = kept<string[]>(() => ofJob(props.t.id, "changes.closed"), []);
  const closed = createMemo<ReadonlySet<string>>(() => new Set(shut()));
  const setClosed = (s: ReadonlySet<string>) => setShut([...s]);
  const rows = createMemo<Row[]>(() => (prefs().view === "tree" ? treeRows(tree(), closed()) : listRows(files())));
  const order = createMemo(() => fileOrder(files(), prefs().view));
  const toggleDir = (key: string, open?: boolean) => {
    const next = new Set(closed());
    if (open ?? next.has(key)) next.delete(key);
    else next.add(key);
    setClosed(next);
  };
  const collapseAll = () => setClosed(new Set(folderKeys(tree())));
  const [focusRow, setFocusRow] = createSignal("");
  let treeEl: HTMLDivElement | undefined;

  const [tabs, setTabs] = createSignal<Tab[]>([]);
  const [active, setActive] = createSignal<string>();
  const tab = () => tabs().find((x) => x.path === active());
  const fileOf = (path: string): ChangedFile => files().find((f) => f.path === path) ?? { path, status: "M", add: 0, del: 0, binary: false };
  const current = () => (tab() ? fileOf(tab()!.path) : undefined);
  const [start, setStart] = createSignal<"first" | "last">("first");
  let api: DiffApi | undefined;
  let groupEl: HTMLDivElement | undefined;

  function open(f: ChangedFile, o: { pin?: boolean; focus?: boolean; at?: "first" | "last" } = {}) {
    const r = openTab(tabs(), active(), { path: f.path }, o.pin);
    setStart(o.at ?? "first");
    setTabs(r.tabs);
    setActive(r.active);
    reveal(f.path);
    if (pane) setPaneView(pane.id, { name: "changes", id: props.t.id, path: f.path });
    if (o.focus) queueMicrotask(() => (api && hasDiff() ? api.focus() : groupEl?.focus()));
  }
  function close(key = active()) {
    if (!key) return;
    const had = !!groupEl?.contains(document.activeElement);
    const r = closeTab(tabs(), active(), key);
    setTabs(r.tabs);
    setActive(r.active);
    if (!r.active) treeEl?.focus({ preventScroll: true });
    else if (had) queueMicrotask(() => (groupEl?.contains(document.activeElement) ? undefined : api && hasDiff() ? api.focus() : groupEl?.focus()));
  }
  const show = (key: string | undefined) => {
    if (!key) return;
    setStart("first");
    setActive(key);
    reveal(key);
  };

  function reveal(path: string) {
    const folders = prefs().view === "tree" ? foldersOf(tree(), path) : [];
    if (folders.some((k) => closed().has(k))) {
      const next = new Set(closed());
      for (const k of folders) next.delete(k);
      setClosed(next);
    }
    setFocusRow(path);
    inSight(path);
  }
  const inSight = (key: string) =>
    queueMicrotask(() => {
      const el = treeEl?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
      if (!el || !treeEl) return;
      const top = el.offsetTop;
      if (top < treeEl.scrollTop) treeEl.scrollTop = top;
      else if (top + el.offsetHeight > treeEl.scrollTop + treeEl.clientHeight) treeEl.scrollTop = top + el.offsetHeight - treeEl.clientHeight;
    });

  const viewPath = () => {
    const x = v();
    return x.name === "changes" ? x.path : undefined;
  };
  createEffect(
    on([viewPath, () => files().length > 0], ([p, any]) => {
      if (!any) return;
      const f = (p && files().find((x) => x.path === p || p.endsWith(`/${x.path}`))) || (!tabs().length ? order()[0] : undefined);
      if (f && tab()?.path !== f.path) open(f);
    }),
  );

  const [sides] = createResource(
    () => {
      const x = tab();
      const s = source();
      return x && s ? { x, f: fileOf(x.path), s } : false;
    },
    async ({ x, f, s }): Promise<Sides> => {
      const key = x.path;
      if (f.binary) return { key, path: f.path, binary: true };
      const [a, b] = await Promise.all([
        f.status === "A" || f.status === "U" ? MISSING : fileAtRev(props.t.host, s.cwd, s.from, f.old ?? f.path).catch(() => MISSING),
        f.status === "D" ? MISSING : fileAtRev(props.t.host, s.cwd, s.to, f.path).catch(() => MISSING),
      ]);
      if (a.binary || b.binary) return { key, path: f.path, binary: true };
      const ca = capText(a.text ?? "", MAX_LINES, a.cut);
      const cb = capText(b.text ?? "", MAX_LINES, b.cut);
      return { key, path: f.path, binary: false, a: ca.text, b: cb.text, cut: ca.cut || cb.cut, unread: a.missing && b.missing };
    },
  );
  const shown = () => sides.latest;
  const [count, setCount] = createSignal({ cur: -1, total: 0 });
  const hasDiff = () => {
    const s = shown();
    return !!s && !s.binary && !s.unread;
  };

  function change(dir: 1 | -1) {
    if (hasDiff() && api) return void (dir > 0 ? api.next() : api.prev());
    edge(dir);
  }
  function edge(dir: 1 | -1) {
    const to = stepAcross(order(), tab()?.path, null, dir);
    if (to && "file" in to) open(to.file, { at: to.at });
  }
  const fileStep = (dir: 1 | -1) => {
    const f = stepFile(order(), tab()?.path, dir);
    if (f) open(f);
  };
  function keys(e: KeyboardEvent) {
    if (ignoredKey(e)) return;
    const act = (f: () => void) => (e.preventDefault(), f());
    if (matchesShortcut(e, "nextChange")) act(() => change(1));
    else if (matchesShortcut(e, "previousChange")) act(() => change(-1));
    else if (matchesShortcut(e, "nextFileChange")) act(() => fileStep(1));
    else if (matchesShortcut(e, "previousFileChange")) act(() => fileStep(-1));
    else if (tabs().length > 1 && matchesShortcut(e, "nextTab")) act(() => show(cycleTab(tabs(), active(), 1)));
    else if (tabs().length > 1 && matchesShortcut(e, "previousTab")) act(() => show(cycleTab(tabs(), active(), -1)));
    else if (active() && groupEl?.contains(e.target as Node) && matchesShortcut(e, "closePane")) act(() => (close(), closedHere()));
  }
  claimClose(() => focused() && !!active() && !!groupEl?.contains(document.activeElement) && (close(), true));
  onMount(() => {
    const run = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (id === "nextChange") change(1);
      else if (id === "previousChange") change(-1);
      else if (id === "nextFileChange") fileStep(1);
      else if (id === "previousFileChange") fileStep(-1);
    };
    root.addEventListener("cg-command", run);
    onCleanup(() => root.removeEventListener("cg-command", run));
  });

  let typed = "";
  let typedAt = 0;
  function treeKeys(e: KeyboardEvent) {
    if (ignoredKey(e) || e.metaKey || e.ctrlKey || e.altKey) return;
    const list = rows();
    const i = Math.max(0, list.findIndex((r) => r.key === focusRow()));
    const r = list[i];
    const move = (n: number) => {
      e.preventDefault();
      const to = list[Math.max(0, Math.min(list.length - 1, n))];
      if (to) setFocusRow(to.key), inSight(to.key);
    };
    const page = Math.max(1, Math.floor((treeEl?.clientHeight ?? 320) / 32) - 1);
    if (e.key === "ArrowDown") move(i + 1);
    else if (e.key === "ArrowUp") move(i - 1);
    else if (e.key === "PageDown") move(i + page);
    else if (e.key === "PageUp") move(i - page);
    else if (e.key === "Home") move(0);
    else if (e.key === "End") move(list.length - 1);
    else if (e.key === "ArrowRight" && r?.kind === "dir") {
      e.preventDefault();
      if (!r.open) toggleDir(r.key, true);
      else move(i + 1);
    } else if (e.key === "ArrowLeft" && r) {
      e.preventDefault();
      if (r.kind === "dir" && r.open) toggleDir(r.key, false);
      else if (r.parent) move(list.findIndex((x) => x.key === r.parent));
    } else if ((e.key === "Enter" || e.key === " ") && r) {
      e.preventDefault();
      if (r.file) open(r.file, { focus: e.key === "Enter" });
      else toggleDir(r.key);
    } else if (e.key.length === 1 && !e.shiftKey && /\S/.test(e.key)) {
      typed = Date.now() - typedAt > 700 ? e.key.toLowerCase() : typed + e.key.toLowerCase();
      typedAt = Date.now();
      const from = typed.length > 1 ? i : i + 1;
      const n = list.length;
      for (let k = 0; k < n; k++) {
        const x = list[(from + k) % n];
        if (x.name.toLowerCase().startsWith(typed)) return move((from + k) % n);
      }
    }
  }
  const takeKeys = (el: HTMLDivElement) => {
    treeEl = el;
    queueMicrotask(() => {
      const a = document.activeElement;
      if (focused() && (!a || a === document.body || !a.closest("input, textarea, [contenteditable], .palette, [role=dialog]"))) el.focus({ preventScroll: true });
    });
  };

  const full = (path: string) => (source() ? `${source()!.root}/${path}` : "");
  const fileItems = (f: ChangedFile): MenuEntry[] => [
    { id: "copy", label: t("경로 복사"), icon: "copy", run: () => void copy(full(f.path)) },
    { id: "copyRel", label: t("상대 경로 복사"), icon: "copy", run: () => void copy(f.path) },
    ...(f.status === "D"
      ? []
      : [
          "sep" as const,
          { id: "finder", label: props.t.host ? t("그 기기에서 위치 보기") : revealLabel(), icon: "folder", run: () => void revealOn(props.t.host, full(f.path)) },
          { id: "editor", label: props.t.host ? t("그 기기의 편집기에서 열기") : t("편집기에서 열기"), icon: "external", run: () => void editorOn(props.t.host, full(f.path)) },
        ]),
  ];
  const moreItems = (): MenuEntry[] => [
    { id: "collapse", label: t("바뀐 곳만 보기"), icon: "", checked: prefs().collapse, run: () => set({ collapse: !prefs().collapse }) },
    { id: "wrap", label: t("자동 줄 바꿈"), icon: "", checked: prefs().wrap, run: () => set({ wrap: !prefs().wrap }) },
  ];
  const tabItems = (x: Tab): MenuEntry[] => [
    { id: "close", label: t("닫기"), icon: "x", run: () => close(x.path) },
    { id: "others", label: t("다른 탭 닫기"), icon: "x", run: () => (setTabs([x]), setActive(x.path)) },
    { id: "all", label: t("모두 닫기"), icon: "x", run: () => (setTabs([]), setActive(undefined)) },
    ...(x.pinned ? [] : [{ id: "keep", label: t("계속 열어 두기"), icon: "pin", run: () => setTabs(pinTab(tabs(), x.path)) }]),
    "sep",
    ...fileItems(fileOf(x.path)),
  ];

  const nameOf = (path: string) => splitPath(path)[1];
  const dirOf = (path: string) => splitPath(path)[0];
  const [broken, setBroken] = createSignal<string>();
  const picture = () => {
    const f = current();
    return f && f.path !== broken() && !merged() && f.status !== "D" && IMG.test(f.path) ? full(f.path) : undefined;
  };
  const listItems = (): MenuEntry[] => [
    { id: "tree", label: t("폴더로 묶기"), icon: "", checked: prefs().view === "tree", run: () => set({ view: prefs().view === "tree" ? "list" : "tree" }) },
    ...(prefs().view === "tree" ? [{ id: "fold", label: t("모두 접기|scm"), icon: "collapseAll", run: collapseAll }] : []),
    ...(merged() ? [] : [{ id: "again", label: t("새로고침"), icon: "refresh", run: () => void refetch() }]),
  ];

  const chatBeside = () => !!shownIn({ name: "task", id: props.t.id }, pane?.id ?? "");
  const where = () => (merged() ? (w()?.into ? t("{into}에 병합됨", { into: w()!.into! }) : t("병합됨")) : "");

  function sashDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    const left = root.getBoundingClientRect().left;
    const move = (m: PointerEvent) => set({ scmWidth: Math.round(Math.max(170, Math.min(m.clientX - left, width() * 0.5))) });
    const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const act = (icon: string, label: string, run: (e: MouseEvent) => void, hint?: Parameters<typeof withHint>[1]): JSX.Element => (
    <button class="icon-btn sm" title={hint ? withHint(label, hint) : label} aria-label={label} onClick={run}>
      <Icon name={icon} size={16} />
    </button>
  );
  const menu = (id: string, label: string, items: () => MenuEntry[]) =>
    act("more", label, (e) => openMenuAt(id, items, (e.currentTarget as HTMLElement).getBoundingClientRect(), e.detail === 0));

  return (
    <div class="view cg-view" ref={root} classList={{ narrow: narrow() }} onKeyDown={keys}>
      <PageBar place="cg-view" class="cg-head">
        <h1 class="head-title">{props.t.title}</h1>
        <span class="cg-here">{t("변경 사항")}</span>
        <Show when={where()}><span class="cg-pill">{where()}</span></Show>
        <span class="spacer" data-tauri-drag-region />
        <button class="icon-btn sm" classList={{ on: scmShown() }} aria-pressed={scmShown()} title={t("파일 목록")} aria-label={t("파일 목록")} onClick={toggleScm}>
          <Icon name="panelLeft" size={16} />
        </button>
        <Show when={!chatBeside()}>{act("message", t("대화 나란히"), () => openInSplit(props.t.id, "right"))}</Show>
        {act("x", t("작업 대화로"), () => openTask(props.t.id), "changesEditor")}
        <PaneControls />
      </PageBar>
      <Show when={source() !== undefined} fallback={<Empty />}>
        <Show when={source() && files().length} fallback={<Empty>{why() || t("변경 없음")}</Empty>}>
          <div class="cg-body">
            <Show when={scmShown()}>
              <aside class="scm" style={{ width: `${scmWidth()}px` }} aria-label={t("파일 목록")}>
                <div class="scm-title">
                  <span>{t("파일 {n}개", { n: files().length })}</span>
                  <span class="spacer" />
                  {menu("cg-list", t("더 보기"), listItems)}
                </div>
                <div
                  class="scm-tree"
                  ref={(el) => (takeKeys(el), scrollKept(() => ofJob(props.t.id, "changes/tree"))(el))}
                  tabIndex={0}
                  role="tree"
                  aria-label={t("변경 사항")}
                  aria-activedescendant={`cg-row-${focusRow()}`}
                  onKeyDown={treeKeys}
                >
                  <For each={rows()}>
                    {(r) => {
                      const selected = () => !!r.file && r.file.path === tab()?.path;
                      return (
                        <div
                          id={`cg-row-${r.key}`}
                          data-key={r.key}
                          class="scm-row"
                          classList={{ file: !!r.file, sel: selected(), focus: focusRow() === r.key, gone: r.file?.status === "D" }}
                          style={{ "padding-left": `calc(var(--s-8) + ${r.depth} * var(--s-16))` }}
                          role="treeitem"
                          aria-level={r.depth + 1}
                          aria-expanded={r.kind === "dir" ? !!r.open : undefined}
                          aria-selected={selected()}
                          title={r.file ? (r.file.old ? `${r.file.old} → ${r.file.path}` : r.file.path) + ` • ${t(STATUS[r.file.status])}` : undefined}
                          onMouseDown={(e) => e.button === 0 && e.detail === 1 && setFocusRow(r.key)}
                          onClick={(e) => {
                            treeEl?.focus({ preventScroll: true });
                            if (e.detail > 1) return;
                            if (r.file) open(r.file);
                            else toggleDir(r.key);
                          }}
                          onDblClick={() => r.file && open(r.file, { pin: true, focus: true })}
                          onContextMenu={(e) => {
                            if (!r.file) return;
                            e.preventDefault();
                            setFocusRow(r.key);
                            const f = r.file;
                            openMenuAt(`cg:${f.path}`, () => fileItems(f), e);
                          }}
                        >
                          <Icon name={r.file ? (IMG.test(r.name) ? "image" : "file") : r.open ? "down" : "chevron"} size={16} />
                          <span class="scm-name">{r.name}</span>
                          <Show when={r.dir}><span class="scm-dir">{r.dir}</span></Show>
                          <span class="spacer" />
                          <Show when={r.file}>{(f) => <Lines add={f().add} del={f().del} />}</Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </aside>
              <div class="cg-vsash" role="separator" aria-orientation="vertical" aria-label={t("파일 목록 너비")} onPointerDown={sashDown} onDblClick={() => set({ scmWidth: DEFAULTS.scmWidth })} />
            </Show>
            <section class="eg" ref={groupEl} tabIndex={-1} aria-label={t("편집기")}>
              <Show when={tab()} fallback={<Empty>{t("볼 파일을 골라 주세요")}</Empty>}>
                {(x) => (
                  <>
                    <div class="eg-bar">
                      <Show
                        when={tabs().length > 1}
                        fallback={
                          <div class="eg-file" title={full(x().path)}>
                            <Show when={dirOf(x().path)}><span class="eg-dir">{dirOf(x().path)}/</span></Show>
                            <span class="eg-name">{nameOf(x().path)}</span>
                          </div>
                        }
                      >
                        <div class="eg-tabs" role="tablist">
                          <For each={tabs()}>
                            {(y) => (
                              <div
                                class="eg-tab"
                                classList={{ active: y.path === active() }}
                                role="tab"
                                aria-selected={y.path === active()}
                                title={full(y.path)}
                                onClick={() => show(y.path)}
                                onDblClick={() => setTabs(pinTab(tabs(), y.path))}
                                onAuxClick={(e) => e.button === 1 && close(y.path)}
                                onContextMenu={(e) => (e.preventDefault(), openMenuAt(`cg-tab:${y.path}`, () => tabItems(y), e))}
                              >
                                <span class="eg-tab-label">{nameOf(y.path)}</span>
                                <button
                                  class="eg-tab-x"
                                  title={y.path === active() ? withHint(t("닫기"), "closePane") : t("닫기")}
                                  aria-label={t("닫기")}
                                  onClick={(e) => (e.stopPropagation(), close(y.path))}
                                >
                                  <Icon name="x" size={14} />
                                </button>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                      <Show when={hasDiff() && count().total > 1}>
                        <span class="eg-count">{Math.max(0, count().cur) + 1}/{count().total}</span>
                        {act("arrowUp", t("이전 변경"), () => change(-1), "previousChange")}
                        {act("arrowDown", t("다음 변경"), () => change(1), "nextChange")}
                      </Show>
                      <Show when={current()?.status !== "D"}><OpenWith path={full(x().path)} host={props.t.host} /></Show>
                      {menu("cg-more", t("더 보기"), moreItems)}
                    </div>
                    <Show when={shown() && readable(shown()!)?.cut}><div class="eg-note">{t("파일이 커서 일부만 보여요")}</div></Show>
                    <div class="eg-body">
                      <Show when={shown()} fallback={<Empty />}>
                        {(s) => (
                          <Show
                            when={readable(s())}
                            fallback={
                              <Show when={picture()} fallback={<Empty>{current()?.status === "D" ? t("삭제된 파일이에요") : t("미리 볼 수 없는 파일이에요")}</Empty>}>
                                {(at) => <div class="fv-img eg-img"><img src={srcOf(at(), props.t.host)} alt={nameOf(at())} onError={() => setBroken(current()?.path)} onClick={() => openImage(at(), [at()], props.t.host)} /></div>}
                              </Show>
                            }
                          >
                            {(d) => (
                              <Show when={!d().unread} fallback={<Empty>{t("내용을 읽지 못했어요")}</Empty>}>
                                <Suspense fallback={<Empty />}>
                                  <DiffEditor
                                    path={d().key}
                                    a={d().a}
                                    b={d().b}
                                    wrap={prefs().wrap}
                                    collapse={prefs().collapse}
                                    start={start()}
                                    onCount={(cur, total) => setCount({ cur, total })}
                                    onEdge={edge}
                                    onEscape={() => treeEl?.focus({ preventScroll: true })}
                                    ref={(x) => (api = x)}
                                  />
                                </Suspense>
                              </Show>
                            )}
                          </Show>
                        )}
                      </Show>
                    </div>
                  </>
                )}
              </Show>
            </section>
          </div>
        </Show>
      </Show>
    </div>
  );
}
