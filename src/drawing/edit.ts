import type { El, Point, Scene } from "./scene";

export interface Shape {
  id?: string;
  type?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  text?: string;
  size?: number;
  from?: string;
  to?: string;
  via?: Point[];
  points?: Point[];
  heads?: string;
  color?: string;
  fill?: string;
  dash?: boolean;
}
export interface Edits { add?: Shape[]; change?: Shape[]; remove?: string[] }
export type Build = (skeletons: Record<string, unknown>[]) => El[];

export const BOXES = ["rectangle", "ellipse", "diamond"];
const LINES = ["arrow", "line"];
const GAP = 6;
const STROKE: Record<string, string> = { black: "#1e1e1e", red: "#e03131", blue: "#1971c2", green: "#2f9e44", orange: "#f08c00", gray: "#868e96", grey: "#868e96" };
const FILL: Record<string, string> = { none: "transparent", red: "#ffc9c9", blue: "#a5d8ff", green: "#b2f2bb", yellow: "#ffec99", orange: "#ffd8a8", gray: "#e9ecef", grey: "#e9ecef" };
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isLine = (e: { type: string }) => LINES.includes(e.type);
const middle = (e: El): Point => [e.x + e.width / 2, e.y + e.height / 2];

function edge(e: El, toward: Point): Point {
  const [cx, cy] = middle(e);
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  const far = Math.hypot(dx, dy);
  if (!far) return [cx, cy];
  const w = Math.max(e.width / 2, 1);
  const h = Math.max(e.height / 2, 1);
  const reach =
    e.type === "ellipse" ? 1 / Math.hypot(dx / w, dy / h)
    : e.type === "diamond" ? 1 / (Math.abs(dx) / w + Math.abs(dy) / h)
    : Math.min(dx ? w / Math.abs(dx) : Infinity, dy ? h / Math.abs(dy) : Infinity);
  const k = reach + GAP / far;
  return [cx + dx * k, cy + dy * k];
}

export function route(from: El | undefined, to: El | undefined, way: Point[]): Point[] {
  if (from && to && !way.length) {
    const left = Math.max(from.x, to.x);
    const right = Math.min(from.x + from.width, to.x + to.width);
    const top = Math.max(from.y, to.y);
    const bottom = Math.min(from.y + from.height, to.y + to.height);
    const plain = from.type !== "ellipse" && from.type !== "diamond" && to.type !== "ellipse" && to.type !== "diamond";
    if (plain && right - left > 16 && bottom < top) {
      const x = (left + right) / 2;
      return from.y < to.y ? [[x, from.y + from.height + GAP], [x, to.y - GAP]] : [[x, from.y - GAP], [x, to.y + to.height + GAP]];
    }
    if (plain && bottom - top > 16 && right < left) {
      const y = (top + bottom) / 2;
      return from.x < to.x ? [[from.x + from.width + GAP, y], [to.x - GAP, y]] : [[from.x - GAP, y], [to.x + to.width + GAP, y]];
    }
  }
  const start = from ? edge(from, way[0] ?? middle(to!)) : undefined;
  const end = to ? edge(to, way[way.length - 1] ?? middle(from!)) : undefined;
  return [...(start ? [start] : []), ...way, ...(end ? [end] : [])];
}

const spread = (at: Point[]) => {
  const xs = at.map((p) => p[0]);
  const ys = at.map((p) => p[1]);
  return { x: at[0][0], y: at[0][1], points: at.map(([x, y]): Point => [x - at[0][0], y - at[0][1]]), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
};

const style = (s: Shape) => ({
  ...(s.color ? { strokeColor: STROKE[s.color] ?? s.color } : {}),
  ...(s.fill ? { backgroundColor: FILL[s.fill] ?? s.fill, fillStyle: "solid" } : {}),
  ...(s.dash === undefined ? {} : { strokeStyle: s.dash ? "dashed" : "solid" }),
  ...(s.heads === undefined ? {} : { startArrowhead: s.heads === "both" ? "arrow" : null, endArrowhead: s.heads === "none" ? null : "arrow" }),
});

const binding = (e: El | undefined) => (e ? { elementId: e.id, focus: 0, gap: GAP } : null);
const bumped = (was: El, now: El): El => ({ ...was, ...now, version: (was.version ?? 1) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31), updated: Date.now() });

function faults(scene: Scene, edits: Edits): string[] {
  const has = new Map(scene.elements.map((e) => [e.id, e.type]));
  const gone = new Set(edits.remove ?? []);
  const out: string[] = [];
  for (const id of gone) if (!has.has(id)) out.push(`remove: no "${id}" in the drawing`);
  for (const id of gone) has.delete(id);
  const added = new Set<string>();
  (edits.add ?? []).forEach((s, i) => {
    const name = `add[${i}]${s.id ? ` "${s.id}"` : ""}`;
    const type = s.type ?? "rectangle";
    if (![...BOXES, ...LINES, "text"].includes(type)) out.push(`${name}: type is ${[...BOXES, "text", ...LINES].join(", ")}, not "${type}"`);
    if (s.id && (has.has(s.id) || added.has(s.id))) out.push(`${name}: that id is taken (use change to edit it)`);
    if (s.id) added.add(s.id);
    if (type === "text" && !s.text?.trim()) out.push(`${name}: a text needs text`);
    if (!LINES.includes(type) && !(num(s.x) && num(s.y))) out.push(`${name}: needs x and y`);
  });
  for (const s of edits.add ?? []) if (s.id) has.set(s.id, s.type ?? "rectangle");
  (edits.change ?? []).forEach((s, i) => {
    if (!s.id || !has.has(s.id)) out.push(`change[${i}]: no "${s.id ?? ""}" in the drawing`);
    else if (added.has(s.id)) out.push(`change[${i}]: "${s.id}" is being added in this same call`);
  });
  for (const s of [...(edits.add ?? []), ...(edits.change ?? [])]) {
    for (const end of [s.from, s.to]) if (end && (!has.has(end) || LINES.includes(has.get(end)!))) out.push(`"${s.id ?? "arrow"}": no box "${end}" to connect to`);
    for (const p of [...(s.via ?? []), ...(s.points ?? [])]) if (!Array.isArray(p) || !num(p[0]) || !num(p[1])) out.push(`"${s.id ?? "arrow"}": via and points are [x, y] pairs`);
  }
  (edits.add ?? []).forEach((s, i) => {
    if (LINES.includes(s.type ?? "") && !(s.from && s.to) && (s.points?.length ?? 0) + (s.via?.length ?? 0) + (s.from ? 1 : 0) + (s.to ? 1 : 0) < 2) out.push(`add[${i}]: an arrow needs from and to, or points`);
    if (s.from && s.from === s.to && !s.via?.length) out.push(`add[${i}]: an arrow back to the same box needs via`);
  });
  return out;
}

export function applyEdits(scene: Scene, edits: Edits, build: Build, newId: () => string): { scene: Scene; dropped: string[] } {
  const wrong = faults(scene, edits);
  if (wrong.length) throw new Error(wrong.join("\n"));
  const all = new Map(scene.elements.map((e) => [e.id, { ...e }]));
  const gone = new Set(edits.remove ?? []);
  const dropped: string[] = [];
  for (const e of all.values()) {
    if (gone.has(e.id) || !isLine(e)) continue;
    if ([e.startBinding, e.endBinding].some((b) => b && gone.has(b.elementId))) dropped.push(e.id);
  }
  for (const id of dropped) gone.add(id);
  for (const e of [...all.values()]) if (gone.has(e.id) || (e.containerId && gone.has(e.containerId))) all.delete(e.id);
  for (const [id, e] of all) {
    const kept = e.boundElements?.filter((b) => all.has(b.id));
    if (e.boundElements && kept!.length !== e.boundElements.length) all.set(id, bumped(e, { ...e, boundElements: kept }));
  }

  const labelOf = (id: string) => [...all.values()].find((t) => t.type === "text" && t.containerId === id);
  const link = (id: string, arrow: string) => {
    const e = all.get(id)!;
    if (!e.boundElements?.some((b) => b.id === arrow)) all.set(id, bumped(e, { ...e, boundElements: [...(e.boundElements ?? []), { id: arrow, type: "arrow" }] }));
  };
  const labelFor = (s: Shape, old: El | undefined, stroke: unknown) => {
    const text = s.text ?? old?.originalText ?? old?.text;
    return text?.trim()
      ? {
          label: {
            ...(old ? { fontFamily: old.fontFamily, textAlign: old.textAlign, verticalAlign: old.verticalAlign } : {}),
            id: old?.id ?? newId(),
            text,
            fontSize: s.size ?? old?.fontSize ?? 20,
            strokeColor: s.color ? stroke : (old?.strokeColor ?? stroke),
          },
        }
      : {};
  };
  const put = (made: El[], id: string, old: El | undefined, oldLabel: El | undefined) => {
    const body = made.find((e) => e.id === id)!;
    const label = made.find((e) => e.containerId === id);
    const arrows = old?.boundElements?.filter((b) => b.type !== "text") ?? [];
    const next = { ...body, boundElements: [...arrows, ...(label ? [{ id: label.id, type: "text" }] : [])] };
    all.set(id, old ? bumped(old, next) : next);
    if (oldLabel && !label) all.delete(oldLabel.id);
    if (label) all.set(label.id, oldLabel ? bumped(oldLabel, label) : label);
  };

  const place = (s: Shape, id: string, old?: El) => {
    const type = old?.type ?? s.type ?? "rectangle";
    const look = style(s);
    if (type === "text") {
      const [made] = build([{ ...(old ?? {}), ...look, type, id, x: s.x ?? old?.x, y: s.y ?? old?.y, text: s.text ?? old?.originalText ?? old?.text, fontSize: s.size ?? old?.fontSize ?? 20 }]);
      const at = { x: s.x ?? old!.x, y: s.y ?? old!.y };
      all.set(id, old ? bumped(old, { ...made, ...at, boundElements: old.boundElements }) : { ...made, ...at });
      return;
    }
    const oldLabel = old && labelOf(id);
    const kept = Object.fromEntries(Object.entries(old ?? {}).filter(([k]) => k !== "boundElements"));
    const stroke = look.strokeColor ?? old?.strokeColor ?? STROKE.black;
    const size = { width: s.width ?? old?.width ?? 160, height: s.height ?? old?.height ?? 80 };
    put(build([{ ...kept, ...look, strokeColor: stroke, type, id, x: s.x ?? old?.x, y: s.y ?? old?.y, ...size, ...labelFor(s, oldLabel, stroke) }]), id, old, oldLabel);
  };

  const connect = (s: Shape, id: string, old?: El) => {
    const type = old?.type ?? s.type!;
    const look = style(s);
    const fromId = s.from ?? (s.points ? undefined : old?.startBinding?.elementId);
    const toId = s.to ?? (s.points ? undefined : old?.endBinding?.elementId);
    const from = fromId ? all.get(fromId) : undefined;
    const to = toId ? all.get(toId) : undefined;
    const was = old?.points?.map(([x, y]): Point => [old.x + x, old.y + y]) ?? [];
    const inner = was.slice(old?.startBinding || s.from ? 1 : 0, old?.endBinding || s.to ? -1 : undefined);
    const way = s.points ?? s.via ?? (s.from || s.to ? (from && to ? [] : inner) : inner);
    const line = spread(route(from, to, way));
    const stroke = look.strokeColor ?? old?.strokeColor ?? STROKE.black;
    const oldLabel = old && labelOf(id);
    const kept = Object.fromEntries(Object.entries(old ?? {}).filter(([k]) => !["boundElements", "startBinding", "endBinding"].includes(k)));
    const made = build([{ ...kept, ...look, strokeColor: stroke, type, id, ...line, ...labelFor(s, oldLabel, stroke) }]);
    const ends = { startBinding: binding(from), endBinding: binding(to) };
    put(made.map((e) => (e.id === id ? { ...e, ...line, ...ends } : e)), id, old, oldLabel);
    for (const end of [old?.startBinding?.elementId, old?.endBinding?.elementId]) {
      const e = end && end !== fromId && end !== toId ? all.get(end) : undefined;
      if (e) all.set(e.id, bumped(e, { ...e, boundElements: e.boundElements?.filter((b) => b.id !== id) }));
    }
    if (from) link(from.id, id);
    if (to) link(to.id, id);
  };

  const arrows: [Shape, string, El | undefined][] = [];
  const moved = new Set<string>();
  for (const s of edits.change ?? []) {
    const old = all.get(s.id!)!;
    if (isLine(old)) arrows.push([s, old.id, old]);
    else if (old.type === "text" && old.containerId) {
      const holder = all.get(old.containerId)!;
      const patch = { text: s.text, size: s.size, color: s.color, id: holder.id };
      if (isLine(holder)) arrows.push([patch, holder.id, holder]);
      else place(patch, holder.id, holder), moved.add(holder.id);
    } else if (old.type === "text" || BOXES.includes(old.type)) place(s, old.id, old), moved.add(old.id);
    else {
      all.set(old.id, bumped(old, { ...old, ...style(s), x: s.x ?? old.x, y: s.y ?? old.y, width: s.width ?? old.width, height: s.height ?? old.height }));
      moved.add(old.id);
    }
  }
  for (const s of edits.add ?? []) {
    const id = s.id || newId();
    if (LINES.includes(s.type ?? "")) arrows.push([s, id, undefined]);
    else place(s, id);
  }
  for (const [s, id] of arrows) connect(s, id, all.get(id));
  const redone = new Set(arrows.map(([, id]) => id));
  for (const e of [...all.values()]) {
    if (!isLine(e) || redone.has(e.id)) continue;
    if ([e.startBinding, e.endBinding].some((b) => b && moved.has(b.elementId))) connect({}, e.id, e);
  }
  return { scene: { ...scene, elements: [...all.values()] }, dropped };
}
