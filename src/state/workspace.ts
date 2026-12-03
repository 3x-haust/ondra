import { batch, createEffect, untrack } from "solid-js";
import { projectById, setSpace, state, taskById } from "./store";
import type { SpaceId } from "./types";
import { devicesIn } from "./devices";
import { splitSpaceId } from "./mirror";
import { activeTab, blankPane, layout, newPaneId, panelOpen, previewPath, ptabs, setActiveTab, setLayout, setPanelOpen, setPreviewPath, setPtabs, setView, view, type PTab, type View } from "./ui";
import * as L from "./layout";
import { keepLayout, layoutOf } from "./panes";

interface Place {
  panel: boolean;
  tabs: PTab[];
  tab: number;
  preview: string | null;
}
const KEY = "ondra.workspace";
const places: Record<string, Place> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
})();

export function carried(v: View, space: SpaceId): View {
  if (v.name === "task" || v.name === "changes") return taskById(v.id)?.space === space ? v : { name: "main" };
  if (v.name === "main") return v.project && projectById(v.project, space) ? v : { name: "main" };
  if (v.name === "results") return v.id ? { name: "results" } : v;
  if (v.name === "devices" && v.device) return devicesIn(space).some((d) => d.id === v.device) ? v : { name: "devices" };
  if (v.name === "agent") return splitSpaceId(space) ? { name: "main" } : v;
  return v;
}

const inSpace = (v: View, space: SpaceId) => (v.name === "agent" ? !splitSpaceId(space) : v.name === "task" || v.name === "changes" ? taskById(v.id)?.space === space : v.name === "main" && v.project ? projectById(v.project)?.space === space : true);

function spaceOfView(v: View): SpaceId | undefined {
  if (v.name === "task" || v.name === "changes") return taskById(v.id)?.space;
  if (v.name === "main" && v.project) return projectById(v.project)?.space;
  return undefined;
}

export function keepSpaces() {
  let here: View = view();
  createEffect(() => {
    const v = view();
    const sp = spaceOfView(v);
    if (sp && sp !== untrack(() => state.space)) untrack(() => switchSpace(sp, v, here));
    else here = v;
  });
}

export function switchSpace(id: SpaceId, then?: View, leaving: View = view()) {
  if (id === state.space) return void (then && setView(then));
  places[state.space] = { panel: panelOpen(), tabs: ptabs(), tab: activeTab(), preview: previewPath() };
  try {
    localStorage.setItem(KEY, JSON.stringify(places));
  } catch {}
  const p = places[id];
  const l = layout();
  const f = l.panes[l.focus];
  keepLayout(state.space, f.view === leaving ? l : { ...l, panes: { ...l.panes, [l.focus]: { ...f, view: leaving, past: f.past[f.past.length - 1] === leaving ? f.past.slice(0, -1) : f.past, ahead: [] } } });
  const there = layoutOf(id, (v) => inSpace(v, id));
  const split = (x: typeof l) => L.leaves(x.root).length > 1;
  batch(() => {
    setSpace(id);
    if (there && split(there)) {
      setLayout(there);
      if (then) setView(then);
    } else if (split(l)) setLayout(L.single(newPaneId(), blankPane(then ?? carried(leaving, id))));
    else setView(then ?? carried(leaving, id));
    if (p) {
      setPtabs(p.tabs?.length ? p.tabs : [{ id: 1, kind: "new" }]);
      setActiveTab(p.tab ?? p.tabs?.[0]?.id ?? 1);
      setPreviewPath(p.preview ?? null);
      setPanelOpen(!!p.panel);
    } else {
      setPanelOpen(false);
    }
  });
}
