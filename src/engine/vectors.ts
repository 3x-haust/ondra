import { embedTexts, inTauri } from "../lib/native";
import { state } from "../state/store";
import type { Memory } from "../state/types";

const KEY = "ondra.vectors.v1";
type Kept = { h: string; v: Float32Array };
const vecs = new Map<string, Kept>();
const queries = new Map<string, Float32Array>();
let ready = false;

const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};
const docText = (m: Memory) => [m.text, ...(m.about ?? []), ...(m.keys ?? [])].join(" · ");
const pack = (v: Float32Array) => btoa(String.fromCharCode(...Uint8Array.from(v, (x) => Math.max(-127, Math.min(127, Math.round(x * 127))) & 255)));
const unpack = (s: string) => Float32Array.from(atob(s), (c) => ((c.charCodeAt(0) << 24) >> 24) / 127);

function load() {
  if (ready) return;
  ready = true;
  try {
    const raw: Record<string, { h: string; v: string }> = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    for (const [id, k] of Object.entries(raw)) vecs.set(id, { h: k.h, v: unpack(k.v) });
  } catch {
  }
}
function save() {
  const live = new Set(state.memory.map((m) => m.id));
  const out: Record<string, { h: string; v: string }> = {};
  for (const [id, k] of vecs) if (live.has(id)) out[id] = { h: k.h, v: pack(k.v) };
  try {
    localStorage.setItem(KEY, JSON.stringify(out));
  } catch {
  }
}

let busy = false;
async function indexMemory() {
  if (!inTauri || busy) return;
  load();
  busy = true;
  try {
    const todo = state.memory.filter((m) => !m.invalidAt && vecs.get(m.id)?.h !== hash(docText(m)));
    for (let i = 0; i < todo.length; i += 48) {
      const part = todo.slice(i, i + 48);
      const out = await embedTexts(part.map(docText));
      if (out.length !== part.length) return;
      part.forEach((m, j) => vecs.set(m.id, { h: hash(docText(m)), v: Float32Array.from(out[j]) }));
    }
    if (todo.length) save();
  } catch {
  } finally {
    busy = false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
export function soonIndex() {
  clearTimeout(timer);
  timer = setTimeout(() => void indexMemory(), 2500);
}

export async function prepareQuery(q: string, waitMs = 1500) {
  if (!inTauri || !q.trim() || queries.has(q)) return;
  const embed = embedTexts([q.slice(0, 2000)], true)
    .then(([v]) => {
      if (!v) return;
      queries.set(q, Float32Array.from(v));
      if (queries.size > 64) queries.delete(queries.keys().next().value!);
    })
    .catch(() => {
    });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([embed, new Promise<void>((r) => (timer = setTimeout(r, waitMs)))]);
  clearTimeout(timer);
}

export function similarity(query: string, m: Memory): number | undefined {
  load();
  const q = queries.get(query), d = vecs.get(m.id)?.v;
  if (!q || !d || q.length !== d.length) return undefined;
  let s = 0;
  for (let i = 0; i < q.length; i++) s += q[i] * d[i];
  return s;
}

const others = new Map<string, Kept>();
export async function textSimilarity(query: string, items: { id: string; text: string }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!inTauri || !query.trim() || !items.length) return out;
  try {
    await prepareQuery(query);
    const q = queries.get(query);
    if (!q) return out;
    const todo = items.filter((i) => others.get(i.id)?.h !== hash(i.text));
    for (let i = 0; i < todo.length; i += 48) {
      const part = todo.slice(i, i + 48);
      const vs = await embedTexts(part.map((x) => x.text.slice(0, 2000)));
      if (vs.length !== part.length) break;
      part.forEach((x, j) => others.set(x.id, { h: hash(x.text), v: Float32Array.from(vs[j]) }));
    }
    if (others.size > 3000) for (const k of [...others.keys()].slice(0, others.size - 3000)) others.delete(k);
    for (const x of items) {
      const d = others.get(x.id)?.v;
      if (!d || d.length !== q.length) continue;
      let s = 0;
      for (let i = 0; i < q.length; i++) s += q[i] * d[i];
      out.set(x.id, s);
    }
  } catch {
  }
  return out;
}

if (import.meta.env.DEV && typeof window !== "undefined")
  (window as unknown as { __vectors: unknown }).__vectors = {
    put: (rows: [string, string, number[]][]) => {
      load();
      for (const [id, text, v] of rows) vecs.set(id, { h: hash(text), v: Float32Array.from(v) });
    },
    get: (ids: string[]) => ids.map((id) => (vecs.has(id) ? Array.from(vecs.get(id)!.v) : null)),
  };
