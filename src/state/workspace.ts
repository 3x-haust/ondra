import { batch, createEffect, untrack } from "solid-js";
import { projectById, setSpace, state, taskById } from "./store";
import type { SpaceId } from "./types";
import { devicesIn } from "./devices";
import { splitSpaceId } from "./mirror";
import { setSameTalk, activeTab, blankPane, layout, newPaneId, panelOpen, previewPath, ptabs, setActiveTab, openView, setPanelOpen, setPreviewPath, setPtabs, setView, setWorkTabs, view, workTab, workTabs, type PTab, type View, type WorkTab } from "./ui";
import * as L from "./layout";
import { keepTabs, tabsOf } from "./panes";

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
  if (v.name === "prs") return { name: "prs" };
  if (v.name === "devices" && v.device) return devicesIn(space).some((d) => d.id === v.device) ? v : { name: "devices" };
  if (v.name === "agent") return splitSpaceId(space) ? { name: "main" } : v;
  return v;
}

const inSpace = (v: View, space: SpaceId) => (v.name === "agent" ? !splitSpaceId(space) : v.name === "task" || v.name === "changes" ? taskById(v.id)?.space === space : v.name === "main" && v.project ? projectById(v.project)?.space === space : true);

const rootOf = (v: View) => {
  if (v.name !== "task" && v.name !== "changes") return undefined;
  let x = taskById(v.id);
  while (x?.parentId && taskById(x.parentId)) x = taskById(x.parentId);
  return x?.id;
};
setSameTalk((a, b) => !!rootOf(a) && rootOf(a) === rootOf(b));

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
  if (id === state.space) return void (then && openView(then));
  places[state.space] = { panel: panelOpen(), tabs: ptabs(), tab: activeTab(), preview: previewPath() };
  try {
    localStorage.setItem(KEY, JSON.stringify(places));
  } catch {}
  const p = places[id];
  const l = layout();
  const f = l.panes[l.focus];
  const strayed = f.view !== leaving;
  const left = strayed ? { ...l, panes: { ...l.panes, [l.focus]: { ...f, view: leaving, past: f.past[f.past.length - 1] === leaving ? f.past.slice(0, -1) : f.past, ahead: [] } } } : l;
  const list = workTabs();
  if (strayed && list.length > 1 && !f.past.length) {
    const rest = list.filter((x) => x.id !== workTab());
    keepTabs(state.space, rest, rest[Math.max(0, list.findIndex((x) => x.id === workTab()) - 1)].id);
  } else keepTabs(state.space, list.map((x) => (x.id === workTab() ? { ...x, layout: left } : x)), workTab());
  const there = tabsOf(id, (v) => inSpace(v, id));
  const many = (x: WorkTab[]) => x.length > 1 || x.some((t) => L.leaves(t.layout.root).length > 1);
  batch(() => {
    setSpace(id);
    if (there && many(there.tabs)) {
      setWorkTabs(there.tabs, there.active);
      if (then) openView(then);
    } else if (many(list)) setWorkTabs([{ id: "w1", layout: L.single(newPaneId(), blankPane(then ?? carried(leaving, id))) }], "w1");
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
