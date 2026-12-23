import { createEffect, createResource, createSignal, For, onCleanup, Show } from "solid-js";
import { accountById } from "../state/store";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import type { Permission } from "../state/types";
import { ensureModel, modelsNow, offers, rankModels, refreshModels } from "../engine/modelList";
import { Icon } from "./Icon";
import { accountName } from "./AccountPicker";
import { canUseTools, connectionOf, connModelLabel, effortLevels, effortShown } from "../engine/connections";
import { t } from "../i18n";

export const EFFORTS: { id: string; label: string; name: string }[] = [
  { id: "low", label: "low", name: "낮음" },
  { id: "medium", label: "medium", name: "보통" },
  { id: "high", label: "high", name: "높음" },
  { id: "xhigh", label: "xhigh", name: "매우 높음" },
  { id: "max", label: "max", name: "최대" },
];
const effortLabel = (id: string) => t(EFFORTS.find((e) => e.id === id)?.name ?? id);
export const effortOf = (t: string | undefined) => (EFFORTS.some((e) => e.id === t) ? t! : "high");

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


const [openPop, setOpenPop] = createSignal<symbol | null>(null);
if (typeof window !== "undefined") {
  window.addEventListener("click", () => setOpenPop(null));
  window.addEventListener("keydown", (e) => e.key === "Escape" && !ignoredKey(e) && noModifiers(e) && openPop() && (e.preventDefault(), e.stopPropagation(), setOpenPop(null)), true);
}
export const anyPop = () => openPop() !== null;
export const closePops = () => setOpenPop(null);
export function usePop(): [() => boolean, (v: boolean) => void] {
  const me = Symbol();
  onCleanup(() => openPop() === me && setOpenPop(null));
  return [() => openPop() === me, (v) => setOpenPop(v ? me : null)];
}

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
  const up = wasUp ? h <= above || above >= below : !(h <= below || below >= above);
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
  const levels = () => (props.remote ? props.remote.levels?.[current()] : effortLevels(owner(current()), current()));
  const effort = () => {
    if (!props.remote) return effortShown(owner(current()), current(), effortOf(props.thinking));
    const l = levels();
    const e = effortOf(props.thinking);
    return !l ? e : !l.length ? "" : l.includes(e) ? e : l[l.length - 1];
  };
  const all = () => models() ?? [];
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
  const PROVIDER: Record<string, string> = { "openai-codex": "OpenAI · ChatGPT 계정", openai: "OpenAI", anthropic: "Anthropic · Claude 계정", google: "Google" };
  const provider = (id: string) => (PROVIDER[id] ? t(PROVIDER[id]) : id);
  const heading = (id: string, m: string) => (((groups().length <= 1 && ids().length <= 1) || (!props.remote && direct(m))) && (props.remote ? props.remote.name : accountName(owner(m)))) || provider(id);
  const Item = (p: { m: string }) => (
    <button type="button" class="pop-item" classList={{ on: current() === p.m }} onClick={() => (props.onChange(p.m, props.effortOf ? props.effortOf(p.m) : effort()), setOpen(false))}>
      <span class="pop-item-main">{nameOf(p.m)}</span>
      <Show when={noTools(p.m)}><span class="model-tag" title={t("도구 없이 대화만 해요")}>{t("도구 없음")}</span></Show>
      <Show when={current() === p.m}><Icon name="check" size={14} /></Show>
    </button>
  );
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button type="button" class="chip model-chip" classList={{ on: open() }} onClick={() => (setQ(""), setOpen(!open()))} title={current() ? [label(), effort() ? effortLabel(effort()) : "", noTools(current()) ? t("도구 없이 대화만 해요") : ""].filter(Boolean).join(" · ") : t("모델 · 추론 강도")}>
        <span class="model-name">{label()}</span>
        <Show when={current() && noTools(current())}><span class="model-effort">{t("도구 없음")}</span></Show>
        <Show when={current() && effort()}><span class="model-effort">{effortLabel(effort())}</span></Show>
        <Icon name="down" size={12} class="muted" />
      </button>
      <Show when={open()}>
        <div class="pop model-pop" classList={{ up: props.up }} role="dialog" aria-label={[t("모델 · 추론 강도"), props.remote ? props.remote.name : accountName(props.accountId)].filter(Boolean).join(" · ")}>
          <Show when={levels()?.length !== 0}>
            <EffortSlider value={effort()} levels={levels()} onChange={(id) => props.onChange(props.model, id)} />
            <div class="pop-sep" />
          </Show>
          <Show when={all().length > 8}>
            <div class="model-find">
              <Icon name="search" size={14} />
              <input
                placeholder={t("모델 찾기")}
                aria-label={t("모델 찾기")}
                value={q()}
                onInput={(e) => setQ(e.currentTarget.value)}
                onKeyDown={(e) => {
                  const f = found();
                  if (e.key === "Enter" && f?.length) (props.onChange(f[0], props.effortOf ? props.effortOf(f[0]) : effort()), setOpen(false));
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
                          <div class="pop-label">{heading(id, list[0])}</div>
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
        </div>
      </Show>
    </div>
  );
}

export const PERMISSIONS: { id: Permission; label: string; icon: string; desc: string }[] = [
  { id: "ask", label: "매번 묻기", icon: "lock", desc: "수정 전에 확인" },
  { id: "auto", label: "자동 판단", icon: "bolt", desc: "AI가 판단해서 위험한 것만 물어봐요" },
  { id: "full", label: "전체 권한", icon: "shield", desc: "확인 없이 모두 실행" },
];

export function PermissionPicker(props: { value: Permission; onChange: (p: Permission) => void }) {
  const [open, setOpen] = usePop();
  const cur = () => PERMISSIONS.find((p) => p.id === props.value) ?? PERMISSIONS[1];
  return (
    <div class="picker" onClick={(e) => e.stopPropagation()}>
      <button type="button" class="chip perm-chip" classList={{ [`p-${cur().id}`]: true, on: open(), full: cur().id === "full" }} onClick={() => setOpen(!open())} title={t("권한")}>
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
                <span class="perm-desc">{t(p.desc)}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function EffortSlider(props: { value: string; levels?: string[]; onChange: (id: string) => void }) {
  const list = () => (props.levels ? EFFORTS.filter((e) => props.levels!.includes(e.id)) : EFFORTS);
  const n = () => list().length;
  const at = () => Math.max(0, list().findIndex((e) => e.id === props.value));
  const set = (i: number) => {
    const id = list()[Math.min(n() - 1, Math.max(0, i))].id;
    if (id !== props.value) props.onChange(id);
  };
  const key = (e: KeyboardEvent) => {
    if (ignoredKey(e) || !noModifiers(e)) return;
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (e.key === "Home") return e.preventDefault(), set(0);
    if (e.key === "End") return e.preventDefault(), set(n() - 1);
    if (d) e.preventDefault(), set(at() + d);
  };
  return (
    <div class="eff">
      <div class="eff-head">
        <span>{t("추론 강도")}</span>
      </div>
      <div class="eff-seg" role="radiogroup" tabindex="0" aria-label={t("추론 강도")} onKeyDown={key}>
        <For each={list()}>
          {(x, i) => (
            <button type="button" role="radio" tabindex="-1" aria-checked={i() === at()} classList={{ on: i() === at() }} onClick={() => set(i())}>
              {t(x.name)}
            </button>
          )}
        </For>
      </div>
    </div>
  );
}
