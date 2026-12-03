import { createSignal } from "solid-js";

export interface Draft {
  text: string;
  files: string[];
  nums?: [string, number][];
}

const drafts = new Map<string, Draft>();
const [pushed, setPushed] = createSignal<Record<string, string>>({});

let route: { owns(key: string): boolean; get(key: string): string | undefined; set(key: string, text: string): void } | undefined;
export const setDraftRoute = (r: typeof route) => void (route = r);
const heard = new Set<(key: string) => void>();
export const onDraft = (f: (key: string) => void) => void heard.add(f);

export function draftOf(key: string): Draft | undefined {
  if (route?.owns(key)) {
    const text = route.get(key);
    return text ? { text, files: [] } : undefined;
  }
  return drafts.get(key);
}

export function setDraft(key: string, d: Draft | string) {
  const v = typeof d === "string" ? { text: d, files: [] } : d;
  if (route?.owns(key)) return route.set(key, v.text);
  if (v.text || v.files.length) drafts.set(key, v);
  else drafts.delete(key);
  if (key.startsWith("main:")) for (const f of heard) f(key);
}

export function pushDraft(key: string, text: string) {
  const had = drafts.get(key);
  if (text) drafts.set(key, { text, files: had?.files ?? [], nums: had?.nums });
  else if (!had?.files.length) drafts.delete(key);
  setPushed((p) => ({ ...p, [key]: text }));
}

export const draftFromAfar = (key: string): string | undefined => (route?.owns(key) ? (route.get(key) ?? "") : pushed()[key]);

export const hasDraft = (key: string) => !!draftOf(key);

export const mainDrafts = (): [string, string][] => [...drafts].filter(([k, d]) => k.startsWith("main:") && d.text).map(([k, d]) => [k, d.text]);
