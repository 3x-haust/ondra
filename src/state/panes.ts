import { type Accessor, createContext, createEffect, onCleanup, useContext } from "solid-js";
import * as L from "./layout";
import { layout, setLayout, view, type PaneLayout, type PaneState, type View } from "./ui";

interface PaneInfo {
  id: string;
  view: Accessor<View>;
  focused: Accessor<boolean>;
  edge: Accessor<boolean>;
}
export const PaneCtx = createContext<PaneInfo>();
export const usePane = () => useContext(PaneCtx);
export const useView = (): Accessor<View> => usePane()?.view ?? view;
export const usePaneFocused = (): Accessor<boolean> => usePane()?.focused ?? (() => true);

const KEY = "ondra.panes";
const NAMES = new Set(["main", "task", "board", "devices", "memory", "results", "changes"]);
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
  const draft = p.draft && typeof p.draft === "object" ? { project: typeof p.draft.project === "string" ? p.draft.project : undefined, from: ok(p.draft.from) ? p.draft.from : undefined } : null;
  return { view: p.view, past: list(p.past), ahead: list(p.ahead), draft, fresh: !!p.fresh && !!draft };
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

export function layoutOf(space: string, exists: (v: View) => boolean): PaneLayout | null {
  return L.parse(kept[space], (x) => paneFrom(x, exists));
}
export function keepLayout(space: string, l: PaneLayout) {
  kept[space] = storable(l);
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
  }
}

export function keepPanes(space: () => string, exists: (v: View) => boolean) {
  const back = layoutOf(space(), exists);
  if (back) setLayout(back);
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(() => {
    const l = layout();
    const sp = space();
    clearTimeout(timer);
    timer = setTimeout(() => keepLayout(sp, l), 300);
  });
  onCleanup(() => clearTimeout(timer));
}
