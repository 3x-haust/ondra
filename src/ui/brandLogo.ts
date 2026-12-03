import { createSignal } from "solid-js";
import { aliasOf, glyphColor, logoFor } from "./Logos";
import { logoFetch, type OfficialLogo } from "../lib/native";

export type Entry = [slug: string, title: string, hex: string, aka: string[], shard: number];
type Icon = { slug: string; title: string; hex: string; path?: string; shard?: number };
type Named = { logo?: string; label: string; note?: string };

export const norm = (s: string) => s.toLowerCase().replace(/\(.*?\)/g, "").replace(/\+/g, "plus").replace(/[^a-z0-9]/g, "");

export function indexOf(entries: Entry[]): Map<string, Entry> {
  const m = new Map<string, Entry>();
  const put = (k: string, e: Entry) => k && !m.has(k) && m.set(k, e);
  for (const e of entries) put(e[0], e);
  for (const e of entries) put(norm(e[1]), e);
  for (const e of entries) for (const a of e[3]) put(norm(a), e);
  return m;
}

export function findIn(index: Map<string, Entry>, name?: string): Icon | undefined {
  const k = name ? norm(name) : "";
  if (k.length < 2) return undefined;
  const e = index.get(aliasOf(name!) ?? k) ?? index.get(k);
  return e && { slug: e[0], title: e[1], hex: e[2], shard: e[4] };
}

export const sendable = (name?: string): name is string => !!name && /^[A-Za-z0-9][A-Za-z0-9 .+_-]{0,59}$/.test(name.trim());

const bundled = (name?: string): Icon | undefined => {
  const i = logoFor(name);
  return i && { slug: i.slug, title: i.title, hex: i.hex, path: i.path };
};

const guessable = (s?: string): s is string => !!s && !/[^\x00-\x7F·•–—]/.test(s);

export function resolve(n: Named, full?: Map<string, Entry>): { icon?: Icon; online?: string; waiting?: boolean } {
  const logo = n.logo?.trim() || undefined;
  const label = guessable(n.label) ? n.label : undefined;
  const note = guessable(n.note) ? n.note : undefined;
  const fromLabel = () => bundled(label) ?? (full && findIn(full, label)) ?? bundled(note);
  if (logo) {
    const hit = bundled(logo) ?? (full && findIn(full, logo));
    if (hit) return { icon: hit, online: sendable(hit.title) ? hit.title : undefined };
    if (!full) return { icon: bundled(label) ?? bundled(note), waiting: true };
    return { icon: fromLabel(), online: sendable(logo) ? logo.trim() : undefined };
  }
  const hit = fromLabel();
  if (!hit && !full) return { waiting: true };
  return hit ? { icon: hit, online: sendable(hit.title) ? hit.title : undefined } : {};
}

const [tick, setTick] = createSignal(0);
const bump = () => setTick((t) => t + 1);
if (typeof window !== "undefined") window.addEventListener("online", bump);

let full: Map<string, Entry> | undefined;
let shardLoaders: (() => Promise<{ default: Record<string, string> }>)[] = [];
let fullState: "idle" | "loading" | "failed" = "idle";
function fullIndex(): Map<string, Entry> | undefined {
  tick();
  if (full || fullState === "failed") return full ?? new Map();
  if (fullState === "idle") {
    fullState = "loading";
    import("virtual:simple-icons-all")
      .then((m) => ((full = indexOf(m.icons)), (shardLoaders = m.shards)))
      .catch(() => (fullState = "failed"))
      .finally(bump);
  }
  return undefined;
}

const shards = new Map<number, Record<string, string> | null>();
function pathOf(i: Icon): string | undefined {
  if (i.path || i.shard === undefined) return i.path;
  tick();
  const s = shards.get(i.shard);
  if (s !== undefined) return s?.[i.slug];
  shards.set(i.shard, null);
  shardLoaders[i.shard]?.()
    .then((m) => shards.set(i.shard!, m.default))
    .catch(() => {})
    .finally(bump);
  return undefined;
}

const official = new Map<string, { logo: OfficialLogo | null; at: number }>();
const asking = new Set<string>();
const queue: string[] = [];
let active = 0;
function pump() {
  while (active < 4 && queue.length) {
    const name = queue.shift()!;
    active++;
    logoFetch(name)
      .then((logo) => official.set(name.toLowerCase(), { logo, at: Date.now() }))
      .catch(() => official.set(name.toLowerCase(), { logo: null, at: Date.now() }))
      .finally(() => (asking.delete(name.toLowerCase()), active--, pump(), bump()));
  }
}
function officialFor(name: string): OfficialLogo | undefined {
  tick();
  const k = name.toLowerCase();
  const have = official.get(k);
  if (have && (have.logo || Date.now() - have.at < 5 * 60_000)) return have.logo ?? undefined;
  if (asking.has(k) || (typeof navigator !== "undefined" && navigator.onLine === false)) return have?.logo ?? undefined;
  asking.add(k);
  queue.push(name);
  pump();
  return undefined;
}

type BrandMark = { glyph?: { d: string; color: string }; official?: OfficialLogo };

export function brandMark(n: Named): BrandMark | undefined {
  const want = resolve(n, fullIndex());
  const off = want.online ? officialFor(want.online) : undefined;
  if (!want.icon && !off) return undefined;
  const d = want.icon && pathOf(want.icon);
  return { glyph: d ? { d, color: glyphColor(want.icon!.hex) } : undefined, official: off };
}
