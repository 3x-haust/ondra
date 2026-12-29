import { For, Show } from "solid-js";
import type { Limit } from "../lib/native";
import { elapsedOf, paceOf, windowLabel, type Pace } from "../state/limits";
import { Icon } from "./Icon";
import { t } from "../i18n";
import "./limitBars.css";

export const COLOR: Record<string, string> = { Claude: "#d97757", Gemini: "#8e75b2" };

const LOW = 20;

const PACE: Record<Pace, string> = {
  ahead: "빨리 쓰고 있어요. {w} 중 {p} 지났는데 {u}% 썼어요",
  on: "알맞게 쓰고 있어요. {w} 중 {p} 지났고 {u}% 썼어요",
  under: "여유 있게 쓰고 있어요. {w} 중 {p} 지났는데 {u}%만 썼어요",
};
const spanOf = (min: number) => (min >= 10_000 && min <= 10_100 ? t("일주일") : windowLabel(min));

export function resetsIn(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return h ? t("{d}일 {h}시간", { d, h }) : t("{n}일", { n: d });
  if (h) return m % 60 ? t("{h}시간 {m}분", { h, m: m % 60 }) : t("{n}시간", { n: h });
  return t("{m}분", { m });
}

function view(l: Limit, now: number) {
  const left = Math.round(100 - Math.max(0, Math.min(100, l.used)));
  const e = elapsedOf(l, now);
  const reset = l.resetsAt ? resetsIn(l.resetsAt - now) : "";
  const title = [
    t("{w} {n}% 남음", { w: windowLabel(l.window), n: left }),
    ...(reset ? [t("{t} 후 초기화", { t: reset })] : []),
  ].join("\n");
  const pace = paceOf(l, now);
  const paceText = pace && e !== undefined ? t(PACE[pace], { w: spanOf(l.window), p: resetsIn(e * l.window * 60_000), u: 100 - left }) : undefined;
  return { left, reset, title, paceText, low: left <= LOW };
}

const Credits = (p: { credits?: string }) => (
  <Show when={p.credits}>
    {(c) => (
      <span class="lim-credits" title={t("요금제 한도 이후 사용")}>
        {t("크레딧 {n}|left", { n: Number.isFinite(Number(c())) ? Number(c()) : c() })}
      </span>
    )}
  </Show>
);

const colorOf = (service?: string) => ({ "--lim-color": COLOR[service ?? ""] ?? "var(--ink)" });

export function LimitBars(props: { limits: Limit[]; service?: string; now?: number; credits?: string }) {
  const now = () => props.now ?? Date.now();
  return (
    <Show when={props.limits.length || props.credits}>
      <div class="lim-bars" style={colorOf(props.service)}>
        <For each={props.limits}>
          {(l) => {
            const v = () => view(l, now());
            return (
              <div class="lim-row" classList={{ low: v().low }} title={v().title}>
                <span>{windowLabel(l.window)}</span>
                <span class="lim-line-bar"><i style={{ width: `${v().left}%` }} /></span>
                <b>{v().left > 0 ? `${v().left}%` : t("다 씀")}</b>
                <Show when={v().low && v().reset}><em>{t("{t} 후 초기화", { t: v().reset })}</em></Show>
              </div>
            );
          }}
        </For>
        <Credits credits={props.credits} />
      </div>
    </Show>
  );
}

export function LimitLine(props: { limits: Limit[]; service?: string; now?: number }) {
  const v = () => {
    const now = props.now ?? Date.now();
    const l = props.limits.reduce<Limit | undefined>((a, b) => (a && a.used >= b.used ? a : b), undefined);
    return l && { name: windowLabel(l.window), ...view(l, now) };
  };
  return (
    <Show when={v()}>
      {(x) => (
        <span class="lim-line" classList={{ low: x().low }} style={colorOf(props.service)} title={x().paceText ? `${x().title}\n${x().paceText}` : x().title}>
          <span class="lim-line-name">{x().name}</span>
          <span class="lim-line-bar"><i style={{ width: `${x().left}%` }} /></span>
          <b>{x().left > 0 ? `${x().left}%` : t("다 씀")}</b>
          <span class="lim-line-reset"><Show when={x().reset}><Icon name="rotate" size={12} />{x().reset}</Show></span>
        </span>
      )}
    </Show>
  );
}
