import { createEffect, createSignal, on, onCleanup, type Signal } from "solid-js";

export interface Spot {
  top: number;
  left: number;
  bottom?: boolean;
}

interface Storage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export interface Live {
  space(id: string): boolean;
  job(id: string): boolean;
}

const KEY = "ondra.view";
const SPOTS = 400;
const ITEMS = 1000;

export const inSpace = (space: string, what: string) => `sp:${space}/${what}`;
export const ofJob = (id: string, what: string) => `t:${id}/${what}`;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function createViewState(store: Storage | undefined, wait = 400) {
  let vals: Record<string, unknown> = {};
  let items: Record<string, unknown> = {};
  let spots: Record<string, Spot> = {};
  try {
    const raw = JSON.parse(store?.getItem(KEY) ?? "{}");
    vals = raw.v ?? {};
    items = raw.f ?? {};
    spots = raw.s ?? {};
  } catch {}
  const cells = new Map<string, Signal<unknown>>();
  const cell = (k: string) => {
    let c = cells.get(k);
    if (!c) cells.set(k, (c = createSignal<unknown>(vals[k] ?? items[k])));
    return c;
  };
  let live: Live | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const gone = (k: string) => {
    if (!live) return false;
    const m = /^(sp|t):([^/]+)\//.exec(k);
    if (m && !(m[1] === "sp" ? live.space(m[2]) : live.job(m[2]))) return true;
    const job = /\/fold\/t:(.+)$/.exec(k)?.[1];
    return !!job && !live.job(job);
  };
  const prune = () => {
    for (const box of [vals, items])
      for (const k of Object.keys(box))
        if (gone(k)) {
          delete box[k];
          cells.get(k)?.[1](undefined);
        }
    for (const k of Object.keys(spots)) if (gone(k)) delete spots[k];
  };
  const touch = <T,>(box: Record<string, T>, k: string, v: T, max: number) => {
    delete box[k];
    box[k] = v;
    const ks = Object.keys(box);
    for (let i = 0; i < ks.length - max; i++) delete box[ks[i]];
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    prune();
    try {
      store?.setItem(KEY, JSON.stringify({ v: vals, f: items, s: spots }));
    } catch {}
  };
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(flush, wait);
  };

  const peek = (key: string): unknown => (route?.owns(key) ? route.get(key) : cell(key)[0]());
  function put(key: string, v: unknown, opts: { many?: boolean; initial?: unknown; quiet?: boolean } = {}) {
    if (!opts.quiet && route?.owns(key)) return route.set(key, same(v, opts.initial) ? undefined : v);
    const box = opts.many ? items : vals;
    if (v === undefined || same(v, opts.initial)) delete box[key];
    else if (opts.many) touch(items, key, v, ITEMS);
    else vals[key] = v;
    cell(key)[1](() => box[key]);
    save();
    if (!opts.many) for (const f of heard) f(key);
  }

  function kept<T>(key: string | (() => string), initial: T, opts: { many?: boolean } = {}): [get: () => T, set: (v: T | ((prev: T) => T)) => void] {
    const k = typeof key === "function" ? key : () => key;
    const get = () => {
      const v = peek(k());
      return v === undefined ? initial : (v as T);
    };
    const set = (next: T | ((prev: T) => T)) => put(k(), typeof next === "function" ? (next as (p: T) => T)(get()) : next, { many: opts.many, initial });
    return [get, set];
  }

  let route: { owns(key: string): boolean; get(key: string): unknown; set(key: string, v: unknown): void } | undefined;
  const setRoute = (r: typeof route) => void (route = r);
  const heard = new Set<(key: string) => void>();
  const onPut = (f: (key: string) => void) => void heard.add(f);
  const entries = (prefix: string): [string, unknown][] => Object.entries(vals).filter(([k]) => k.startsWith(prefix));

  const spot = (key: string): Spot | undefined => spots[key];
  const keepSpot = (key: string, s: Spot) => {
    const was = spots[key];
    if (was && was.top === s.top && was.left === s.left && !!was.bottom === !!s.bottom) return;
    touch(spots, key, s, SPOTS);
    save();
  };

  const setLive = (l: Live) => {
    live = l;
    prune();
    save();
  };

  return { kept, peek, put, entries, setRoute, onPut, spot, keepSpot, setLive, flush };
}

const storage = (() => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();
export const viewState = createViewState(storage);
export const { kept, peek, put, spot, keepSpot, setLive } = viewState;
if (typeof window !== "undefined") for (const e of ["pagehide", "beforeunload"]) window.addEventListener(e, () => viewState.flush());

export interface Scroller {
  scrollTop: number;
  scrollLeft: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  addEventListener(type: string, fn: (e: Event) => void, opts?: AddEventListenerOptions): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
}

export const topFor = (s: Spot, el: Pick<Scroller, "scrollHeight" | "clientHeight">) => (s.bottom ? Math.max(0, el.scrollHeight - el.clientHeight) : s.top);

const TRIES = 90;
const frame = (f: () => void) => (typeof requestAnimationFrame === "function" ? requestAnimationFrame(f) : (setTimeout(f, 16) as unknown as number));
const unframe = (id: number) => (typeof cancelAnimationFrame === "function" ? cancelAnimationFrame(id) : clearTimeout(id));

export function keepScroll(el: Scroller, key: () => string, vs: Pick<typeof viewState, "spot" | "keepSpot"> = viewState) {
  let k = key();
  let want: Spot | undefined;
  let tries = 0;
  let id = 0;
  let at: { top: number; left: number } | undefined;
  const note = () => vs.keepSpot(k, { top: el.scrollTop, left: el.scrollLeft });
  const reach = () => {
    if (!want) return;
    if (at && (Math.abs(el.scrollTop - at.top) > 1 || Math.abs(el.scrollLeft - at.left) > 1)) return void ((want = undefined), note());
    const top = topFor(want, el);
    el.scrollTop = top;
    el.scrollLeft = want.left;
    at = { top: el.scrollTop, left: el.scrollLeft };
    if ((Math.abs(el.scrollTop - top) <= 1 && Math.abs(el.scrollLeft - want.left) <= 1) || ++tries > TRIES) want = undefined;
    else id = frame(reach);
  };
  const restore = (fresh = true) => {
    unframe(id);
    k = key();
    want = vs.spot(k);
    tries = 0;
    at = undefined;
    if (!want && fresh) want = { top: 0, left: 0 };
    queueMicrotask(reach);
  };
  const onScroll = () => {
    if (!want) note();
  };
  const mine = () => {
    want = undefined;
    unframe(id);
  };
  const user = ["wheel", "pointerdown", "touchstart", "keydown"];
  el.addEventListener("scroll", onScroll, { passive: true });
  for (const e of user) el.addEventListener(e, mine, { passive: true });
  restore(false);
  return {
    restore: () => restore(),
    stop: () => {
      unframe(id);
      el.removeEventListener("scroll", onScroll);
      for (const e of user) el.removeEventListener(e, mine);
    },
  };
}

export const scrollKept = (key: () => string) => (el: HTMLElement) => {
  const k = keepScroll(el, key);
  onCleanup(k.stop);
  createEffect(on(key, () => k.restore(), { defer: true }));
};
