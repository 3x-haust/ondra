import { createMemo, createSignal, For, Show } from "solid-js";
import { scaleTime } from "d3-scale";
import { Frame } from "./viz/kit";
import { makeY, XTicks, YGrid } from "./viz/chart/common";
import { COLOR } from "./LimitBars";
import { Logo } from "./Logos";
import { bucketOf, burnOf, poolsOf, project, recorded, type Member, type Point } from "../state/usageTrail";
import { windowLabel } from "../state/limits";
import { dayTime } from "../engine/routineTime";
import { t } from "../i18n";
import "./usageBoard.css";

const colorOf = (s: string) => COLOR[s] ?? "var(--ink)";
const pathOf = (pts: Point[], x: (v: number) => number, y: (v: number) => number) => pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
const pct = (n: number) => `${Math.round(n)}%`;
const WEEKDAY = ["일|day", "월|day", "화|day", "수|day", "목|day", "금|day", "토|day"];

export function UsageBoard(props: { members: Member[]; now: number }) {
  const buckets = createMemo(() => [...new Set(props.members.flatMap((m) => m.windows.filter((l) => l.window > 0).map((l) => bucketOf(l.window))))].sort((a, b) => b - a));
  const [picked, setPicked] = createSignal<number>();
  const bucket = () => (picked() !== undefined && buckets().includes(picked()!) ? picked()! : buckets()[0]);
  const pools = createMemo(() =>
    poolsOf(props.members, bucket()).map((p) => {
      const burn = burnOf(p, props.now);
      return { ...p, burn, ahead: project(p, burn ?? 0, props.now, bucket()) };
    }),
  );
  const tabId = (b: number) => `ub-tab-${b}`;
  return (
    <Show when={buckets().length}>
      <section class="set-group ub">
        <header class="ub-head">
          <h3>{t("사용량")}</h3>
          <Show when={buckets().length > 1}>
            <div class="seg sm" role="tablist" aria-label={t("사용량")}>
              <For each={buckets()}>
                {(b) => (
                  <button type="button" role="tab" id={tabId(b)} aria-selected={bucket() === b} classList={{ on: bucket() === b }} onClick={() => setPicked(b)}>
                    {windowLabel(b)}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </header>
        <div role="tabpanel" aria-labelledby={buckets().length > 1 ? tabId(bucket()) : undefined} aria-label={buckets().length > 1 ? undefined : windowLabel(bucket())}>
          <For each={pools()}>
            {(p) => (
              <div class="ub-pool">
                <div class="ub-total">
                  <span class="ub-svc"><Logo name={p.service === "Claude" ? "claude" : p.service} size={14} />{p.service}<Show when={p.accounts.length > 1}><span class="ub-n">{t("계정 {n}개", { n: p.accounts.length })}</span></Show></span>
                  <span class="ub-big"><b>{pct(p.left)}</b><span>/ {pct(p.cap)} {t("남음")}</span></span>
                </div>
                <dl class="ub-stats">
                  <div><dt>{t("다음 초기화")}</dt><dd>{p.nextReset ? dayTime(p.nextReset, props.now) : "–"}</dd></div>
                  <div><dt>{t("최근 3시간")}</dt><dd>{p.burn === undefined ? "–" : t("시간당 {n}%", { n: p.burn < 10 ? p.burn.toFixed(1) : Math.round(p.burn) })}</dd></div>
                  <div><dt>{t("바닥나는 때")}</dt><dd>{p.ahead.empty === props.now ? t("다 씀") : p.ahead.empty !== undefined ? dayTime(p.ahead.empty, props.now) : p.burn === undefined ? "–" : t("{date} 이후", { date: dayTime(props.now + bucket() * 60_000, props.now) })}</dd></div>
                </dl>
              </div>
            )}
          </For>
          <UsageChart pools={pools()} now={props.now} bucket={bucket()} />
        </div>
      </section>
    </Show>
  );
}

function labels(lines: { ahead: Point[]; marks: Point[] }[], px: (v: number) => number, py: (v: number) => number) {
  const all = lines.flatMap((l) => l.marks.map((m) => ({ x: px(m[0]), y: py(l.ahead.filter((p) => p[0] === m[0]).pop()?.[1] ?? 0) - 6, text: `+${pct(m[1])}` }))).sort((a, b) => a.x - b.x);
  const kept: typeof all = [];
  for (const m of all) if (!kept.some((k) => Math.abs(k.x - m.x) < 40 && Math.abs(k.y - m.y) < 14)) kept.push(m);
  return kept;
}

type ChartPool = ReturnType<typeof poolsOf>[number] & { ahead: ReturnType<typeof project> };

function UsageChart(props: { pools: ChartPool[]; now: number; bucket: number }) {
  const len = () => props.bucket * 60_000;
  const lines = createMemo(() => {
    const one = props.pools.length === 1;
    return props.pools.map((p) => {
      const k = one ? 1 : 100 / p.cap;
      const scale = (pts: Point[]) => pts.map(([x, v]) => [x, v * k] as Point);
      return { service: p.service, color: colorOf(p.service), past: scale(recorded(p, props.now - len() / 2, props.now)), ahead: scale(p.ahead.points), marks: p.ahead.marks.map(([x, v]) => [x, v * k] as Point), top: p.cap * k };
    });
  });
  const from = () => Math.min(props.now, ...lines().flatMap((l) => (l.past.length ? [l.past[0][0]] : [])));
  const top = () => Math.max(100, ...lines().map((l) => l.top));
  const legend = () => [
    ...(lines().length > 1 ? lines().map((l) => ({ label: l.service, color: l.color })) : []),
    { label: t("기록|usage"), color: "var(--ink-3)" },
    { label: t("예상|usage"), color: "var(--ink-3)", dash: true },
  ];
  const fmt = (d: Date) => (props.bucket >= 1440 ? `${d.getDate()} ${t(WEEKDAY[d.getDay()])}` : `${String(d.getHours()).padStart(2, "0")}:00`);
  return (
    <Frame class="ub-chart" height={200} margin={{ t: 22, r: 16, b: 26, l: 44 }} legend={legend()} alt={t("사용량")}>
      {(b) => {
        const x = scaleTime().domain([new Date(from()), new Date(props.now + len())]).range([b.x0, b.x0 + b.iw]);
        const y = makeY([0, top()], b.y0, b.y0 + b.ih, { unit: "%", count: 3 });
        const ticks = (props.bucket >= 1440 ? x.ticks(Math.min(8, Math.max(2, Math.floor(b.iw / 90)))) : x.ticks(Math.max(2, Math.floor(b.iw / 80)))).map((d) => ({ x: x(d), label: fmt(d) }));
        const nx = x(new Date(props.now));
        const px = (v: number) => x(new Date(v));
        return (
          <>
            <YGrid y={y} x0={b.x0} x1={b.x0 + b.iw} />
            <XTicks ticks={ticks} y={b.y0 + b.ih + 18} w={b.w} grid={{ y0: b.y0, y1: b.y0 + b.ih }} />
            <line class="ub-now" x1={nx} x2={nx} y1={b.y0 - 4} y2={b.y0 + b.ih} />
            <text class="ub-now-label" x={nx} y={b.y0 - 8} text-anchor={nx - b.x0 < 20 ? "start" : "middle"}>{t("지금")}</text>
            <For each={lines()}>
              {(l) => (
                <g style={{ "--c": l.color }}>
                  <Show when={l.past.length > 1}><path class="ub-past" d={pathOf(l.past, px, y.s)} /></Show>
                  <path class="ub-ahead" d={pathOf(l.ahead, px, y.s)} />
                </g>
              )}
            </For>
            <For each={labels(lines(), px, y.s)}>{(m) => <text class="ub-mark" x={m.x} y={m.y} text-anchor="middle">{m.text}</text>}</For>
          </>
        );
      }}
    </Frame>
  );
}
