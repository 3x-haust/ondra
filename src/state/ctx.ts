import { createStore } from "solid-js/store";

export interface Ctx {
  tokens: number;
  window: number;
  percent: number;
}
export const [ctx, setCtx] = createStore<Record<string, Ctx>>({});

export function noteCtx(agent: string, s: any) {
  const c = s?.contextUsage;
  if (!c) return;
  const window = Number(c.contextWindow ?? 0);
  const tokens = Number(c.tokens ?? 0);
  if (!window) return;
  setCtx(agent, { tokens, window, percent: Number(c.percent ?? (tokens / window) * 100) });
}

export interface Reuse {
  reused: number;
  reusable: number;
  last: number;
  hit?: number;
}
const KEY = "ondra.cacheReuse";
const saved = (): Record<string, Reuse> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};
export const [reuse, setReuse] = createStore<Record<string, Reuse>>(saved());
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const persist = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      const keep = Object.entries({ ...reuse }).slice(-200);
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(keep)));
    } catch {}
  }, 1000);
};

export function noteCall(agent: string, u: any) {
  const read = Number(u?.cacheRead ?? 0);
  const prompt = Number(u?.input ?? 0) + read + Number(u?.cacheWrite ?? 0);
  if (!prompt) return;
  const r = reuse[agent] ?? { reused: 0, reusable: 0, last: 0 };
  const can = r.last && prompt >= r.last ? r.last : 0;
  setReuse(agent, { reused: r.reused + Math.min(read, can), reusable: r.reusable + can, last: prompt, hit: read / prompt });
  persist();
}

export const pctText = (p: number) => (p >= 99.9 && p < 100 ? p.toFixed(2) : p.toFixed(1));

export const reusePct = (agent: string) => {
  return reuseOf(reuse[agent]);
};
export const reuseOf = (r: Reuse | undefined) => {
  return r && r.reusable ? (r.reused / r.reusable) * 100 : undefined;
};
