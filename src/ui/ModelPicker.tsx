import { batch, createEffect, createResource, createSignal, For, Show } from "solid-js";
import { accountById } from "../state/store";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import type { Permission } from "../state/types";
import { ensureModel, modelsNow, offers, rankModels, refreshModels } from "../engine/modelList";
import { Icon } from "./Icon";
import { Logo } from "./Logos";
import { accountName } from "./AccountPicker";
import { canUseTools, connectionOf, connModelLabel, effortLevels, effortShown, modeShown, nearLevel, speedsFor } from "../engine/connections";
import { joinMode, PERSISTENT, splitMode, type Speed } from "../../extensions/lib/modes";
import { t } from "../i18n";
import { anyPop, closePops, usePop } from "./pops";

export const EFFORTS: { id: string; label: string; name: string }[] = [
  { id: "low", label: "low", name: "낮음" },
  { id: "medium", label: "medium", name: "보통" },
  { id: "high", label: "high", name: "높음" },
  { id: "xhigh", label: "xhigh", name: "매우 높음" },
  { id: "max", label: "max", name: "최대" },
  { id: PERSISTENT, label: "persistent", name: "끝까지" },
];
const effortLabel = (id: string) => t(EFFORTS.find((e) => e.id === id)?.name ?? id);
export function effortOf(value: string | undefined): string {
  const { effort, speed } = splitMode(value);
  return joinMode(EFFORTS.some((e) => e.id === effort) ? effort : "high", speed);
}
export const speedLabel = (s: string) => (s === "ultrafast" ? t("초고속") : s === "fast" ? t("빠르게") : t("보통 속도"));
function speedCost(model: string, speed: string): string {
  if (speed === "ultrafast") return t("최대 4.5배 빠르게 · 사용량을 훨씬 많이 써요");
  if (/claude/i.test(model)) return t("최대 2.5배 빠르게 · 추가 요금이 들어요");
  return /astra|6\.[12]-sol/i.test(model) ? t("2배 빠르게 · 사용량을 더 써요") : t("1.5배 빠르게 · 사용량을 더 써요");
}

export function prettyModel(m: string): string {
  const id = m.split("/").pop() ?? m;
  return id
    .split("-")
    .filter(Boolean)
    .map((p, i) => (i === 0 && /^(gpt|o\d)/i.test(p) ? p.toUpperCase() : /^\d/.test(p) ? p : p[0].toUpperCase() + p.slice(1)))
    .join(" ")
    .replace(/^GPT (\d)/, "GPT-$1")
    .replace(/^Claude (\w+) (\d+) (\d+)/, "Claude $1 $2.$3");
}


export { anyPop, closePops, usePop };

function clipBox(el: HTMLElement) {
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (/(auto|scroll|hidden|clip)/.test(`${o.overflowY}${o.overflowX}`)) {
      const r = p.getBoundingClientRect();
      return { top: Math.max(0, r.top), bottom: Math.min(innerHeight, r.bottom) };
    }
  }
  return { top: 0, bottom: innerHeight };
}

export function placePop(el: HTMLElement) {
  const host = (el.offsetParent as HTMLElement | null) ?? el.parentElement;
  if (!host || !el.isConnected) return;
  const a = host.getBoundingClientRect();
  const box = clipBox(host);
  const gap = 6;
  const above = a.top - box.top - gap - 4;
  const below = box.bottom - a.bottom - gap - 4;
  el.style.maxHeight = "";
  const h = el.offsetHeight;
  const r = el.getBoundingClientRect();
  const prefer = el.closest<HTMLElement>("[data-pops]")?.dataset.pops;
  const wasUp = prefer === "down" ? false : prefer === "up" ? true : r.bottom <= a.top + 1;
  const up = prefer === "up" ? above >= Math.min(h, 240) || above >= below : wasUp ? h <= above || above >= below : !(h <= below || below >= above);
  el.style.top = up ? "auto" : `calc(100% + ${gap}px)`;
  el.style.bottom = up ? `calc(100% + ${gap}px)` : "auto";
  el.classList.toggle("up", up);
  const room = Math.floor(up ? above : below);
  if (h > room) {
    el.style.maxHeight = `${Math.max(120, room)}px`;
    el.style.overflowY = "auto";
  }
}

export interface RemoteModels {
  models: string[];
  auto?: string;
  name: string;
  levels?: Record<string, string[]>;
  speeds?: Record<string, string[]>;
  names?: Record<string, string>;
}

export function ModelPicker(props: {
  accountId: string;
  accounts?: string[];
  model: string;
  thinking: string;
  onChange: (model: string, thinking: string) => void;
  effortOf?: (model: string) => string;
  up?: boolean;
  brief?: boolean;
  remote?: RemoteModels;
}) {
  const [open, setOpen] = usePop();
  const ids = () => [...new Set([props.accountId, ...(props.accounts ?? [])])].filter(Boolean);
  const union = (lists: (string[] | undefined)[]) => (lists.some(Boolean) ? [...new Set(lists.flatMap((l) => l ?? []))] : undefined);
  const [asked] = createResource(() => (open() && !props.remote ? ids().join(" ") : false), async (k) => union(await Promise.all((k as string).split(" ").map((id) => refreshModels(id)))));
  const models = () => (props.remote ? props.remote.models : (union(ids().map(modelsNow)) ?? asked()));
  const owner = (m: string) => ids().find((id) => offers(id, m)) ?? props.accountId;
  const loading = () => !models() && asked.loading;
  const [showOld, setShowOld] = createSignal(false);
  const [q, setQ] = createSignal("");
  const auto = () => (props.remote ? props.remote.auto : accountById(props.accountId)?.model);
  const direct = (m: string) => (props.remote ? !!props.remote.names?.[m] : !!connectionOf(owner(m)));
  const nameOf = (m: string) => (props.remote ? props.remote.names?.[m] : connModelLabel(owner(m), m)) ?? prettyModel(m);
  const label = () => (props.model ? nameOf(props.model) : auto() ? nameOf(auto()!) : t("모델 선택"));
  const noTools = (m: string) => (props.remote ? false : !canUseTools(owner(m), m));
  const current = () => props.model || auto() || "";
  createEffect(() => !props.remote && !current() && props.accountId && void ensureModel(props.accountId));
  const levelsFor = (m: string) => {
    const l = props.remote ? props.remote.levels?.[m] : effortLevels(owner(m), m);
    return props.brief ? l?.filter((x) => x !== PERSISTENT) : l;
  };
  const levels = () => levelsFor(current());
  const speeds = () => (props.remote ? props.remote.speeds?.[current()] ?? [] : speedsFor(owner(current()), current()));
  const effortIn = (m: string) => (props.remote || props.brief ? nearLevel(levelsFor(m), splitMode(effortOf(props.thinking)).effort) : effortShown(owner(m), m, effortOf(props.thinking)));
  const effort = () => effortIn(current());
  const speed = (): Speed => {
    const s = splitMode(props.thinking).speed;
    return effort() && speeds().includes(s) ? s : "";
  };
  const picked = (m: string) => {
    if (!props.effortOf) return m === current() ? joinMode(effort(), speed()) : effortIn(m);
    const own = props.effortOf(m);
    return own && !props.remote ? modeShown(owner(m), m, effortOf(own)) : own;
  };
  const all = () => {
    const l = models();
    return l ? [...new Set([...l, current()])].filter(Boolean) : [];
  };
  const routed = () => all().filter((m) => !direct(m));
  const ranked = () => rankModels(routed());
  const long = () => routed().length > 6;
  const byProvider = (list: string[]): [string, string[]][] => [...new Set(list.map((m) => m.split("/")[0]))].map((pv) => [pv, list.filter((m) => m.split("/")[0] === pv)]);
  const often = () => (long() ? ranked().often : []);
  const groups = (): [string, string[]][] =>
    long() ? [...ranked().latest, ...byProvider(all().filter(direct))] : byProvider(all());
  const older = () => (long() ? ranked().older : []);
  const found = () => {
    const k = q().trim().toLowerCase();
    return k ? all().filter((m) => m.toLowerCase().includes(k) || nameOf(m).toLowerCase().includes(k)) : null;
  };
  const PROVIDER: Record<string, string> = { "openai-codex": "ChatGPT", openai: "OpenAI", anthropic: "Claude", google: "Google" };
  const provider = (id: string) => PROVIDER[id] ?? id;
  const heading = (id: string, m: string) => (!props.remote && direct(m) && accountName(owner(m), true)) || provider(id);
  const maker = (m: string) => (/claude/i.test(m) ? "claude" : /gpt|codex|chatgpt|openai/i.test(m) ? "ChatGPT" : /gemini/i.test(m) ? "Gemini" : m.split("/").pop());
  const [listing, setListing] = createSignal(false);
  const plain = () => levels()?.length === 0;
  let pop: HTMLDivElement | undefined;
  const choose = (m: string) => {
    const none = levelsFor(m)?.length === 0;
    props.onChange(m, picked(m));
    setQ("");
    if (none) return void setOpen(false);
    setListing(false);
    requestAnimationFrame(() => pop?.querySelector<HTMLElement>(".eff-track")?.focus({ preventScroll: true }));
  };
  const Item = (p: { m: string }) => (
    <button type="button" class="pop-item" classList={{ on: current() === p.m }} onClick={() => choose(p.m)}>
      <span class="pop-item-main">{nameOf(p.m)}</span>
      <Show when={noTools(p.m)}><span class="model-tag" title={t("도구 없이 대화만 해요")}>{t("도구 없음")}</span></Show>
      <Show when={current() === p.m}><Icon name="check" size={14} /></Show>
    </button>
  );
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button type="button" class="chip model-chip" classList={{ on: open() }} onClick={() => (setQ(""), setListing(plain() || !current()), setOpen(!open()))} title={current() ? [label(), effort() ? effortLabel(effort()) : "", speed() ? speedLabel(speed()) : "", noTools(current()) ? t("도구 없이 대화만 해요") : ""].filter(Boolean).join(" · ") : t("모델 · 추론 강도")}>
        <span class="model-name">{label()}</span>
        <Show when={current() && noTools(current())}><span class="model-effort">{t("도구 없음")}</span></Show>
        <Show when={current() && effort()}><span class="model-effort">{effortLabel(effort())}</span></Show>
        <Show when={speed()}><Icon name="bolt" size={12} class={`model-speed ${speed()}`} /></Show>
        <Icon name="down" size={12} class="muted" />
      </button>
      <Show when={open()}>
        <div ref={pop} class="pop model-pop" classList={{ up: props.up }} role="dialog" aria-label={[t("모델 · 추론 강도"), props.remote ? props.remote.name : accountName(props.accountId)].filter(Boolean).join(" · ")}>
          <Show when={listing()} fallback={
            <EffortCard value={effort()} levels={levels()} speed={speed()} speeds={speeds()} cost={(s) => speedCost(current(), s)} model={label()} toModels={() => setListing(true)} onChange={(e, s) => props.onChange(props.model, joinMode(e, s))} />
          }>
          <div class="model-list-head">
            <Show when={!plain() && current()} fallback={<span class="model-list-title">{t("모델 선택")}</span>}>
              <button type="button" class="model-list-title" onClick={() => setListing(false)}><Icon name="back" size={13} />{t("모델 선택")}</button>
            </Show>
          </div>
          <Show when={all().length > 12}>
            <div class="model-find">
              <Icon name="search" size={14} />
              <input
                placeholder={t("모델 찾기")}
                aria-label={t("모델 찾기")}
                value={q()}
                onInput={(e) => setQ(e.currentTarget.value)}
                onKeyDown={(e) => {
                  const f = found();
                  if (e.key === "Enter" && f?.length) choose(f[0]);
                }}
                ref={(el) => setTimeout(() => el.focus(), 0)}
              />
            </div>
          </Show>
          <div class="pop-scroll">
            <Show when={!loading()} fallback={<div class="pop-empty"><span class="spin sm" />{t("모델 불러오는 중…")}</div>}>
              <Show
                when={found()}
                fallback={
                  <>
                    <Show when={often().length}>
                      <div class="pop-label">{t("자주 씀")}</div>
                      <For each={often()}>{(m) => <Item m={m} />}</For>
                    </Show>
                    <For each={groups()}>
                      {([id, list]) => (
                        <>
                          <Show when={groups().length > 1}><div class="pop-label"><Logo name={maker(list[0])} size={13} />{heading(id, list[0])}</div></Show>
                          <For each={list}>{(m) => <Item m={m} />}</For>
                        </>
                      )}
                    </For>
                    <Show when={older().length}>
                      <button type="button" class="pop-item pop-more" onClick={() => setShowOld(!showOld())} aria-expanded={showOld()}>
                        <span class="pop-item-main">{t("이전 모델 {n}개", { n: older().length })}</span>
                        <Icon name={showOld() ? "down" : "chevron"} size={12} class="muted" />
                      </button>
                      <Show when={showOld()}><For each={older()}>{(m) => <Item m={m} />}</For></Show>
                    </Show>
                    <Show when={!all().length}><div class="pop-empty">{t("모델 없음")}</div></Show>
                  </>
                }
              >
                {(f) => (
                  <Show when={f().length} fallback={<div class="pop-empty">{t("모델 없음")}</div>}>
                    <For each={f()}>{(m) => <Item m={m} />}</For>
                  </Show>
                )}
              </Show>
            </Show>
          </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}

export const PERMISSIONS: { id: Permission; label: string; icon: string }[] = [
  { id: "ask", label: "매번 묻기", icon: "lock" },
  { id: "auto", label: "자동 판단", icon: "bolt" },
  { id: "full", label: "전체 권한", icon: "shield" },
];

export function PermissionPicker(props: { value: Permission; onChange: (p: Permission) => void }) {
  const [open, setOpen] = usePop();
  const cur = () => PERMISSIONS.find((p) => p.id === props.value) ?? PERMISSIONS[1];
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button type="button" class="chip perm-chip" classList={{ [`p-${cur().id}`]: true, on: open(), full: cur().id === "full" }} onClick={() => setOpen(!open())} aria-label={`${t("권한")} ${t(cur().label)}`}>
        <Icon name={cur().icon} size={14} />
        {t(cur().label)}
      </button>
      <Show when={open()}>
        <div class="pop up left perm-pop">
          <For each={PERMISSIONS}>
            {(p) => (
              <button type="button" class={`perm-item p-${p.id}`} classList={{ on: p.id === cur().id }} onClick={() => (props.onChange(p.id), setOpen(false))}>
                <span class="perm-title">
                  <Icon name={p.icon} size={16} />
                  {t(p.label)}
                  <Show when={p.id === cur().id}><Icon name="check" size={14} class="perm-check" /></Show>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function EffortCard(props: { value: string; levels?: string[]; speed: Speed; speeds: string[]; cost: (speed: string) => string; model: string; toModels: () => void; onChange: (effort: string, speed: Speed) => void }) {
  let track!: HTMLDivElement;
  const canPersist = () => !!props.levels?.includes(PERSISTENT);
  const steps = () => EFFORTS.filter((e) => e.id !== PERSISTENT && (!props.levels || props.levels.includes(e.id)));
  const all = () => (canPersist() ? EFFORTS.filter((e) => e.id === PERSISTENT || steps().includes(e)) : steps());
  const [before, setBefore] = createSignal("");
  const endless = () => props.value === PERSISTENT;
  const toggle = () => {
    if (!endless()) setBefore(props.value);
    pick(endless() ? before() || "medium" : PERSISTENT);
  };
  const turn = () => {
    const order = ["", ...props.speeds];
    props.onChange(props.value, order[(order.indexOf(props.speed) + 1) % order.length] as Speed);
  };
  const [held, setHeld] = createSignal<number>();
  const [pressed, setPressed] = createSignal(false);
  const [over, setOver] = createSignal<number>();
  let from = 0;
  let grip = 0;
  const last = () => steps().length - 1;
  const at = () => (endless() ? last() : Math.max(0, steps().findIndex((e) => e.id === props.value)));
  const share = () => held() ?? (last() ? at() / last() : 1);
  const near = () => (held() === undefined ? undefined : steps()[Math.round(held()! * last())]?.id);
  const shown = () => near() ?? all().find((e) => e.id === props.value)?.id ?? all()[0]?.id ?? props.value;
  const place = () => Math.max(0, all().findIndex((e) => e.id === shown()));
  const pick = (id: string | undefined) => id && id !== props.value && props.onChange(id, props.speed);
  const read = (e: PointerEvent) => {
    const r = track.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left - r.height / 2) / (r.width - r.height)));
  };
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !last()) return;
    track.setPointerCapture(e.pointerId);
    from = e.clientX;
    const off = share() - read(e);
    grip = Math.abs(off) * last() < 0.5 ? off : 0;
    setOver(undefined);
    setPressed(true);
  };
  const move = (e: PointerEvent) => {
    if (!pressed()) return void (e.pointerType === "mouse" && setOver(Math.round(read(e) * last())));
    if (held() !== undefined || Math.abs(e.clientX - from) > 3) setHeld(Math.min(1, Math.max(0, read(e) + grip)));
  };
  const up = (e: PointerEvent) => {
    if (!pressed()) return;
    const id = near() ?? steps()[Math.round(read(e) * last())]?.id;
    letGo();
    pick(id);
  };
  const letGo = () => batch(() => (setHeld(undefined), setPressed(false)));
  const key = (e: KeyboardEvent) => {
    if (ignoredKey(e) || !noModifiers(e)) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    const end = all().length - 1;
    const to = e.key === "Home" ? 0 : e.key === "End" ? end : d ? Math.min(end, Math.max(0, place() + d)) : -1;
    if (to < 0) return;
    e.preventDefault();
    pick(all()[to].id);
  };
  return (
    <div class="eff" style={{ "--at": share(), "--heat": all().length > 1 ? place() / (all().length - 1) : 1 }}>
      <div class="eff-names">
        <Show when={props.speeds.length}>
          <button type="button" class="eff-speed" classList={{ on: !!props.speed, ultra: props.speed === "ultrafast" }} aria-pressed={!!props.speed} aria-label={`${t("속도")} · ${speedLabel(props.speed)}`} title={props.speed ? speedLabel(props.speed) : props.cost("fast")} onClick={turn}><Icon name="bolt" size={16} /></button>
        </Show>
        <span class="eff-name">{effortLabel(shown())}</span>
        <button type="button" class="eff-model" onClick={props.toModels}><span>{props.model}</span><Icon name="chevron" size={12} /></button>
      </div>
      <div class="eff-row">
        <div
          ref={track}
          class="eff-track"
          classList={{ held: held() !== undefined, pressed: pressed() }}
          role="slider"
          tabindex="0"
          aria-label={t("추론 강도")}
          aria-valuemin={0}
          aria-valuemax={all().length - 1}
          aria-valuenow={place()}
          aria-valuetext={effortLabel(shown())}
          onPointerDown={down}
          onPointerMove={move}
          onPointerLeave={() => setOver(undefined)}
          onPointerUp={up}
          onPointerCancel={letGo}
          onKeyDown={key}
        >
          <span class="eff-in">
            <span class="eff-fill" />
            <For each={steps()}>{(_, i) => <i classList={{ on: (last() ? i() / last() : 1) <= share(), near: over() === i() }} style={{ "--dot": last() ? i() / last() : 1 }} />}</For>
          </span>
          <span class="eff-knob" />
        </div>
        <Show when={canPersist()}>
          <button type="button" class="eff-max" classList={{ on: endless() }} aria-pressed={endless()} title={t("끝까지 계속")} aria-label={t("끝까지 계속")} onClick={toggle}><Icon name="infinity" size={18} /></button>
        </Show>
      </div>
      <Show when={props.speed}><span class="eff-cost">{props.cost(props.speed)}</span></Show>
    </div>
  );
}
