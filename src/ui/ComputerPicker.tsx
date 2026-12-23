import { For, Show } from "solid-js";
import { hostStatusText, mirror, splitSpaceId, type HostInfo } from "../state/mirror";
import { ago } from "./bits";
import { reconcile } from "solid-js/store";
import { setState, state } from "../state/store";
import { windowLabel } from "../state/limits";
import { setView } from "../state/ui";
import { Logo } from "./Logos";
import { ModelPicker, type RemoteModels } from "./ModelPicker";
import { FarAccountPicker, type FarAccount } from "./AccountPicker";
import { t } from "../i18n";
import { autoOf, fitsPick, isAutoPick } from "../state/autoPick";

export interface Place { host: string; space?: string; account?: string; model?: string; thinking?: string }
type HostAccount = HostInfo["accounts"][number];

export const hostState = (id: string) => hostStatusText(mirror.hosts[id], state.settings.hosts?.find((h) => h.id === id)?.seen, t, ago);
const hostName = (id: string) => state.settings.hosts?.find((h) => h.id === id)?.name ?? t("기기");
const infoOf = (host: string): HostInfo | undefined => mirror.hosts[host]?.info;

export function hostSpace(host: string, mine: string): string | undefined {
  const s = splitSpaceId(mine);
  return s?.host === host ? s.id : undefined;
}

export function chosenComputer(mine: string = state.space): Place | undefined {
  const host = state.spaces.find((s) => s.id === mine)?.host;
  if (!host) return undefined;
  const c = state.settings.computers?.[mine];
  const same = c?.host === host;
  return { host, space: hostSpace(host, mine), account: same ? c.account : undefined, model: same ? c.model : undefined, thinking: same ? c.thinking : undefined };
}

export function setComputer(mine: string, p: Omit<Place, "space"> | undefined) {
  if (!state.settings.computers) setState("settings", "computers", {});
  if (!p) setState("settings", "computers", mine, undefined!);
  else setState("settings", "computers", mine, reconcile({ host: p.host, account: p.account, model: p.model, thinking: p.thinking }));
}

function hostPool(p: Place, mine: string): HostAccount[] {
  const sp = p.space ?? hostSpace(p.host, mine);
  const all = (infoOf(p.host)?.accounts ?? []).filter((a) => !sp || a.space === sp);
  const fit = all.filter((a) => fitsPick(a.services, p.account));
  return fit.length ? fit : all;
}

export function hostAccount(p: Place, mine: string, own?: string): HostAccount | undefined {
  const info = infoOf(p.host);
  if (!info) return undefined;
  if (own) return info.accounts.find((a) => a.id === own);
  const sp = p.space ?? hostSpace(p.host, mine);
  const every = hostPool(p, mine);
  const able = p.model && isAutoPick(p.account) ? every.filter((a) => a.models?.includes(p.model!)) : [];
  const pool = able.length ? able : every;
  const found = pool.find((a) => a.id === p.account) ?? pool.find((a) => a.id === (sp ? info.pick[sp] : undefined));
  if (found || (!autoOf(p.account) && !able.length)) return found ?? pool[0];
  const now = Date.now();
  const load = (a: HostAccount) => Math.max(0, ...a.limits.map((l) => (l.resetsAt && l.resetsAt <= now ? 0 : l.used)));
  return [...pool].sort((a, b) => load(a) - load(b))[0];
}

export const remoteModels = (a: HostAccount | undefined): RemoteModels | undefined =>
  a ? { models: a.models ?? [], auto: a.model, name: a.name, levels: a.levels, names: a.names } : undefined;

export function hostModels(p: Place, mine: string): RemoteModels | undefined {
  const own = remoteModels(hostAccount(p, mine));
  if (!own || !isAutoPick(p.account)) return own;
  const pool = hostPool(p, mine);
  return {
    ...own,
    models: [...new Set([...own.models, ...pool.flatMap((a) => a.models ?? [])])],
    levels: Object.assign({}, ...pool.map((a) => a.levels), own.levels),
    names: Object.assign({}, ...pool.map((a) => a.names), own.names),
  };
}

export const thisComputer = () => (/Macintosh/.test(navigator.userAgent) ? t("이 Mac") : t("이 기기"));

export function HostModel(props: { place: Place; space?: string; up?: boolean; rest?: string }) {
  const mine = () => props.space ?? state.space;
  const acc = () => hostAccount(props.place, mine());
  return (
    <Show when={acc()}>
      {(a) => (
        <ModelPicker
          up={props.up}
          accountId={a().id}
          remote={hostModels(props.place, mine())}
          model={props.place.model ?? ""}
          thinking={props.place.thinking || a().effort || props.rest || ""}
          onChange={(m, th) => setComputer(mine(), { ...props.place, model: m, thinking: th })}
        />
      )}
    </Show>
  );
}

const NEAR = 80;

export function HostStatus(props: { place: Place; account?: string; space?: string }) {
  const mine = () => props.space ?? state.space;
  const info = () => infoOf(props.place.host);
  const sp = () => props.place.space ?? hostSpace(props.place.host, mine());
  const pool = () => (info()?.accounts ?? []).filter((a) => !sp() || a.space === sp());
  const auto = () => !props.account && isAutoPick(props.place.account);
  const acc = () => hostAccount(props.place, mine(), props.account);
  const usageText = (a: HostAccount) => {
    const now = Date.now();
    const wins = a.limits.filter((l) => l.window > 0).map((l) => t("{w} {n}% 사용", { w: windowLabel(l.window), n: Math.round(l.resetsAt && l.resetsAt <= now ? 0 : l.used) }));
    const n = Number(a.credits);
    const cr = a.credits ? [Number.isFinite(n) ? t("크레딧 {n}", { n }) : `${t("크레딧")} ${a.credits}`] : [];
    return [...wins, ...cr].join(" · ");
  };
  const far = (a: HostAccount): FarAccount => ({ id: a.id, name: a.name, email: a.email, services: a.services, usage: usageText(a) });
  const used = () => (acc()?.limits ?? []).filter((l) => l.window > 0).map((l) => (l.resetsAt && l.resetsAt <= Date.now() ? { ...l, used: 0 } : l));
  return (
    <div class="status-line">
      <Show when={acc()}>
        {(a) => (
          <Show
            when={!props.account}
            fallback={
              <span class="st-acc" title={t("{name}의 계정", { name: hostName(props.place.host) })}>
                <For each={a().services}>{(x) => <Logo name={x === "Claude" ? "claude" : x} size={12} />}</For>
                <span class="st-acc-name">{a().name}</span>
              </span>
            }
          >
            <FarAccountPicker
              accounts={pool().map(far)}
              current={far(a())}
              auto={auto()}
              only={autoOf(props.place.account)}
              title={t("{name}의 계정", { name: hostName(props.place.host) })}
              onPick={(id) => setComputer(mine(), id ? { host: props.place.host, account: id } : { host: props.place.host })}
              onManage={() => setView({ name: "settings", tab: "remote" })}
            />
          </Show>
        )}
      </Show>
      <For each={used()}>
        {(l) => (
          <span class="st-lim" classList={{ hot: l.used >= NEAR }} data-used={l.used}>
            {l.used >= 100 ? t("{w} 한도 다 씀", { w: windowLabel(l.window) }) : t("{w} 한도 {n}%", { w: windowLabel(l.window), n: Math.round(l.used) })}
          </span>
        )}
      </For>
      <Show when={acc()?.credits && (!used().length || used().some((l) => l.used >= 100))}>
        <span class="st-lim st-credits">{t("크레딧 {n}|left", { n: acc()!.credits! })}</span>
      </Show>
    </div>
  );
}
