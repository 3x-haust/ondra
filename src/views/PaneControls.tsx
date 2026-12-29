import { createSignal, onCleanup, Show } from "solid-js";
import * as L from "../state/layout";
import { canCloseTab, canSwapPane, closePane, closeTab, panelLeaving, panelShown, equalizePanes, focusPane, layout, paneCount, paneRoom, setPaneView, splitPane, swapPane, togglePanel, toggleZoom, view, type View } from "../state/ui";
import { withHint } from "../lib/shortcuts";
import { usePane } from "../state/panes";
import { projectById, state, taskById } from "../state/store";
import { shortcutHint } from "../lib/shortcuts";
import { Icon } from "../ui/Icon";
import { openMenuAt, type MenuEntry } from "../ui/taskMenu";
import { nextWaiting, stateMeta } from "./Sidebar";
import { t } from "../i18n";

const MAIN: View = { name: "main" };

function projectHere(): string | undefined {
  const v = view();
  const id = v.name === "main" ? v.project : v.name === "task" ? taskById(v.id)?.project : undefined;
  return id && projectById(id)?.space === state.space ? id : undefined;
}
export function splitNew(dir: L.Dir) {
  splitPane(dir, { view: MAIN, draft: { project: projectHere() }, fresh: true });
}
export const openInSplit = (id: string, dir: L.Dir = "right") => splitPane(dir, { view: { name: "task", id } });

const inPanel = () => !!document.activeElement?.closest?.(".panel");
const canCloseSplit = () => paneCount() > 1 && view().name !== "settings" && !inPanel();
export const canClosePane = () => canCloseSplit() || (paneCount() < 2 && view().name !== "settings" && !panelShown() && canCloseTab());
let closedAt = 0;
export function closeFocused() {
  if (paneCount() > 1 ? closePane() : closeTab()) closedAt = Date.now();
}
const ownClose = new Set<() => boolean>();
export function claimClose(f: () => boolean) {
  ownClose.add(f);
  onCleanup(() => ownClose.delete(f));
}
export const closedHere = () => void (closedAt = Date.now());
export function menuClose(): boolean {
  if (Date.now() - closedAt < 400) return true;
  for (const f of ownClose) if (f()) return closedHere(), true;
  if (!canClosePane()) return false;
  closeFocused();
  return true;
}

export function needs(id: string): "ask" | "bad" | "review" | null {
  const v = layout().panes[id]?.view;
  const x = v?.name === "task" ? taskById(v.id) : undefined;
  if (!x) return null;
  const tone = stateMeta(x).tone;
  return tone === "ask" || tone === "bad" || tone === "review" ? tone : null;
}
const shownTask = (id: string) => Object.values(layout().panes).some((p) => p.view.name === "task" && p.view.id === id);
function waitingElsewhere() {
  const x = nextWaiting(state.space);
  return x && !shownTask(x.id) ? x : undefined;
}
export const hasAttention = () => L.leaves(layout().root).some((id) => id !== layout().focus && !!needs(id)) || !!waitingElsewhere();
export function nextAttention() {
  const l = layout();
  const ids = L.leaves(l.root);
  const i = ids.indexOf(l.focus);
  for (let k = 1; k < ids.length; k++) {
    const id = ids[(i + k) % ids.length];
    if (needs(id)) return focusPane(id);
  }
  const x = waitingElsewhere();
  if (!x) return;
  const room = paneRoom();
  if (!room || L.canSplit(l, l.focus, "right", room)) openInSplit(x.id);
  else setPaneView(l.focus, { name: "task", id: x.id });
}

const [alone, setAlone] = createSignal(false);
export function PanelButton(props: { within?: boolean }) {
  const pane = usePane();
  const split = () => !!pane && paneCount() > 1;
  return (
    <Show when={props.within || ((!panelShown() || panelLeaving()) && (!split() || pane!.edge()))}>
      <button
        class="icon-btn panel-btn"
        classList={{ on: !!props.within }}
        data-shortcut="panel"
        data-keep-focus={split() || undefined}
        title={withHint(t("패널"), "panel")}
        aria-label={t("패널")}
        onClick={togglePanel}
      >
        <Icon name="panel" size={16} />
      </button>
    </Show>
  );
}

const SWAPS = [["Left", "left", "왼쪽 창과 자리 바꾸기"], ["Right", "right", "오른쪽 창과 자리 바꾸기"], ["Up", "up", "위 창과 자리 바꾸기"], ["Down", "down", "아래 창과 자리 바꾸기"]] as const;

export function PaneControls() {
  const pane = usePane();
  if (!pane) return null;
  const many = () => paneCount() > 1;
  const zoomed = () => many() && layout().zoom === pane.id;
  const items = (): MenuEntry[] => [
    { id: "right", label: t("오른쪽으로 나누기"), icon: "splitRight", kbd: shortcutHint("splitRight"), run: () => (focusPane(pane.id), splitNew("right")) },
    { id: "down", label: t("아래로 나누기"), icon: "splitDown", kbd: shortcutHint("splitDown"), run: () => (focusPane(pane.id), splitNew("down")) },
    ...(many()
      ? ([
          "sep",
          { id: "zoom", label: zoomed() ? t("확대 해제") : t("창 확대"), icon: "zoom", kbd: shortcutHint("zoomPane"), run: () => (focusPane(pane.id), toggleZoom()) },
          { id: "equal", label: t("창 크기 맞추기"), icon: "equal", kbd: shortcutHint("equalizePanes"), run: () => equalizePanes() },
          ...SWAPS.filter(([, dir]) => canSwapPane(dir, pane.id)).map(([k, dir, label]) => ({ id: `swap-${dir}`, label: t(label), icon: "swap", kbd: shortcutHint(`swapPane${k}`), run: () => swapPane(dir, pane.id) })),
          "sep",
          { id: "close", label: t("창 닫기"), icon: "x", kbd: shortcutHint("closePane"), run: () => closePane(pane.id) },
        ] as MenuEntry[])
      : []),
  ];
  return (
    <span class="pane-ctl">
      <Show when={zoomed()}>
        <button class="pane-state" onClick={() => toggleZoom()} title={`${t("확대 해제")} ${shortcutHint("zoomPane")}`.trim()}>
          <Icon name="zoom" size={12} />
          {t("확대됨")}
        </button>
      </Show>
      <Show when={many() && !layout().zoom && alone() && pane.focused()}>
        <span class="pane-state quiet">{t("창 {n}개 중 1개", { n: paneCount() })}</span>
      </Show>
      <span class="pane-tools">
        <button
          class="icon-btn"
          title={t("창 나누기")}
          aria-label={t("창 나누기")}
          aria-haspopup="menu"
          onClick={(e) => openMenuAt(`pane:${pane.id}`, items, e.currentTarget.getBoundingClientRect(), e.detail === 0)}
        >
          <Icon name="splitRight" size={16} />
        </button>
        <Show when={many()}>
          <button class="icon-btn" title={`${t("창 닫기")} ${shortcutHint("closePane")}`.trim()} aria-label={t("창 닫기")} onClick={() => closePane(pane.id)}>
            <Icon name="x" size={16} />
          </button>
        </Show>
      </span>
    </span>
  );
}

export type Zone = { pane: string; side: L.Dir | "middle" };
const [drag, setDrag] = createSignal<{ id: string; title: string; x: number; y: number } | null>(null);
const [zone, setZone] = createSignal<Zone | null>(null);
let zoneAt: (x: number, y: number) => Zone | null = () => null;
export const setZoneAt = (f: typeof zoneAt) => void (zoneAt = f);
export { drag, zone, setAlone };
export type SideDrop = { kind: "pin"; to: number } | { kind: "project"; id: string } | { kind: "unpin" };
const [sideDrop, setSideDrop] = createSignal<SideDrop | null>(null, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
let sidebar: { at: (id: string, x: number, y: number) => SideDrop | null; drop: (id: string, to: SideDrop) => void } | undefined;
export const setSidebarDrop = (f: typeof sidebar) => void (sidebar = f);
export { sideDrop };
export function startTaskDrag(e: PointerEvent, id: string, shows = id) {
  if (e.button !== 0 || e.metaKey || e.altKey || e.ctrlKey || e.shiftKey) return;
  const x0 = e.clientX;
  const y0 = e.clientY;
  const title = taskById(id)?.title ?? "";
  let on = false;
  const move = (m: PointerEvent) => {
    if (!on && Math.hypot(m.clientX - x0, m.clientY - y0) < 6) return;
    on = true;
    document.body.classList.add("pane-dragging");
    setDrag({ id, title, x: m.clientX, y: m.clientY });
    setZone(zoneAt(m.clientX, m.clientY));
    setSideDrop(sidebar?.at(id, m.clientX, m.clientY) ?? null);
  };
  const swallow = (c: MouseEvent) => (c.preventDefault(), c.stopPropagation());
  const cancel = (k: KeyboardEvent) => {
    if (k.key !== "Escape" || !on) return;
    k.preventDefault();
    k.stopPropagation();
    setZone(null);
    setSideDrop(null);
    up();
  };
  const up = () => {
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", up, true);
    window.removeEventListener("keydown", cancel, true);
    if (!on) return;
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    document.body.classList.remove("pane-dragging");
    const z = zone();
    const side = sideDrop();
    setDrag(null);
    setZone(null);
    setSideDrop(null);
    if (side) return sidebar?.drop(id, side);
    if (!z) return;
    const v: View = { name: "task", id: shows };
    if (z.side === "middle") {
      const other = Object.keys(layout().panes).find((p) => p !== z.pane && layout().panes[p].view.name === "task" && (layout().panes[p].view as { id: string }).id === shows);
      if (other) return focusPane(other);
      focusPane(z.pane);
      setPaneView(z.pane, v);
    } else splitPane(z.side, { view: v }, z.pane);
  };
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  window.addEventListener("keydown", cancel, true);
}
