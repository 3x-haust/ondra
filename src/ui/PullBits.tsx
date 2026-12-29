import { createSignal, Show, type JSX } from "solid-js";
import type { PrCheck, PrView } from "../engine/prView";
import { waitOf, type PullRow, type Wait } from "../engine/pulls";
import { inTauri } from "../lib/native";
import { kept } from "../state/viewState";
import { t } from "../i18n";
import { Fold } from "./Fold";
import { Icon } from "./Icon";

const HUES = [212, 262, 330, 18, 38, 152, 186];
const hueOf = (s: string) => HUES[[...s].reduce((h, c) => (h ^ c.codePointAt(0)!) * 16777619 >>> 0, 2166136261) % HUES.length];

export function Face(props: { who: string; size?: number; state?: string }) {
  const [lost, setLost] = createSignal(false);
  const size = () => props.size ?? 16;
  const plain = () => /^[a-z0-9-]{1,39}$/i.test(props.who);
  const mark = () => (props.state === "APPROVED" ? "ok" : props.state === "CHANGES_REQUESTED" ? "bad" : undefined);
  return (
    <span class="face" title={props.who} data-state={mark()} style={{ width: `${size()}px`, height: `${size()}px`, "--hue": hueOf(props.who), "font-size": `${Math.round(size() * 0.52)}px` }}>
      <Show when={inTauri && plain() && !lost()} fallback={(props.who[0] ?? "?").toUpperCase()}>
        <img src={`https://github.com/${props.who}.png?size=${size() * 2}`} alt="" loading="lazy" onError={() => setLost(true)} />
      </Show>
    </span>
  );
}

export function StateGlyph(props: { state: PrView["state"]; draft: boolean; conflict?: boolean; size?: number }) {
  const s = (): [string, string, string] =>
    props.state === "MERGED" ? ["merge", "merged", "병합됨"] : props.state === "CLOSED" ? ["prClosed", "bad", "닫힘"] : props.draft ? ["prDraft", "", "초안"] : ["pr", "ok", "열림"];
  return (
    <span class="pl-glyph" data-tone={s()[1]} role="img" aria-label={t(s()[2])} title={t(s()[2])}>
      <Icon name={s()[0]} size={props.size ?? 16} />
      <Show when={props.conflict && props.state === "OPEN"}><i class="pl-clash" /></Show>
    </span>
  );
}

const WAITS: Record<Wait, [string, string, string]> = {
  bad: ["circleX", "bad", "검사 실패"],
  conflict: ["alert", "bad", "충돌"],
  ask: ["userNo", "ask", "수정 요청"],
  draft: ["prDraft", "", "초안"],
  you: ["eye", "", "내 리뷰 차례"],
  run: ["circleDot", "ask", "검사 중"],
  wait: ["user", "", "리뷰 대기"],
  ready: ["done", "ok", "병합 가능"],
  ok: ["done", "ok", "검사 통과"],
};
export function Waiting(props: { r: PullRow }) {
  return <Show when={waitOf(props.r)}>{(w) => <span class="pl-wait" data-tone={WAITS[w()][1]}><Icon name={WAITS[w()][0]} size={13} /><span>{t(WAITS[w()][2])}</span></span>}</Show>;
}

export function Labels(props: { labels: { name: string; color: string }[]; max?: number }) {
  const shown = () => props.labels.slice(0, props.max ?? 20);
  return (
    <>
      {shown().map((l) => <span class="pl-label" style={/^[0-9a-f]{6}$/i.test(l.color) ? { "--label": `#${l.color}` } : {}}>{l.name}</span>)}
      <Show when={props.labels.length > shown().length}><span class="pl-label">+{props.labels.length - shown().length}</span></Show>
    </>
  );
}

const CHECK: Record<PrCheck["state"], [string, string, string]> = { ok: ["done", "ok", "통과"], bad: ["circleX", "bad", "실패"], run: ["circleDot", "ask", "도는 중"], skip: ["circleSlash", "", "건너뜀"] };
export const CheckIcon = (props: { state: PrCheck["state"] }) => <span class="pl-tone" data-tone={CHECK[props.state][1]}><Icon name={CHECK[props.state][0]} size={14} /></span>;
export const checkWord = (s: PrCheck["state"]) => t(CHECK[s][2]);

export function Section(props: { id: string; title: string; open?: boolean; side?: JSX.Element; children: JSX.Element }) {
  const [open, setOpen] = kept(props.id, props.open ?? true);
  return (
    <section class="pl-sec">
      <div class="pl-sec-head">
        <button aria-expanded={open()} onClick={() => setOpen(!open())}>{props.title}<Icon name="chevron" size={13} class={open() ? "open" : ""} /></button>
        {props.side}
      </div>
      <Fold open={open()}><div class="pl-sec-body">{props.children}</div></Fold>
    </section>
  );
}
