import { type Accessor, createContext, createEffect, createSignal, onCleanup, useContext } from "solid-js";
import * as L from "./layout";
import { setWorkTabs, view, workTab, workTabs, type PaneLayout, type PaneState, type View, type WorkTab } from "./ui";

interface PaneInfo {
  id: string;
  view: Accessor<View>;
  focused: Accessor<boolean>;
  edge: Accessor<boolean>;
  shown: Accessor<boolean>;
}
export const PaneCtx = createContext<PaneInfo>();
export const usePane = () => useContext(PaneCtx);
export const useView = (): Accessor<View> => usePane()?.view ?? view;
export const usePaneShown = (): Accessor<boolean> => usePane()?.shown ?? (() => true);
export const usePaneFocused = (): Accessor<boolean> => usePane()?.focused ?? (() => true);

export const [tabsEnd, setTabsEnd] = createSignal<HTMLElement>();

const KEY = "ondra.panes";
const NAMES = new Set(["main", "task", "board", "devices", "prs", "memory", "results", "changes"]);
const read = (): Record<string, unknown> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") ?? {};
  } catch {
    return {};
  }
};
const kept: Record<string, unknown> = typeof localStorage === "undefined" ? {} : read();

function paneFrom(x: unknown, exists: (v: View) => boolean): PaneState | null {
  if (!x || typeof x !== "object") return null;
  const p = x as Partial<PaneState>;
  const ok = (v: unknown): v is View => !!v && typeof v === "object" && NAMES.has((v as View).name) && exists(v as View);
  if (!ok(p.view)) return null;
  const list = (l: unknown) => (Array.isArray(l) ? l.filter(ok).slice(-20) : []);
  const draft = p.draft && typeof p.draft === "object" ? { project: typeof p.draft.project === "string" ? p.draft.project : undefined, from: ok(p.draft.from) ? p.draft.from : undefined, permission: ["ask", "auto", "full"].includes(p.draft.permission ?? "") ? p.draft.permission : undefined } : null;
  const past = list(p.past);
  const depth = typeof p.depth === "number" ? Math.max(0, Math.min(Math.floor(p.depth) || 0, past.length)) : 0;
  return { view: p.view, past, ahead: list(p.ahead), draft, fresh: !!p.fresh && !!draft, ...(depth ? { depth } : {}) };
}
function storable(l: PaneLayout): PaneLayout {
  const panes = Object.fromEntries(
    Object.entries(l.panes).map(([id, p]) => {
      if (p.view.name !== "settings") return [id, { ...p, past: p.past.slice(-20), ahead: p.ahead.slice(-20) }];
      const back = [...p.past].reverse().find((v) => v.name !== "settings") ?? { name: "main" as const };
      return [id, { ...p, view: back, past: [], ahead: [] }];
    }),
  );
  return { ...l, panes };
}

export interface TabSet {
  tabs: WorkTab[];
  active: string;
}
export function tabsOf(space: string, exists: (v: View) => boolean): TabSet | null {
  const x = kept[space] as { tabs?: unknown; active?: unknown } | undefined;
  if (!x || typeof x !== "object") return null;
  const list = Array.isArray(x.tabs) ? x.tabs : [{ id: "w1", layout: x }];
  const tabs = list.flatMap((t: { id?: unknown; layout?: unknown }) => {
    const l = L.parse(t?.layout, (p) => paneFrom(p, exists));
    return l && typeof t.id === "string" ? [{ id: t.id, layout: l }] : [];
  });
  if (!tabs.length) return null;
  return { tabs, active: tabs.some((t) => t.id === x.active) ? (x.active as string) : tabs[0].id };
}
export function keepTabs(space: string, tabs: WorkTab[], active: string) {
  kept[space] = { tabs: tabs.map((t) => ({ id: t.id, layout: storable(t.layout) })), active };
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
  }
}

export function keepPanes(space: () => string, exists: (v: View) => boolean) {
  const back = tabsOf(space(), exists);
  if (back) setWorkTabs(back.tabs, back.active);
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const list = workTabs();
    const on = workTab();
    const sp = space();
    clearTimeout(timer);
    timer = setTimeout(() => keepTabs(sp, list, on), 300);
  });
  onCleanup(() => clearTimeout(timer));
}
