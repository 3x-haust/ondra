export type Point = [number, number];
export interface Binding { elementId: string; focus: number; gap: number; [k: string]: unknown }
export interface El {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text?: string;
  originalText?: string;
  containerId?: string | null;
  boundElements?: { id: string; type: string }[] | null;
  startBinding?: Binding | null;
  endBinding?: Binding | null;
  points?: Point[];
  version?: number;
  isDeleted?: boolean;
  [k: string]: unknown;
}
export interface Scene {
  source: string;
  elements: El[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

export const isDrawing = (path: string) => /\.excalidraw$/i.test(path);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const SOURCE = "https://excalidraw.com";

export const blank = (): Scene => ({ source: SOURCE, elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} });

export function parseScene(text: string): Scene {
  if (!text.trim()) return blank();
  const raw: unknown = JSON.parse(text);
  if (!isObject(raw) || !Array.isArray(raw.elements)) throw new Error("not an Excalidraw drawing");
  return {
    source: typeof raw.source === "string" ? raw.source : SOURCE,
    elements: raw.elements.filter((e): e is El => isObject(e) && typeof e.id === "string" && typeof e.type === "string" && !e.isDeleted),
    appState: isObject(raw.appState) ? raw.appState : {},
    files: isObject(raw.files) ? raw.files : {},
  };
}

export const sceneText = (s: Scene) =>
  JSON.stringify({ type: "excalidraw", version: 2, source: s.source, elements: s.elements, appState: s.appState, files: s.files }, null, 2);

const PASSING = new Set(["version", "versionNonce", "updated", "index"]);
export const mark = (e: El) => JSON.stringify(Object.keys(e).filter((k) => !PASSING.has(k) && e[k] !== undefined).sort().map((k) => [k, e[k]]));

const byId = (list: El[]) => new Map(list.map((e) => [e.id, e]));
const order = (list: El[], among: Map<string, El>) => list.filter((e) => among.has(e.id)).map((e) => e.id).join("\n");

export function sameScene(a: Scene, b: Scene): boolean {
  if (a.elements.length !== b.elements.length || a.appState.viewBackgroundColor !== b.appState.viewBackgroundColor) return false;
  return a.elements.every((e, i) => e.id === b.elements[i].id && mark(e) === mark(b.elements[i]));
}

export function mergeScenes(base: Scene, mine: Scene, theirs: Scene): Scene {
  const was = byId(base.elements);
  const here = byId(mine.elements);
  const there = byId(theirs.elements);
  const touched = (id: string) => {
    const b = was.get(id);
    const m = here.get(id);
    return b && m ? mark(b) !== mark(m) : b !== m;
  };
  const pick = (id: string) => (touched(id) ? here.get(id) : there.get(id));
  const both = new Map([...was].filter(([id]) => here.has(id) && there.has(id)));
  const restacked = order(mine.elements, both) !== order(base.elements, both);
  const [first, second] = restacked ? [mine, theirs] : [theirs, mine];
  const ids = [...new Set([...first.elements, ...second.elements].map((e) => e.id))];
  const bg = "viewBackgroundColor";
  const ownColour = mine.appState[bg] !== base.appState[bg];
  return {
    source: theirs.source,
    elements: ids.map(pick).filter((e): e is El => !!e),
    appState: { ...theirs.appState, ...(ownColour ? { [bg]: mine.appState[bg] } : {}) },
    files: { ...theirs.files, ...mine.files },
  };
}
