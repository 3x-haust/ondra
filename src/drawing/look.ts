import { BOXES } from "./edit";
import type { El, Point, Scene } from "./scene";

interface Area { x: number; y: number; width: number; height: number }
const isLine = (e: El) => e.type === "arrow" || e.type === "line";
const oneLine = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
};
const round = (n: number) => Math.round(n);

function labels(scene: Scene) {
  const m = new Map<string, El>();
  for (const e of scene.elements) if (e.type === "text" && e.containerId) m.set(e.containerId, e);
  return m;
}
const dressed = (e: El) => {
  const stroke = typeof e.strokeColor === "string" && e.strokeColor !== "#1e1e1e" ? ` color ${e.strokeColor}` : "";
  const fill = typeof e.backgroundColor === "string" && e.backgroundColor !== "transparent" ? ` fill ${e.backgroundColor}` : "";
  const via = isLine(e) && (e.points?.length ?? 0) > 2 ? ` via ${e.points!.slice(1, -1).map(([x, y]) => `${round(e.x + x)},${round(e.y + y)}`).join(" ")}` : "";
  return `${stroke}${fill}${e.strokeStyle === "dashed" ? " dash" : ""}${via}`;
};
const said = (e: El | undefined) => e?.originalText ?? e?.text ?? "";

export function listScene(scene: Scene, max = 150): string {
  const label = labels(scene);
  const known = new Set(scene.elements.map((e) => e.id));
  const rows = scene.elements
    .filter((e) => !(e.type === "text" && e.containerId && known.has(e.containerId)))
    .map((e) => {
      const text = e.type === "text" ? said(e) : said(label.get(e.id));
      const words = text ? ` "${oneLine(text, 80)}"` : "";
      const ends = isLine(e) && (e.startBinding || e.endBinding) ? ` ${e.startBinding?.elementId ?? "·"} -> ${e.endBinding?.elementId ?? "·"}` : "";
      return `${e.id} ${e.type}${ends} at ${round(e.x)},${round(e.y)} size ${round(e.width)}x${round(e.height)}${words}${dressed(e)}`;
    });
  return rows.length > max ? [...rows.slice(0, max), `… ${rows.length - max} more`].join("\n") : rows.join("\n") || "(empty)";
}

const right = (a: Area) => a.x + a.width;
const bottom = (a: Area) => a.y + a.height;
const over = (a: Area, b: Area, slack = 2) => Math.min(right(a), right(b)) - Math.max(a.x, b.x) > slack && Math.min(bottom(a), bottom(b)) - Math.max(a.y, b.y) > slack;
const holds = (a: Area, b: Area) => b.x >= a.x - 1 && b.y >= a.y - 1 && right(b) <= right(a) + 1 && bottom(b) <= bottom(a) + 1;

function crosses(a: Point, b: Point, box: Area): boolean {
  let from = 0;
  let to = 1;
  for (const [start, step, low, high] of [
    [a[0], b[0] - a[0], box.x + 4, right(box) - 4],
    [a[1], b[1] - a[1], box.y + 4, bottom(box) - 4],
  ]) {
    if (!step) {
      if (start <= low || start >= high) return false;
      continue;
    }
    const [p, q] = [(low - start) / step, (high - start) / step];
    from = Math.max(from, Math.min(p, q));
    to = Math.min(to, Math.max(p, q));
  }
  return from < to;
}

export function troubles(scene: Scene, max = 8): string[] {
  const label = labels(scene);
  const at = new Map(scene.elements.map((e) => [e.id, e]));
  const name = (e: El) => {
    const text = e.type === "text" ? said(e) : said(label.get(e.id));
    return text ? `"${oneLine(text, 30)}" (${e.id})` : `${e.type} ${e.id}`;
  };
  const solid = scene.elements.filter((e) => BOXES.includes(e.type) || e.type === "image" || (e.type === "text" && !e.containerId));
  const lines = scene.elements.filter((e) => isLine(e) && (e.points?.length ?? 0) > 1);
  const out: string[] = [];
  solid.forEach((a, i) => {
    for (const b of solid.slice(i + 1)) if (over(a, b) && !holds(a, b) && !holds(b, a)) out.push(`${name(a)} and ${name(b)} overlap`);
  });
  for (const [id, text] of label) {
    const box = at.get(id);
    if (box && !isLine(box) && !holds({ x: box.x, y: box.y, width: box.width, height: box.height }, text)) out.push(`the text of ${name(box)} is wider or taller than its shape`);
  }
  for (const e of lines) {
    const path = e.points!.map(([x, y]): Point => [e.x + x, e.y + y]);
    const ends = [e.startBinding, e.endBinding].map((b) => (b ? at.get(b.elementId) : undefined));
    const text = label.get(e.id);
    for (const box of solid) {
      if (ends.includes(box) || ends.some((end) => end && holds(box, end))) continue;
      const inside = [path[0], path[path.length - 1]].some(([x, y]) => holds(box, { x, y, width: 0, height: 0 }));
      if (!inside && path.slice(1).some((p, i) => crosses(path[i], p, box))) out.push(`${name(e)} runs through ${name(box)}`);
    }
    const long = path.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
    if (!text) {
      if (long < 30 && e.type === "arrow") out.push(`${name(e)} is very short`);
      continue;
    }
    for (const box of solid) if (over(text, box) && !holds(box, text)) out.push(`the text of ${name(e)} sits on ${name(box)}`);
    const flat = Math.abs(path[path.length - 1][0] - path[0][0]) >= Math.abs(path[path.length - 1][1] - path[0][1]);
    if (long < (flat ? text.width : text.height) + 24) out.push(`${name(e)} is too short for its text`);
  }
  return out.length > max ? [...out.slice(0, max), `… ${out.length - max} more`] : out;
}
