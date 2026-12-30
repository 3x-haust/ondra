import type { Permission } from "./types";
import { batch, createSignal, onCleanup, untrack } from "solid-js";
import { createStore } from "solid-js/store";
import * as L from "./layout";
import { logWarn } from "../lib/log";

export type View =
  | { name: "main"; project?: string }
  | { name: "task"; id: string }
  | { name: "board" }
  | { name: "devices"; device?: string }
  | { name: "prs"; url?: string }
  | { name: "memory" }
  | { name: "results"; id?: string }
  | { name: "agent" }
  | { name: "changes"; id: string; path?: string }
  | { name: "settings"; tab?: SettingsTab };

export type SettingsTab = "general" | "shortcuts" | "accounts" | "import" | "skills" | "agent-tools" | "hooks" | "tools" | "remote" | "secrets" | "routines" | "pet" | "agent" | "services" | "lab";
export type PanelTab = "new" | "flow" | "side" | "artifacts" | "changes" | "pr" | "files" | "terminal" | "browser" | "overview" | "preview" | "reverse" | "issues" | "device";

export interface Draft {
  project?: string;
  from?: View;
  permission?: Permission;
  pinned?: boolean;
}
export interface PaneState {
  view: View;
  past: View[];
  ahead: View[];
  draft?: Draft | null;
  fresh?: boolean;
  depth?: number;
}
export type PaneLayout = L.Layout<PaneState>;
export const blankPane = (v: View = { name: "main" }): PaneState => ({ view: v, past: [], ahead: [] });
let paneSeq = 1;
export const newPaneId = () => `p${Date.now().toString(36)}${(++paneSeq).toString(36)}`;
const [layout, setLayoutShown] = createSignal<PaneLayout>(L.single("p1", blankPane()));
const [view, setViewShown] = createSignal<View>({ name: "main" });
export { layout, view };

export interface WorkTab {
  id: string;
  layout: PaneLayout;
}
let workSeq = 1;
const newWorkId = () => `w${Date.now().toString(36)}${(++workSeq).toString(36)}`;
const [workTabs, setWorkTabsShown] = createSignal<WorkTab[]>([{ id: "w1", layout: layout() }]);
const [workTab, setWorkTabShown] = createSignal("w1");
export { workTab, workTabs };
export const focusId = () => layout().focus;
export const paneCount = () => Object.keys(layout().panes).length;
export const paneState = (id: string): PaneState | undefined => layout().panes[id];
export function setLayout(l: PaneLayout) {
  const was = layout();
  const before = was.panes[was.focus]?.view;
  const to = l.panes[l.focus].view;
  if (to !== before || l.focus !== was.focus) {
    enterPlace(to);
  }
  batch(() => {
    setLayoutShown(l);
    setViewShown(to);
    setWorkTabsShown((list) => list.map((x) => (x.id === workTab() ? { ...x, layout: l } : x)));
  });
}
export function setWorkTabs(list: WorkTab[], active: string) {
  const on = list.find((x) => x.id === active) ?? list[0];
  if (!on) return;
  usedAt.set(on.id, ++use);
  batch(() => {
    setWorkTabsShown(list);
    setWorkTabShown(on.id);
    setLayout(on.layout);
  });
}
export const selectTab = (id: string) => id !== workTab() && setWorkTabs(workTabs(), id);
const TABS = 8;
const usedAt = new Map<string, number>();
let use = 0;
function roomFor(list: WorkTab[]): WorkTab[] {
  if (list.length < TABS) return list;
  const spare = list.filter((x) => x.id !== workTab() && Object.keys(x.layout.panes).length < 2 && !Object.values(x.layout.panes).some((p) => p.draft));
  const drop = new Set(spare.sort((a, b) => (usedAt.get(a.id) ?? 0) - (usedAt.get(b.id) ?? 0)).slice(0, list.length - TABS + 1).map((x) => x.id));
  return list.filter((x) => !drop.has(x.id));
}
export function addTab(p: PaneState, l: PaneLayout = L.single(newPaneId(), p)): string {
  const list = workTabs();
  const id = newWorkId();
  setWorkTabs([...roomFor(list), { id, layout: l }], id);
  return id;
}
const closedTabs: PaneLayout[] = [];
export const canReopenTab = () => closedTabs.length > 0;
export function reopenTab() {
  const l = closedTabs.pop();
  if (l) addTab(blankPane(), l);
}
const emptyTab = (l: PaneLayout) => Object.values(l.panes).every((p) => !!p.draft);
export const canCloseTab = () => workTabs().length > 1 || !emptyTab(layout());
export function closeTab(id = workTab()) {
  const list = workTabs();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return false;
  const gone = list[i].layout;
  if (list.length < 2 && emptyTab(gone)) return false;
  if (!emptyTab(gone)) closedTabs.push(gone);
  if (closedTabs.length > 20) closedTabs.shift();
  const rest = list.filter((x) => x.id !== id);
  if (!rest.length) {
    const next = newWorkId();
    setWorkTabs([{ id: next, layout: L.single(newPaneId(), { ...blankPane(), draft: {}, fresh: true }) }], next);
  } else setWorkTabs(rest, id === workTab() ? rest[Math.min(i, rest.length - 1)].id : workTab());
  return true;
}
export function stepTab(dir: 1 | -1) {
  const list = workTabs();
  const i = list.findIndex((x) => x.id === workTab());
  selectTab(list[(i + dir + list.length) % list.length].id);
}
function updatePane(id: string, f: (p: PaneState) => PaneState) {
  const l = layout();
  const p = l.panes[id];
  if (p) setLayout({ ...l, panes: { ...l.panes, [id]: f(p) } });
}

const HISTORY = 50;
const DIVE = 400;
let dovAt = -DIVE;
export const setDive = (inside: boolean) => void (dovAt = inside ? performance.now() : -DIVE);
const diving = () => performance.now() - dovAt < DIVE;
export const deeper = (p?: PaneState): Partial<PaneState> => (diving() && p ? { past: [...p.past, p.view].slice(-HISTORY), depth: (p.depth ?? 0) + 1 } : {});
const samePlace = (a: View, b: View) =>
  a.name === b.name && (a.name === "task" || a.name === "main" ? JSON.stringify(a) === JSON.stringify(b) : a.name === "changes" ? a.id === (b as { id: string }).id : true);
export function setPaneView(id: string, v: View) {
  const p = layout().panes[id];
  if (!p || JSON.stringify(p.view) === JSON.stringify(v)) return;
  const prev = p.view;
  updatePane(id, (p) =>
    samePlace(prev, v)
      ? { ...p, view: v, draft: null, fresh: false }
      : p.draft && p.fresh && p.depth
        ? { ...p, view: v, ahead: [], draft: null, fresh: false }
        : { ...p, view: v, past: [...p.past, prev].slice(-HISTORY), ahead: [], draft: null, fresh: false, depth: diving() && !p.draft ? (p.depth ?? 0) + 1 : 0 },
  );
}
export function shownIn(v: View, except = layout().focus): string | undefined {
  if (v.name === "settings") return undefined;
  const l = layout();
  return L.leaves(l.root).find((id) => {
    const p = l.panes[id];
    if (id === except || p.draft) return false;
    if (v.name === "task" || v.name === "main" || v.name === "changes") return p.view.name === v.name && samePlace(p.view, v);
    return p.view.name === v.name;
  });
}
export function setView(v: View) {
  const other = shownIn(v);
  if (other) {
    focusPane(other);
    return setPaneView(other, v);
  }
  setPaneView(layout().focus, v);
}
function paneIn(l: PaneLayout, v: View): string | undefined {
  const same = (p: PaneState) => {
    if (p.draft) return false;
    const have = v.name === "task" && p.view.name === "changes" ? ({ name: "task", id: p.view.id } as const) : p.view;
    return have.name === v.name && samePlace(have, v);
  };
  return same(l.panes[l.focus]) ? l.focus : L.leaves(l.root).find((id) => same(l.panes[id]));
}
let sameTalk: (from: View, to: View) => boolean = () => false;
export const setSameTalk = (f: typeof sameTalk) => void (sameTalk = f);
let typed: (pane: string) => boolean = () => false;
export const setTyped = (f: typeof typed) => void (typed = f);
export const paneTyped = (pane: string) => typed(pane);
const keepsTab = (id: string, p: PaneState, v: View) =>
  p.draft ? typed(id) : (p.view.name === "task" || p.view.name === "changes" || p.view.name === "main") && !sameTalk(p.view, v);
export function openView(v: View) {
  if (v.name === "settings") return setView(v);
  if (view().name === "settings") stepView(-1, (x) => x.name !== "settings");
  const here = workTabs().find((x) => x.id === workTab())!;
  for (const x of [here, ...workTabs().filter((x) => x !== here)]) {
    const pane = paneIn(x.layout, v);
    if (!pane) continue;
    selectTab(x.id);
    focusPane(pane);
    return setPaneView(pane, v);
  }
  const id = layout().focus;
  if (keepsTab(id, layout().panes[id], v)) addTab({ ...blankPane(v), ...deeper(layout().panes[id]) });
  else setPaneView(id, v);
}
export function stepView(dir: -1 | 1, ok: (v: View) => boolean = () => true) {
  const id = layout().focus;
  const p = layout().panes[id];
  const from = dir < 0 ? p.past : p.ahead;
  let i = from.length - 1;
  while (i >= 0 && !ok(from[i])) i--;
  if (i < 0) return false;
  const rest = from.slice(0, i);
  updatePane(id, (p) =>
    dir < 0
      ? { ...p, view: from[i], past: rest, ahead: [...p.ahead, p.view], draft: null, fresh: false, depth: Math.max(0, (p.depth ?? 0) - 1) }
      : { ...p, view: from[i], ahead: rest, past: [...p.past, p.view].slice(-HISTORY), draft: null, fresh: false, depth: p.depth ? p.depth + 1 : 0 },
  );
  return true;
}
export const canStep = (dir: -1 | 1) => {
  const p = layout().panes[layout().focus];
  return (dir < 0 ? p.past : p.ahead).length > 0;
};
export const newTaskOpen = () => layout().panes[layout().focus].draft ?? null;
export const paneDraft = (id: string) => layout().panes[id]?.draft ?? null;
export function setPaneDraft(id: string, d: Draft | null) {
  const p = layout().panes[id];
  if (p && (p.draft ?? null) !== d) updatePane(id, (p) => ({ ...p, draft: d, fresh: d ? p.fresh : false }));
}
export const setNewTaskOpen = (d: Draft | null) => setPaneDraft(layout().focus, d);

export function paneEl(id = layout().focus): HTMLElement | null {
  return typeof document === "undefined" ? null : document.querySelector<HTMLElement>(`[data-pane="${id}"]`);
}
export function inPane<T extends Element = HTMLElement>(sel: string, id?: string): T | null {
  if (typeof document === "undefined") return null;
  const el = paneEl(id);
  return el ? el.querySelector<T>(sel) : document.querySelector<T>(sel);
}

let roomOf: () => L.Room | null = () => null;
export const setPaneRoom = (f: () => L.Room | null) => void (roomOf = f);
export const paneRoom = () => roomOf();
let movedAt = 0;
export function focusPane(id: string) {
  const l = layout();
  if (!l.panes[id]) return;
  if (l.focus !== id) movedAt = Date.now();
  setLayout(L.focus(l, id));
}
export function splitPane(dir: L.Dir, p?: Partial<PaneState>, target = layout().focus): string | null {
  const l = layout();
  if (p?.view && !p.draft) {
    const other = shownIn(p.view, "");
    if (other) return (focusPane(other), other);
  }
  const room = roomOf();
  if (room && !L.canSplit(l, target, dir, room)) {
    toast("창을 나눌 공간이 부족해요");
    return null;
  }
  const id = newPaneId();
  const pane: PaneState = p?.view ? { ...blankPane(p.view), ...p } : { ...blankPane(), draft: {}, fresh: true, ...p };
  setLayout(L.split(l, target, dir, id, pane));
  return id;
}
export function swapPane(dir: L.Dir, id = layout().focus) {
  const other = L.neighbour(layout().root, id, dir, false);
  if (!other) return false;
  focusPane(id);
  setLayout(L.swap(layout(), id, other));
  return true;
}
export const canSwapPane = (dir: L.Dir, id = layout().focus) => !!L.neighbour(layout().root, id, dir, false);
export function closePane(id = layout().focus) {
  const l = layout();
  if (L.leaves(l.root).length < 2) return false;
  setLayout(L.remove(l, id));
  return true;
}
export function gotoPane(to: L.Dir | "previous" | "next") {
  const l = layout();
  const id = to === "previous" || to === "next" ? L.step(l.root, l.focus, to === "next" ? 1 : -1) : L.neighbour(l.root, l.focus, to);
  if (id) focusPane(id);
  return !!id;
}
export const toggleZoom = () => setLayout(L.toggleZoom(layout()));
export const equalizePanes = (only?: string) => setLayout(L.equalize(layout(), only));
const RESIZE_STEP = 40;
export function resizePane(dir: L.Dir, px = RESIZE_STEP) {
  const room = roomOf() ?? { w: 1440, h: 900, gap: 0, minW: 0, minH: 0 };
  setLayout(L.resize(layout(), layout().focus, dir, px, room));
}
export function setSplitRatio(splitId: string, ratio: number) {
  setLayout(L.setRatio(layout(), splitId, ratio, roomOf() ?? undefined));
}
export const [memoryFocus, setMemoryFocus] = createSignal<string | null>(null);
export const [panelOpen, setPanelOpen] = createSignal(false);

export interface PTab {
  id: number;
  kind: PanelTab;
}
let tabSeq = 1;
const nextTab = () => (tabSeq = Math.max(tabSeq, ...untrack(ptabs).map((t) => t.id)) + 1);
export const [ptabs, setPtabs] = createSignal<PTab[]>([{ id: 1, kind: "new" }]);
export const [activeTab, setActiveTab] = createSignal(1);
export const panelTab = (): PanelTab => ptabs().find((t) => t.id === activeTab())?.kind ?? "new";
export function setPanelTab(kind: PanelTab) {
  const cur = ptabs().find((t) => t.id === activeTab());
  if (cur?.kind === kind) return;
  const have = ptabs().find((t) => t.kind === kind);
  if (have) return setActiveTab(have.id);
  if (cur?.kind === "new" && kind !== "new") {
    setPtabs((l) => l.map((t) => (t.id === cur.id ? { ...t, kind } : t)));
    return;
  }
  const id = nextTab();
  setPtabs((l) => [...l, { id, kind }]);
  setActiveTab(id);
}
export function turnPanelTab(kind: PanelTab) {
  const cur = ptabs().find((t) => t.id === activeTab());
  aim(kind);
  if (kind !== "terminal" || cur?.kind !== "new") return setPanelTab(kind);
  setPtabs((l) => l.map((t) => (t.id === cur.id ? { ...t, kind } : t)));
}
export const [panelAim, setPanelAim] = createSignal<{ kind: PanelTab; at: number }>({ kind: "new", at: 0 });
const aim = (kind: PanelTab) => setPanelAim({ kind, at: Date.now() });
export const [agentShells, setAgentShells] = createSignal(false);
export function newPanelTab() {
  setPanelTab("new");
  aim("new");
  setPanelOpen(true);
}
export function closePanelTab(id: number) {
  const list = ptabs();
  const i = list.findIndex((t) => t.id === id);
  if (i < 0) return;
  const rest = list.filter((t) => t.id !== id);
  const shown = (t: PTab) => !place || tabFits(place, t.kind) !== "keep";
  const next = list.slice(i + 1).find(shown) ?? list.slice(0, i).reverse().find(shown);
  if (!next) {
    void closePanel().then(() => {
      if (panelOpen() || !ptabs().some((t) => t.id === id)) return;
      const fresh: PTab = { id: nextTab(), kind: "new" };
      setPtabs([...rest, fresh]);
      setActiveTab(fresh.id);
    });
    return;
  }
  setPtabs(rest);
  if (activeTab() === id) setActiveTab(next.id);
}

type Place = string;
const placeOf = (v: View): Place | null =>
  v.name === "task" ? v.id : v.name === "main" ? (v.project ? `main~${v.project}` : "main") : v.name === "results" ? "results" : null;
export const isMainPlace = (p: Place) => p === "main" || p.startsWith("main~");
let place: Place | null = "main";
const lastTab = new Map<Place, PanelTab>();
const openAt = new Map<Place, boolean>();
type TabFit = "use" | "keep" | "drop";
let tabFits: (place: Place, kind: PanelTab) => TabFit = () => "use";
export const setTabFits = (f: typeof tabFits) => void (tabFits = f);
export const hadTab = (p: Place) => lastTab.has(p);
let previewAt: Place | null = null;
export const previewPlace = () => previewAt;
function enterPlace(v: View) {
  const to = placeOf(v);
  if (!to || to === place) return;
  if (place) lastTab.set(place, panelTab());
  if (place) openAt.set(place, panelOpen());
  place = to;
  setPanelLeaving(false);
  setPanelOpen(openAt.get(to) ?? false);
  const cur = ptabs().find((t) => t.id === activeTab());
  const keep = ptabs().filter((t) => t.kind === "new" || tabFits(to, t.kind) !== "drop");
  if (keep.length !== ptabs().length) setPtabs(keep.length ? keep : [{ id: nextTab(), kind: "new" }]);
  const back = lastTab.get(to);
  if (back && back !== "new" && tabFits(to, back) === "use") return setPanelTab(back);
  if (cur && keep.includes(cur) && (cur.kind === "new" || tabFits(to, cur.kind) === "use")) return;
  setPanelTab("new");
}
export const [panelFile, setPanelFile] = createSignal<{ path: string; mode: "diff" | "file"; n: number } | null>(null);
let fileSeq = 0;
export const [panelShared, setPanelShared] = createSignal(false);
export function openPanel(tab: PanelTab, file?: string, mode: "diff" | "file" = tab === "files" ? "file" : "diff") {
  if (tab === "browser") setPanelShared(false);
  aim(tab);
  setPanelTab(tab);
  setPanelLeaving(false);
  setPanelOpen(true);
  if (file) setPanelFile({ path: file, mode, n: ++fileSeq });
}
export const [browserTarget, setBrowserTarget] = createSignal<string | null>(null);
export const [browserPage, setBrowserPage] = createSignal("");
export function openBrowser(url?: string) {
  if (url) setBrowserTarget(url);
  openPanel("browser");
  setPanelShared(true);
}
export const [previewPath, setPreviewPath] = createSignal<string | null>(null);
export function previewFile(path: string) {
  let p = path.replace(/^file:\/\//, "").replace(/:\d+(:\d+)?$/, "");
  if (/%[0-9a-f]{2}/i.test(p)) {
    try {
      p = decodeURIComponent(p);
    } catch {}
  }
  setPreviewPath(p.startsWith("~/") ? p : p);
  previewAt = placeOf(view());
  openPanel("preview");
}
export const [paletteOpen, setPaletteOpen] = createSignal(false);
export const [sheetsOpen, setSheetsOpen] = createSignal(0);
export const [paletteMode, setPaletteMode] = createSignal<"all" | "commands">("all");
export const [editing, setEditing] = createSignal<string | null>(null);
export const [sidebarHidden, setSidebarHidden] = createSignal(false);
export const [roomy, setRoomy] = createSignal(typeof window === "undefined" || window.innerWidth >= 1200);
if (typeof window !== "undefined") window.addEventListener("resize", () => setRoomy(window.innerWidth >= 1200));
export const panelShown = () => panelOpen() && placeOf(view()) !== null;
export const [panelLeaving, setPanelLeaving] = createSignal(false);
export const sidebarAway = () => sidebarHidden() || (crowded() && panelShown() && !panelLeaving());
export const [splitNeed, setSplitNeed] = createSignal(0);
const [winW, setWinW] = createSignal(typeof window === "undefined" ? 1440 : window.innerWidth);
if (typeof window !== "undefined") window.addEventListener("resize", () => setWinW(window.innerWidth));
const crowded = () => !roomy() || winW() - 320 - 440 - 32 < splitNeed();
export const [hoverTask, setHoverTask] = createSignal<string | null>(null);
export function hoverOn(id: () => string) {
  let mine: string | null = null;
  const leave = () => {
    if (mine !== null && hoverTask() === mine) setHoverTask(null);
    mine = null;
  };
  onCleanup(leave);
  return { onMouseEnter: () => setHoverTask((mine = id())), onMouseLeave: leave };
}
export function showSidebar() {
  setSidebarHidden(false);
  if (crowded()) closePanel();
}

export function toggleSidebar() {
  if (sidebarAway()) showSidebar();
  else setSidebarHidden(true);
}

const [front, setFront] = createSignal(typeof document === "undefined" || !document.hasFocus || document.hasFocus());
export { front as windowFront };
if (typeof window !== "undefined" && typeof document !== "undefined" && document.hasFocus) for (const e of ["focus", "blur"]) window.addEventListener(e, () => setFront(document.hasFocus()));

export const openTask = (id: string) => openView({ name: "task", id });
export const openChanges = (id: string, path?: string) => setView(path ? { name: "changes", id, path } : { name: "changes", id });
export const goMain = (project?: string) => {
  const v: View = project ? { name: "main", project } : { name: "main" };
  const p = layout().panes[layout().focus];
  if (p.draft && !typed(layout().focus) && !workTabs().some((x) => paneIn(x.layout, v)) && samePlace(p.view, v)) setPaneDraft(layout().focus, null);
  openView(v);
  setTimeout(() => inPane<HTMLTextAreaElement>("#main-input")?.focus(), 30);
};

export const [live, setLive] = createStore<Record<string, string>>({});

interface Toast {
  id: number;
  text: string;
  tone: "info" | "bad";
  action?: { label: string; run: () => void };
  stay?: boolean;
}
export const [toasts, setToasts] = createSignal<Toast[]>([]);
let seq = 0;
const timers = new Map<number, { ms: number; timer?: ReturnType<typeof setTimeout> }>();
export const dropToast = (id: number) => {
  clearTimeout(timers.get(id)?.timer);
  timers.delete(id);
  setToasts((t) => t.filter((x) => x.id !== id));
};
export function holdToast(id: number) {
  const t = timers.get(id);
  if (t) clearTimeout(t.timer);
}
export function releaseToast(id: number) {
  const t = timers.get(id);
  if (t) t.timer = setTimeout(() => dropToast(id), Math.min(t.ms, 2000));
}
export function toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"], opts: { stay?: boolean; ms?: number } = {}) {
  const id = ++seq;
  if (tone === "bad") logWarn("toast", text);
  for (const x of toasts()) if (!x.stay) (clearTimeout(timers.get(x.id)?.timer), timers.delete(x.id));
  setToasts((t) => [...t.filter((x) => x.stay), { id, text, tone, action, stay: opts.stay }]);
  if (!opts.stay) {
    const ms = opts.ms ?? (action || tone === "bad" ? 6000 : 3000);
    timers.set(id, { ms, timer: setTimeout(() => dropToast(id), ms) });
  }
  return id;
}

let leave: (() => Promise<unknown>) | null = null;
export const setPanelLeave = (f: (() => Promise<unknown>) | null) => (leave = f);
export const [panelWide, setPanelWide] = createSignal(false);
export async function closePanel() {
  if (!panelOpen()) return void setPanelWide(false);
  if (panelLeaving()) return;
  const f = leave;
  if (f) {
    setPanelLeaving(true);
    await f().catch(() => undefined);
  }
  batch(() => {
    if (!f || panelLeaving()) setPanelOpen(false);
    setPanelLeaving(false);
    setPanelWide(false);
  });
}
export function togglePanel() {
  if (panelOpen() && Date.now() - movedAt < 350) return;
  if (panelOpen()) void closePanel();
  else {
    if (!ptabs().length) setPanelTab("new");
    setPanelOpen(true);
  }
}

export const [jumpMsg, setJumpMsg] = createSignal<string>();
