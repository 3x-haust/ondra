import { For, Show } from "solid-js";
import { hostStatusText, mirror, splitSpaceId, type HostInfo } from "../state/mirror";
import { ago } from "./bits";
import { reconcile } from "solid-js/store";
import { setState, state } from "../state/store";
import { windowLabel } from "../state/limits";
import { setView } from "../state/ui";
import { reuseOf, type Ctx, type Reuse } from "../state/ctx";
import { AgentMeter } from "./Usage";
import { hasApp, sayHost, shelf } from "../state/shelf";
import { ModelPicker, type RemoteModels } from "./ModelPicker";
import { FarAccountPicker, type FarAccount } from "./AccountPicker";
import { t } from "../i18n";
import { autoOf, fitsPick, isAutoPick } from "../state/autoPick";

export interface Place { host: string; space?: string; account?: string; model?: string; thinking?: string }
type HostAccount = HostInfo["accounts"][number];

export const hostState = (id: string) => hostStatusText(mirror.hosts[id], state.settings.hosts?.find((h) => h.id === id)?.seen, t, ago);
const infoOf = (host: string): HostInfo | undefined => mirror.hosts[host]?.info;

export function hostSpace(host: string, mine: string): string | undefined {
  const s = splitSpaceId(mine);
  return s?.host === host ? s.id : undefined;
}

export function chosenComputer(mine: string = state.space): Place | undefined {
  const host = state.spaces.find((s) => s.id === mine)?.host;
  if (!host) return undefined;
  const space = hostSpace(host, mine);
  if (hasApp(host) && space) {
    const p = shelf(host, "picks")?.[mine] as { account?: string; model?: string } | undefined;
    return { host, space, account: p?.account, model: p?.model };
  }
  const c = state.settings.computers?.[mine];
  const same = c?.host === host;
  return { host, space: hostSpace(host, mine), account: same ? c.account : undefined, model: same ? c.model : undefined, thinking: same ? c.thinking : undefined };
}

function pickAccountOn(mine: string, p: Place, id: string | undefined) {
  if (hasApp(p.host) && p.space) return void sayHost(p.host, "pickAccount", mine, id || "auto");
  setComputer(mine, id ? { host: p.host, account: id } : { host: p.host });
}
function pickModelOn(mine: string, p: Place, model: string, thinking: string) {
  if (hasApp(p.host) && p.space) return void sayHost(p.host, "pickModel", mine, model, thinking);
  setComputer(mine, { ...p, model, thinking });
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
  a ? { models: a.models ?? [], auto: a.model, name: a.name, levels: a.levels, speeds: a.speeds, names: a.names } : undefined;

export function hostModels(p: Place, mine: string): RemoteModels | undefined {
  const own = remoteModels(hostAccount(p, mine));
  if (!own || !isAutoPick(p.account)) return own;
  const pool = hostPool(p, mine);
  return {
    ...own,
    models: [...new Set([...own.models, ...pool.flatMap((a) => a.models ?? [])])],
    levels: Object.assign({}, ...pool.map((a) => a.levels), own.levels),
    speeds: Object.assign({}, ...pool.map((a) => a.speeds), own.speeds),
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
          model={props.place.model ?? (hasApp(props.place.host) ? (a().model ?? "") : "")}
          thinking={props.place.thinking || a().effort || props.rest || ""}
          onChange={(m, th) => pickModelOn(mine(), props.place, m, th)}
        />
      )}
    </Show>
  );
}

const NEAR = 80;

export function HostStatus(props: { place: Place; account?: string; space?: string; running?: boolean; agent?: string; shells?: number; onAccount?: (id: string) => void }) {
  const meter = () => (props.agent ? (shelf(props.place.host, "ctx")?.[props.agent] as { ctx?: Ctx; reuse?: Reuse } | undefined) : undefined);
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
          <FarAccountPicker
            accounts={pool().map(far)}
            current={far(a())}
            auto={auto()}
            only={autoOf(props.place.account)}
            own={!!props.onAccount}
            running={props.running}
            onPick={(id) => (props.onAccount ? id && props.onAccount(id) : pickAccountOn(mine(), props.place, id))}
            onManage={() => setView({ name: "settings", tab: "remote" })}
          />
        )}
      </Show>
      <For each={used().filter((l) => l.used >= NEAR)}>
        {(l) => (
          <span class="st-lim" classList={{ hot: l.used >= NEAR }} data-used={l.used}>
            {l.used >= 100 ? t("{w} 한도 다 씀", { w: windowLabel(l.window) }) : t("{w} 한도 {n}%", { w: windowLabel(l.window), n: Math.round(l.used) })}
          </span>
        )}
      </For>
      <AgentMeter agent={props.agent} accountId={acc()?.id ?? ""} host={props.place.host} now={meter()?.ctx} reuse={reuseOf(meter()?.reuse)} shells={props.shells} />
      <Show when={acc()?.credits && (!used().length || used().some((l) => l.used >= 100))}>
        <span class="st-lim st-credits">{t("크레딧 {n}|left", { n: acc()!.credits! })}</span>
      </Show>
    </div>
  );
}
