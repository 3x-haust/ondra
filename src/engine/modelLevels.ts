import { createStore } from "solid-js/store";

export interface EngineModel {
  id: string;
  reasoning?: boolean;
  map?: Record<string, string | null> | null;
}
export const PICKABLE = ["low", "medium", "high", "xhigh", "max"];

export function levelsOf(m: EngineModel): string[] | undefined {
  if (m.reasoning === undefined) return undefined;
  if (!m.reasoning) return [];
  const map = m.map ?? {};
  const sent = PICKABLE.flatMap((l): [string, string][] => {
    const v = map[l];
    return v === null || (v === undefined && (l === "xhigh" || l === "max")) ? [] : [[l, v ?? l]];
  });
  return sent.filter(([l, v]) => l === v || !sent.some(([k, w]) => w === v && (k === w || (k !== l && PICKABLE.indexOf(k) > PICKABLE.indexOf(l))))).map(([l]) => l);
}

const KEY = "ondra.levels.v1";
type Known = Record<string, Record<string, string[]>>;
const read = (): Known => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};
const [known, setKnown] = createStore<Known>(read());
export const engineLevels = (accountId: string | undefined, model: string | undefined): string[] | undefined => (accountId && model ? known[accountId]?.[model] : undefined);
export function keepLevels(accountId: string, list: EngineModel[]) {
  const rows = Object.fromEntries(list.flatMap((m) => {
    const l = levelsOf(m);
    return l ? [[m.id, l]] : [];
  }));
  if (!Object.keys(rows).length) return;
  setKnown({ [accountId]: rows });
  try {
    localStorage.setItem(KEY, JSON.stringify(known));
  } catch {
  }
}
