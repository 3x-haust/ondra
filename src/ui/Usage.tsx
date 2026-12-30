import { openPanel, setAgentShells } from "../state/ui";
import { createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { AccountPicker } from "./AccountPicker";
import { creditsOf, loadEmail, pooled, refreshLimits, resetIn, usageOf, windowLabel } from "../state/limits";
import { ctx, pctText, reusePct } from "../state/ctx";
import type { Ctx } from "../state/ctx";
import type { Permission, Usage } from "../state/types";
import { ctxShare, tokens, now } from "./bits";
import { state, taskById } from "../state/store";
import { ContextSheet } from "../views/Context";
import { t } from "../i18n";

const limitsShown = (id: string, model?: string) => {
  const a = state.accounts.find((x) => x.id === id);
  if (!a?.providers.length) return [];
  const m = model || a.model;
  return a.connection?.pool ? pooled(id, /claude/i.test(m) ? "Claude" : "ChatGPT", now()) : usageOf(id, now());
};

const promptOf = (u: Usage) => u.input + u.cacheRead + u.cacheWrite;

const secs = (ms: number) => {
  if (ms < 60_000) return t("{s}초", { s: (ms / 1000).toFixed(1) });
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return s ? t("{m}분 {s}초", { m, s }) : t("{m}분", { m });
};

export function UsageLine(props: { u: Usage; lead?: string }) {
  const detail = () =>
    [
      `${t("입력 {n}", { n: tokens(promptOf(props.u)) })} (${[t("새로 {n}", { n: tokens(props.u.input) }), t("캐시 {n}", { n: tokens(props.u.cacheRead) }), ...(props.u.cacheWrite ? [t("캐시 저장 {n}", { n: tokens(props.u.cacheWrite) })] : [])].join(" · ")})`,
      t("출력 {n}", { n: tokens(props.u.output) }),
      ...(props.u.limits ?? []).map((l) => `${windowLabel(l.window)} ${l.used}%`),
    ].join(" · ");
  return (
    <div class="usage-line" title={detail()}>
      <Show when={props.lead}><span>{props.lead}</span></Show>
      <Show when={props.u.tps}><span>{t("초당 {n}토큰", { n: props.u.tps! })}</span></Show>
      <Show when={promptOf(props.u)}>
        <span class="usage-cache" title={t("캐시 적중률")}>{t("캐시 {p}%", { p: pctText((props.u.cacheRead / promptOf(props.u)) * 100) })}</span>
      </Show>
      <Show when={props.u.ms}><span>{secs(props.u.ms!)}</span></Show>
      <span>{t("입력 {n}", { n: tokens(promptOf(props.u)) })}</span>
      <span>{t("출력 {n}", { n: tokens(props.u.output) })}</span>
    </div>
  );
}

const NEAR = 80;
const RING = 2 * Math.PI * 6;
const Gauge = (p: { share: number }) => (
  <svg class="st-ring" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
    <circle cx="8" cy="8" r="6" />
    <circle cx="8" cy="8" r="6" stroke-dasharray={`${Math.min(1, p.share) * RING} ${RING}`} />
  </svg>
);

export function StatusLine(props: { accountId: string; space?: string; onAccount?: (id: string) => void; running?: boolean; agent?: string; permission?: Permission; shells?: number; onCompact?: () => void; last?: Usage }) {
  onMount(() => {
    void refreshLimits(props.accountId);
    void loadEmail(props.accountId);
  });
  const all = () => limitsShown(props.accountId, props.agent?.startsWith("t:") ? taskById(props.agent.slice(2))?.model : undefined);
  const list = () => all().filter((l) => l.used >= NEAR);
  const showCredits = () => !!creditsOf(props.accountId) && (!limitsShown(props.accountId).length || list().some((l) => l.used >= 100));
  const notStarted = () => {
    const tk = props.agent?.startsWith("t:") ? taskById(props.agent.slice(2)) : undefined;
    return tk?.status === "queued" && !tk.startedAt;
  };
  const c = () => (props.agent && !notStarted() ? ctx[props.agent] : undefined);
  const any = () => !!state.accounts.some((a) => a.id === props.accountId) || !!c() || !!props.shells;
  let line: HTMLDivElement | undefined;
  const fit = () => {
    const el = line;
    if (!el || !el.isConnected) return;
    el.classList.add("st-measure");
    el.querySelectorAll(".st-drop").forEach((x) => x.classList.remove("st-drop"));
    const over = () => el.scrollWidth > el.clientWidth + 1;
    const drop = (sel: string, one = false) => {
      const xs = [...el.querySelectorAll(sel)].reverse();
      for (const x of xs) {
        if (!over()) return;
        x.classList.add("st-drop");
        if (!one) xs.forEach((y) => y.classList.add("st-drop"));
      }
    };
    for (const sel of [".st-sh", ".st-cache", ".st-credits"]) drop(sel);
    const wins = [...el.querySelectorAll<HTMLElement>(".st-lim:not(.st-credits)")].sort((a, b) => Number(a.dataset.used) - Number(b.dataset.used));
    for (const x of wins) {
      if (!over()) break;
      x.classList.add("st-drop");
    }
    el.classList.remove("st-measure");
  };
  const watch = (el: HTMLDivElement) => {
    line = el;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    const mo = new MutationObserver(fit);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    queueMicrotask(fit);
    onCleanup(() => (ro.disconnect(), mo.disconnect()));
  };
  return (
    <Show when={any()}>
    <div class="status-line" ref={watch}>
      <Show when={state.accounts.find((a) => a.id === props.accountId)}>
        {(a) => <AccountPicker accountId={a().id} space={props.space ?? a().space} onPick={props.onAccount} running={props.running} />}
      </Show>
      <For each={list()}>
        {(l) => (
          <span class="st-lim" classList={{ hot: l.used >= NEAR }} data-used={l.used} title={l.resetsAt ? t("{t} 후 초기화", { t: resetIn(l.resetsAt - Date.now()) }) : undefined}>
            {l.used >= 100 ? t("{w} 한도 다 씀", { w: windowLabel(l.window) }) : t("{w} 한도 {n}%", { w: windowLabel(l.window), n: Math.round(l.used) })}
          </span>
        )}
      </For>
      <Show when={showCredits() && creditsOf(props.accountId)}>
        {(c) => <span class="st-lim st-credits" title={t("요금제 한도 이후 사용")}>{t("크레딧 {n}|left", { n: Number.isFinite(Number(c())) ? Number(c()) : c() })}</span>}
      </Show>
      <AgentMeter agent={props.agent} accountId={props.accountId} now={c()} reuse={props.agent ? reusePct(props.agent) : undefined} shells={props.shells} />
    </div>
    </Show>
  );
}

export function AgentMeter(props: { agent?: string; accountId: string; now?: Ctx; reuse?: number; shells?: number; host?: string }) {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Show when={props.now}>
        {(x) => (
          <button
            class="st-ctx"
            classList={{ hot: !!x().window && x().tokens / x().window >= 0.7 }}
            title={t("컨텍스트 {a} / {b}", { a: tokens(x().tokens), b: tokens(x().window) })}
            aria-label={t("컨텍스트 {a} / {b}", { a: tokens(x().tokens), b: tokens(x().window) })}
            onClick={() => setOpen(true)}
          >
            <Gauge share={x().window ? x().tokens / x().window : 0} />
            <Show when={x().window && x().tokens / x().window >= 0.7}>{ctxShare(x().tokens, x().window)}</Show>
          </button>
        )}
      </Show>
      <Show when={props.agent && open()}>
        <ContextSheet agent={props.agent!} accountId={props.accountId} host={props.host} known={props.now} onClose={() => setOpen(false)} />
      </Show>
      <Show when={props.reuse !== undefined}>
        <span class="st-cache" classList={{ low: props.reuse! < 90 }} title={t("캐시 적중률")}>
          {t("캐시 {p}%", { p: pctText(props.reuse!) })}
        </span>
      </Show>
      <Show when={props.shells}>
        <button class="st-sh" onClick={() => (openPanel("terminal"), setAgentShells(true))}>{t("터미널 {n}", { n: props.shells! })}</button>
      </Show>
    </>
  );
}
