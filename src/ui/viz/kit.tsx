import { createContext, createSignal, For, onCleanup, onMount, Show, useContext, type JSX } from "solid-js";
import { lang } from "../../i18n";

export const series = (i: number) => (i < 8 ? `var(--viz-${i + 1})` : "var(--viz-other)");
export const seq = (t: number) => `var(--viz-seq-${Math.max(1, Math.min(7, Math.round(t * 6) + 1))})`;
export const div = (t: number) => {
  const k = Math.max(-3, Math.min(3, Math.round(t * 3)));
  return k === 0 ? "var(--viz-div-0)" : k < 0 ? `var(--viz-div-n${-k})` : `var(--viz-div-p${k})`;
};
export const status = { good: "var(--viz-good)", warn: "var(--viz-warn)", serious: "var(--viz-serious)", bad: "var(--viz-bad)" } as const;

export function num(n: number, digits = 3): string {
  if (!Number.isFinite(n)) return "–";
  if (Number.isInteger(n)) return n.toLocaleString("ko-KR");
  return Number(n.toPrecision(digits)).toLocaleString("ko-KR", { maximumFractionDigits: 6 });
}
const KO_STEPS: [number, string][] = [[1e12, "조"], [1e8, "억"], [1e4, "만"]];
const EN_STEPS: [number, string][] = [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e4, "K"]];
export function compact(n: number): string {
  const a = Math.abs(n);
  if (lang() !== "en") {
    for (const [at, w] of KO_STEPS) if (a >= at) return `${num(n / at, 2)}${w}`;
    return num(n);
  }
  for (let i = 0; i < EN_STEPS.length; i++) {
    const [at, w] = EN_STEPS[i];
    if (a < at) continue;
    const step = w === "K" ? 1e3 : at;
    const v = Number((n / step).toPrecision(Math.abs(n / step) >= 100 ? 3 : 2));
    if (Math.abs(v) >= 1000 && i > 0) return `${num(v / 1000, 2)}${EN_STEPS[i - 1][1]}`;
    return `${num(v)}${w}`;
  }
  return num(n);
}
export const withUnit = (v: string, unit?: string) => (unit ? (unit === "%" ? `${v}%` : `${v}${/^[A-Za-z]/.test(unit) ? " " : ""}${unit}`) : v);

interface Tip { show: (e: MouseEvent, content: JSX.Element | string) => void; hide: () => void }
const TipCtx = createContext<Tip>({ show: () => {}, hide: () => {} });
export const useTip = () => useContext(TipCtx);

export interface Box { w: number; h: number;  x0: number; y0: number; iw: number; ih: number }

export function Frame(props: {
  label?: string;
  class?: string;
  height: number | ((w: number) => number);
  margin?: { t?: number; r?: number; b?: number; l?: number };
  legend?: { label: string; color: string; dash?: boolean }[];
  alt?: string;
  children: (b: Box) => JSX.Element;
  below?: JSX.Element;
}) {
  let host!: HTMLDivElement;
  const [w, setW] = createSignal(560);
  const [tip, setTip] = createSignal<{ x: number; y: number; c: JSX.Element | string } | null>(null);
  onMount(() => {
    const ro = new ResizeObserver(() => setW(Math.max(240, Math.round(host.clientWidth))));
    ro.observe(host);
    onCleanup(() => ro.disconnect());
  });
  const box = (): Box => {
    const m = { t: 8, r: 12, b: 28, l: 40, ...props.margin };
    const h = typeof props.height === "function" ? props.height(w()) : props.height;
    return { w: w(), h, x0: m.l, y0: m.t, iw: Math.max(10, w() - m.l - m.r), ih: Math.max(10, h - m.t - m.b) };
  };
  const api: Tip = {
    show: (e, c) => {
      const r = host.getBoundingClientRect();
      setTip({ x: e.clientX - r.left, y: e.clientY - r.top, c });
    },
    hide: () => setTip(null),
  };
  return (
    <div class={`blk viz ${props.class ?? ""}`}>
      <Show when={props.label || props.legend?.length}>
        <div class="viz-head">
          <Show when={props.label}><div class="blk-label">{props.label}</div></Show>
          <Show when={props.legend && props.legend.length > 1}>
            <ul class="viz-legend">
              <For each={props.legend}>{(l) => <li><i classList={{ dash: !!l.dash }} style={{ "--c": l.color }} />{l.label}</li>}</For>
            </ul>
          </Show>
        </div>
      </Show>
      <div class="viz-host" ref={host} onMouseLeave={() => setTip(null)}>
        <TipCtx.Provider value={api}>
          <svg class="viz-svg" width={box().w} height={box().h} viewBox={`0 0 ${box().w} ${box().h}`} role="img" aria-label={props.alt ?? props.label ?? ""}>
            {props.children(box())}
          </svg>
        </TipCtx.Provider>
        <Show when={tip()}>
          {(t) => (
            <div class="viz-tip" style={{ left: `${Math.min(t().x + 12, box().w - 180)}px`, top: `${Math.max(0, t().y - 8)}px` }}>
              {t().c}
            </div>
          )}
        </Show>
      </div>
      {props.below}
    </div>
  );
}


export function wrap(text: string, max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if ((cur + " " + word).trim().length > max && cur) (out.push(cur), (cur = word));
    else cur = (cur + " " + word).trim();
  }
  if (cur) out.push(cur);
  return out;
}
