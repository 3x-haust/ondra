import { createEffect, createSignal, For, Show } from "solid-js";
import { accountsIn, setState, state } from "../state/store";
import type { Account } from "../state/types";
import { creditsOf, emails, loadEmail, refreshAllLimits, refreshLimits, usageOf } from "../state/limits";
import { setView } from "../state/ui";
import { Logo } from "./Logos";
import { Icon } from "./Icon";
import { LimitBars } from "./LimitBars";
import { usePop } from "./ModelPicker";
import { t } from "../i18n";
import { autoOf, autoServices, isAutoPick, service, servicesOf } from "../state/autoPick";

export { service };
const services = (a: Account) => servicesOf(a);
const autoName = (pick?: string) => (autoOf(pick) ? t("{service}만 자동", { service: autoOf(pick)! }) : t("자동"));
const find = (a: Account | string | undefined) => (typeof a === "string" ? state.accounts.find((x) => x.id === a) : a);
const ownLabel = (a: Account) => (a.label && !state.spaces.some((s) => a.label === s.label || a.label.startsWith(`${s.label} `)) ? a.label : "");
export function accountName(account: Account | string | undefined, short = false): string {
  const a = find(account);
  if (!a) return "";
  const own = ownLabel(a);
  if (own) return own;
  const who = services(a).join(" · ");
  const mail = short ? "" : emails[a.id];
  if (who) return [who, mail].filter(Boolean).join(" · ");
  return emails[a.id] || (a.label ? t(a.label) : t("로그인 필요"));
}

export function AccountPicker(props: {
  accountId: string;
  space: string;
  onPick?: (id: string) => void;
  running?: boolean;
}) {
  const [open, setOpen] = usePop();
  const [room, setRoom] = createSignal<{ up: boolean; max: number }>({ up: true, max: 480 });
  const toggle = (el: HTMLElement) => {
    if (!open()) {
      const r = el.getBoundingClientRect();
      const up = r.top > innerHeight - r.bottom;
      setRoom({ up, max: Math.max(160, (up ? r.top : innerHeight - r.bottom) - 16) });
    }
    setOpen(!open());
  };
  const pool = () => accountsIn(props.space);
  const pick = () => state.accountPick?.[props.space] ?? "auto";
  const auto = () => !props.onPick && isAutoPick(pick());
  const autos = () => autoServices(pool().filter((x) => x.providers.length).map(services));
  createEffect(() => {
    if (!open()) return;
    for (const x of pool()) {
      void loadEmail(x.id).catch(() => {});
      void refreshLimits(x.id);
    }
  });
  const [renewing, setRenewing] = createSignal(false);
  const renew = async () => {
    if (renewing()) return;
    setRenewing(true);
    await refreshAllLimits(pool().map((x) => x.id)).finally(() => setRenewing(false));
  };
  const choose = (id: string) => {
    setOpen(false);
    if (props.onPick) return props.onPick(id === "auto" ? props.accountId : id);
    setState("accountPick", (m) => ({ ...(m ?? {}), [props.space]: id }));
    if (state.modelPick?.[props.space]) setState("modelPick", props.space, undefined!);
  };
  const Logos = (p: { id: string }) => (
    <For each={[...new Set((state.accounts.find((x) => x.id === p.id)?.providers ?? []).map(service))]}>{(x) => <Logo name={x === "Claude" ? "claude" : x} size={12} />}</For>
  );
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button
        class="st-acc"
        classList={{ on: open() }}
        aria-label={auto() ? autoName(pick()) : accountName(props.accountId)}
        title={auto() ? autoName(pick()) : accountName(props.accountId)}
        onClick={(e) => toggle(e.currentTarget)}
      >
        <Show when={!auto()}><Logos id={props.accountId} /></Show>
        <span class="st-acc-name">{auto() ? autoName(pick()) : accountName(props.accountId, true)}</span>
        <Icon name="chevron" size={12} class="st-acc-chev" />
      </button>
      <Show when={open()}>
        <div class="pop acc-pop" classList={{ up: room().up }} style={{ "max-height": `${room().max}px`, "overflow-y": "auto" }}>
          <div class="pop-label">
            {t("계정")}
            <button type="button" class="icon-btn sm acc-renew" classList={{ busy: renewing() }} title={t("사용량 새로고침")} aria-label={t("사용량 새로고침")} disabled={renewing()} onClick={() => void renew()}>
              <Icon name="refresh" size={12} />
            </button>
          </div>
          <Show when={!props.onPick}>
            <button type="button" class="pop-item" onClick={() => choose("auto")}>
              <span class="pop-item-main">{t("자동")}</span>
              <Show when={pick() === "auto"}><Icon name="check" size={14} /></Show>
            </button>
            <For each={autos()}>
              {(s) => (
                <button type="button" class="pop-item" onClick={() => choose(`auto:${s}`)}>
                  <span class="pop-item-main">{t("{service}만 자동", { service: s })}</span>
                  <Show when={pick() === `auto:${s}`}><Icon name="check" size={14} /></Show>
                </button>
              )}
            </For>
          </Show>
          <For each={pool()}>
            {(x) => (
              <button type="button" class="pop-item" disabled={props.running && x.id !== props.accountId} onClick={() => choose(x.id)}>
                <span class="pop-item-main">
                  <span class="acc-row">
                    <Logos id={x.id} />
                    <span class="acc-name">{accountName(x, true)}</span>
                    <Show when={emails[x.id] && emails[x.id] !== accountName(x, true)}><span class="acc-email">{emails[x.id]}</span></Show>
                  </span>
                  <Show when={x.providers.length} fallback={<span class="pop-item-sub">{t("로그인 필요")}</span>}>
                    <LimitBars limits={usageOf(x.id)} service={services(x)[0]} credits={creditsOf(x.id)} />
                  </Show>
                </span>
                <Show when={props.onPick ? x.id === props.accountId : pick() === x.id}><Icon name="check" size={14} /></Show>
              </button>
            )}
          </For>
          <div class="pop-sep" />
          <button type="button" class="pop-item" onClick={() => (setOpen(false), setView({ name: "settings", tab: "accounts" }))}>
            <span class="pop-item-main">{t("계정 관리")}</span>
          </button>
        </div>
      </Show>
    </div>
  );
}

export interface FarAccount { id: string; name: string; email?: string; services: string[]; usage: string }

export function FarAccountPicker(props: { accounts: FarAccount[]; current?: FarAccount; auto: boolean; only?: string; onPick: (id: string | undefined) => void; onManage: () => void; title?: string }) {
  const [open, setOpen] = usePop();
  const [room, setRoom] = createSignal<{ up: boolean; max: number }>({ up: true, max: 480 });
  const toggle = (el: HTMLElement) => {
    if (!open()) {
      const r = el.getBoundingClientRect();
      const up = r.top > innerHeight - r.bottom;
      setRoom({ up, max: Math.max(160, (up ? r.top : innerHeight - r.bottom) - 16) });
    }
    setOpen(!open());
  };
  const choose = (id: string | undefined) => (setOpen(false), props.onPick(id));
  const Logos = (p: { a?: FarAccount }) => <For each={p.a?.services ?? []}>{(x) => <Logo name={x === "Claude" ? "claude" : x} size={12} />}</For>;
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button class="st-acc" classList={{ on: open() }} aria-label={props.current?.name} title={props.title} onClick={(e) => toggle(e.currentTarget)}>
        <Show when={!props.auto}><Logos a={props.current} /></Show>
        <span class="st-acc-name">{props.auto ? autoName(props.only && `auto:${props.only}`) : props.current?.name}</span>
        <Icon name="chevron" size={12} class="st-acc-chev" />
      </button>
      <Show when={open()}>
        <div class="pop acc-pop" classList={{ up: room().up }} style={{ "max-height": `${room().max}px`, "overflow-y": "auto" }}>
          <div class="pop-label">{t("계정")}</div>
          <button type="button" class="pop-item" onClick={() => choose(undefined)}>
            <span class="pop-item-main">{t("자동")}</span>
            <Show when={props.auto && !props.only}><Icon name="check" size={14} /></Show>
          </button>
          <For each={autoServices(props.accounts.map((x) => x.services))}>
            {(s) => (
              <button type="button" class="pop-item" onClick={() => choose(`auto:${s}`)}>
                <span class="pop-item-main">{t("{service}만 자동", { service: s })}</span>
                <Show when={props.auto && props.only === s}><Icon name="check" size={14} /></Show>
              </button>
            )}
          </For>
          <For each={props.accounts}>
            {(x) => (
              <button type="button" class="pop-item" onClick={() => choose(x.id)}>
                <span class="pop-item-main">
                  <span class="acc-row">
                    <Logos a={x} />
                    <span class="acc-name">{x.name}</span>
                    <Show when={x.email && x.email !== x.name}><span class="acc-email">{x.email}</span></Show>
                  </span>
                  <span class="pop-item-sub">{x.usage}</span>
                </span>
                <Show when={!props.auto && props.current?.id === x.id}><Icon name="check" size={14} /></Show>
              </button>
            )}
          </For>
          <div class="pop-sep" />
          <button type="button" class="pop-item" onClick={() => (setOpen(false), props.onManage())}>
            <span class="pop-item-main">{t("계정 관리")}</span>
          </button>
        </div>
      </Show>
    </div>
  );
}
