import { createEffect, createSignal, For, onCleanup, onMount, Show, type Component, type JSX } from "solid-js";
import { Dynamic, Portal } from "solid-js/web";
import {
  Anchor, Archive, Asterisk, BookOpen, Bookmark, Briefcase, Brush, Building2, Calendar, Camera, Car, Cloud, Code, Coffee, Crown,
  Database, Droplet, Dumbbell, Feather, File, Flag, Flame, Folder, Gamepad2, Gem, Ghost, Gift, Globe, Headphones, Heart, House, Inbox,
  Key, Laptop, Layers, LayoutGrid, Leaf, Lightbulb, Lock, Mail, Map, MessageCircle, Monitor, Moon, Mountain, Music, Orbit, Package,
  Palette, PawPrint, Pizza, Plane, Puzzle, Rocket, Shapes, Snowflake, Sparkles, SquareCheck, SquareTerminal, Star, Sun, Target, Minus, Plus, ChevronLeft, ChevronRight, RotateCcw,
  ThumbsUp, TrainFront, TreePine, Trophy, Umbrella, Users, Utensils, Wrench, Zap,
} from "lucide-solid";
import { decisionsIn, inOrder, moveMac, setState, spacesOf, state } from "../state/store";
import { switchSpace } from "../state/workspace";
import type { Look } from "../state/look";
import { linkTone, linkWord, mirror } from "../state/mirror";
import { setView, toast } from "../state/ui";
import { askRemoveDevice, hostConnectItem } from "./macActions";
import { ignoredKey, noModifiers, shortcutHint, type ShortcutId } from "../lib/shortcuts";
import { hostState, thisComputer } from "./ComputerPicker";
import { projectHue } from "./ProjectBadge";
import { ctxFor, openMenuAt, type MenuEntry, type MenuItem } from "./taskMenu";
import { Icon } from "./Icon";
import { t } from "../i18n";
import { EmojiPicker } from "./EmojiPicker";

const MAC_ICONS: Record<string, Component<{ size?: number; "stroke-width"?: number; class?: string }>> = {
  monitor: Monitor, laptop: Laptop, house: House, building: Building2, briefcase: Briefcase, folder: Folder, inbox: Inbox, archive: Archive,
  star: Star, heart: Heart, bookmark: Bookmark, flag: Flag, zap: Zap, flame: Flame, sparkles: Sparkles, asterisk: Asterisk,
  lightbulb: Lightbulb, shapes: Shapes, grid: LayoutGrid, layers: Layers, database: Database, package: Package, puzzle: Puzzle, target: Target,
  calendar: Calendar, mail: Mail, check: SquareCheck, file: File, book: BookOpen, chat: MessageCircle, users: Users, terminal: SquareTerminal,
  code: Code, wrench: Wrench, brush: Brush, palette: Palette, camera: Camera, music: Music, headphones: Headphones, gamepad: Gamepad2,
  rocket: Rocket, plane: Plane, train: TrainFront, car: Car, anchor: Anchor, globe: Globe, map: Map, orbit: Orbit,
  sun: Sun, moon: Moon, cloud: Cloud, snowflake: Snowflake, droplet: Droplet, umbrella: Umbrella, mountain: Mountain, tree: TreePine,
  leaf: Leaf, paw: PawPrint, feather: Feather, coffee: Coffee, pizza: Pizza, utensils: Utensils, dumbbell: Dumbbell, trophy: Trophy,
  crown: Crown, gem: Gem, ghost: Ghost, gift: Gift, key: Key, lock: Lock, thumbs: ThumbsUp,
};
const HUES: { h: number; c: number }[] = [
  { h: 250, c: 0.14 }, { h: 275, c: 0.14 }, { h: 300, c: 0.14 }, { h: 330, c: 0.14 }, { h: 5, c: 0.15 }, { h: 30, c: 0.15 }, { h: 55, c: 0.14 },
  { h: 85, c: 0.13 }, { h: 125, c: 0.13 }, { h: 155, c: 0.13 }, { h: 185, c: 0.11 }, { h: 215, c: 0.12 }, { h: 260, c: 0.03 }, { h: 0, c: 0 },
];
const LOCAL = "local";

export interface Mac { id: string; name: string; icon?: string; emoji?: string; hue?: number; colors?: { h: number; c: number }[]; grain?: number; theme?: number; local: boolean }

export function macs(): Mac[] {
  const me = state.settings.thisMac;
  return inOrder([
    { id: LOCAL, name: me?.name || thisComputer(), icon: me?.icon, emoji: me?.emoji, hue: me?.hue, colors: me?.colors, grain: me?.grain, theme: me?.theme, local: true },
    ...(state.settings.hosts ?? []).map((h) => ({ id: h.id, name: h.name, icon: h.icon, emoji: h.emoji, hue: h.hue, colors: h.colors, grain: h.grain, theme: h.theme, local: false })),
  ], state.settings.macOrder);
}
export const otherMacs = () => (state.settings.hosts ?? []).length > 0;

const toneOf = (m: Mac) => (m.local ? "ok" : linkTone(mirror.hosts[m.id]));
const current = () => state.spaces.find((s) => s.id === state.space)?.host ?? LOCAL;
const tabsOf = (m: Mac) => spacesOf(m.local ? undefined : m.id);
const lastOn: Record<string, string> = {};
export function pickMac(id: string) {
  const m = macs().find((x) => x.id === id);
  if (!m || m.id === current()) return;
  const tabs = tabsOf(m);
  if (!tabs.length) return void toast(t("{mac}에 연결되면 워크스페이스가 보여요", { mac: m.name }));
  lastOn[current()] = state.space;
  switchSpace((tabs.find((s) => s.id === lastOn[m.id]) ?? tabs[0]).id);
}

function setLook(id: string, patch: Look) {
  const o = open();
  if (o?.there && o.id === id) return o.there.set(patch);
  if (id === LOCAL) setState("settings", "thisMac", (x) => ({ ...(x ?? {}), ...patch }));
  else setState("settings", "hosts", (l) => (l ?? []).map((h) => (h.id === id ? { ...h, ...patch } : h)));
}

const hueIndex = (m: Mac) => m.hue ?? projectHue(m.name) % 12;
const colorsOf = (m: Mac) => (m.colors?.length ? m.colors : [HUES[hueIndex(m)] ?? HUES[0]]);
const hueOf = (m: Mac) => colorsOf(m)[0];
const MAX_C = 0.2;

const grainUrl = (opacity: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='180' height='180'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='3' stitchTiles='stitch'/><feColorMatrix type='saturate' values='0'/><feComponentTransfer><feFuncR type='linear' slope='2.2' intercept='-.6'/><feFuncG type='linear' slope='2.2' intercept='-.6'/><feFuncB type='linear' slope='2.2' intercept='-.6'/><feFuncA type='linear' slope='0' intercept='1'/></feComponentTransfer></filter><rect width='100%' height='100%' filter='url(#n)' opacity='${opacity.toFixed(3)}'/></svg>`)}")`;

function washOf(m: Mac): string {
  const a = (m.theme ?? 0) / 100;
  const cs = colorsOf(m);
  const stops = cs.length === 1
    ? [`oklch(0.62 ${cs[0].c} ${cs[0].h} / ${(a * 0.5).toFixed(3)})`, `oklch(0.62 ${cs[0].c} ${cs[0].h} / ${(a * 0.3).toFixed(3)})`]
    : cs.map((c) => `oklch(0.62 ${c.c} ${c.h} / ${(a * 0.45).toFixed(3)})`);
  const layers = [`linear-gradient(160deg, ${stops.join(", ")})`];
  if (m.grain) layers.unshift(grainUrl((m.grain / 100) * 0.12));
  return layers.join(", ");
}
function workOf(m: Mac): string {
  const a = (m.theme ?? 0) / 100;
  const cs = colorsOf(m);
  const stops = (cs.length === 1 ? [cs[0], cs[0]] : cs).map((c, i) => `oklch(0.62 ${c.c} ${c.h} / ${(a * (cs.length === 1 && i ? 0.18 : 0.3)).toFixed(3)})`);
  const wash = `linear-gradient(160deg, ${stops.join(", ")})`;
  return m.grain ? `${grainUrl((m.grain / 100) * 0.05)}, ${wash}` : wash;
}
const tintVars = (m: Mac): JSX.CSSProperties => ({ "--mh": String(hueOf(m).h), "--mc": String(hueOf(m).c) });

function MacMark(props: { mac: Mac; size?: number }) {
  const ic = () => (props.mac.icon ? MAC_ICONS[props.mac.icon] : undefined);
  return (
    <Show
      when={props.mac.emoji}
      fallback={
        <Show when={ic()} fallback={<i class="mbar-dot" aria-hidden="true" />}>
          <Dynamic component={ic()} size={props.size ?? 15} stroke-width={1.75} class="mbar-ic" />
        </Show>
      }
    >
      <span class="mbar-emoji" aria-hidden="true">{props.mac.emoji}</span>
    </Show>
  );
}

type Choice = "name" | "icon" | "color";
interface There { mac: () => Mac | undefined; set: (patch: Look) => void }
const [open, setOpen] = createSignal<{ id: string; at: DOMRect; pick: Choice; there?: There }>();
export const lookItems = (id: string, at: () => DOMRect, there: There): MenuItem[] =>
  ([["icon", t("아이콘 바꾸기"), "smilePlus"], ["color", t("색 바꾸기"), "palette"]] as const).map(([pick, label, icon]) => ({
    id: pick, label, icon, run: () => requestAnimationFrame(() => setOpen({ id, at: at(), pick, there })),
  }));

export function LookPop(props: { there?: boolean }) {
  return (
    <Portal>
      <Show when={!!open()?.there === !!props.there && open()} keyed>
        {(o) => (
          <Show when={o.there ? o.there.mac() : macs().find((m) => m.id === o.id)}>
            {(m) => (o.pick === "name" ? <NamePop mac={m()} at={o.at} /> : o.pick === "icon" ? <IconPop mac={m()} at={o.at} /> : <ColorPop mac={m()} at={o.at} />)}
          </Show>
        )}
      </Show>
    </Portal>
  );
}

function Pop(props: { at: DOMRect; class: string; label: string; style?: JSX.CSSProperties; onClose?: () => void; children: JSX.Element }) {
  let el!: HTMLDivElement;
  const close = () => (props.onClose?.(), setOpen(undefined));
  onMount(() => {
    const r = el.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(props.at.left - 6, innerWidth - r.width - 8))}px`;
    el.style.top = `${Math.max(8, props.at.top - r.height - 8)}px`;
    const away = (e: Event) => !el.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => {
      if (ignoredKey(e)) return;
      if (e.key === "Escape" && noModifiers(e)) (e.preventDefault(), e.stopPropagation(), close());
    };
    setTimeout(() => document.addEventListener("pointerdown", away, true));
    document.addEventListener("keydown", esc, true);
    onCleanup(() => (document.removeEventListener("pointerdown", away, true), document.removeEventListener("keydown", esc, true)));
  });
  return (
    <div class={`ml-pop pop ${props.class}`} ref={el} role="dialog" aria-label={props.label} style={props.style}>
      {props.children}
    </div>
  );
}

function NamePop(props: { mac: Mac; at: DOMRect }) {
  let input!: HTMLInputElement;
  const commit = () => {
    const v = input.value.trim();
    if (v && v !== props.mac.name) setLook(props.mac.id, { name: v });
  };
  onMount(() => requestAnimationFrame(() => (input.focus(), input.select())));
  return (
    <Pop at={props.at} class="ml-name-pop" label={t("이름 바꾸기")} style={tintVars(props.mac)} onClose={commit}>
      <span class="ml-preview"><MacMark mac={props.mac} size={16} /></span>
      <input ref={input} class="ml-name" value={props.mac.name} aria-label={t("이름")} onKeyDown={(e) => e.key === "Enter" && !e.isComposing && (e.preventDefault(), commit(), setOpen(undefined))} />
    </Pop>
  );
}

function IconPop(props: { mac: Mac; at: DOMRect }) {
  const [tab, setTab] = createSignal<"emoji" | "icon">(props.mac.emoji ? "emoji" : "icon");
  return (
    <Pop at={props.at} class="ml-icon-pop" label={t("아이콘 바꾸기")} style={tintVars(props.mac)}>
      <div class="ml-top">
        <div class="ml-seg" role="tablist">
          <button role="tab" aria-selected={tab() === "emoji"} classList={{ on: tab() === "emoji" }} onClick={() => setTab("emoji")}>{t("이모지")}</button>
          <button role="tab" aria-selected={tab() === "icon"} classList={{ on: tab() === "icon" }} onClick={() => setTab("icon")}>{t("아이콘")}</button>
        </div>
        <button class="icon-btn sm ml-clear" title={t("점으로 되돌리기")} aria-label={t("점으로 되돌리기")} disabled={!props.mac.icon && !props.mac.emoji} onClick={() => setLook(props.mac.id, { icon: undefined, emoji: undefined })}>
          <Icon name="trash" size={15} />
        </button>
      </div>
      <Show
        when={tab() === "icon"}
        fallback={<EmojiPicker value={props.mac.emoji} onPick={(e) => setLook(props.mac.id, { emoji: e, icon: undefined })} />}
      >
        <div class="ml-grid">
          <For each={Object.entries(MAC_ICONS)}>
            {([name, ic]) => (
              <button class="ml-cell" classList={{ on: !props.mac.emoji && props.mac.icon === name }} aria-label={name} onClick={() => setLook(props.mac.id, { icon: name, emoji: undefined })}>
                <Dynamic component={ic} size={17} stroke-width={1.75} />
              </button>
            )}
          </For>
        </div>
      </Show>
    </Pop>
  );
}

function Wave(props: { value: number; label: string; onChange: (v: number) => void }) {
  let el!: HTMLDivElement;
  const at = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    props.onChange(Math.round(Math.min(1, Math.max(0, (e.clientX - r.left - 10) / (r.width - 20))) * 20) * 5);
  };
  const keys = (e: KeyboardEvent) => {
    const d = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
    if (d === undefined) return;
    e.preventDefault();
    props.onChange(Math.min(100, Math.max(0, props.value + d)));
  };
  const path = () => {
    let d = "M 0 20";
    const a = (1 + (props.value / 100) * 11).toFixed(1);
    for (let x = 0; x < 600; x += 24) d += ` q 6 -${a} 12 0 t 12 0`;
    return d;
  };
  return (
    <div
      ref={el}
      class="ml-wave"
      role="slider"
      tabindex="0"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.value}
      title={props.label}
      style={{ "--v": String(props.value / 100) }}
      onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), at(e))}
      onPointerMove={(e) => e.buttons && at(e)}
      onKeyDown={keys}
    >
      <span class="ml-wave-track" />
      <svg class="ml-wave-line" viewBox="0 0 600 40" preserveAspectRatio="xMinYMid slice" aria-hidden="true">
        <path d={path()} />
      </svg>
      <span class="ml-wave-knob" />
    </div>
  );
}

function Dial(props: { value: number; label: string; onChange: (v: number) => void }) {
  let el!: HTMLDivElement;
  const at = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const turn = Math.atan2(e.clientX - (r.left + r.width / 2), -(e.clientY - (r.top + r.height / 2))) / (2 * Math.PI);
    props.onChange(Math.round(((turn + 1) % 1) * 20) * 5);
  };
  const keys = (e: KeyboardEvent) => {
    const d = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
    if (d === undefined) return;
    e.preventDefault();
    props.onChange(Math.min(100, Math.max(0, props.value + d)));
  };
  return (
    <div
      ref={el}
      class="ml-dial"
      role="slider"
      tabindex="0"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={props.value}
      title={props.label}
      onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), at(e))}
      onPointerMove={(e) => e.buttons && at(e)}
      onKeyDown={keys}
    >
      <For each={Array.from({ length: 24 })}>{(_, i) => <i style={{ transform: `rotate(${i() * 15}deg) translateY(-25px)` }} classList={{ lit: i() * 15 < props.value * 3.6 }} />}</For>
      <span class="ml-dial-face" style={{ "background-image": props.value ? grainUrl(0.15 + (props.value / 100) * 0.85) : "none" }} />
      <span class="ml-dial-notch" style={{ transform: `rotate(${props.value * 3.6}deg) translateY(-25px)` }} />
    </div>
  );
}

function ColorPop(props: { mac: Mac; at: DOMRect }) {
  const theme = () => props.mac.theme ?? 0;
  const cs = () => colorsOf(props.mac);
  const [active, setActive] = createSignal(0);
  const sel = () => Math.min(active(), cs().length - 1);
  let field!: HTMLDivElement;
  let presets!: HTMLDivElement;
  const look = () => JSON.stringify({ hue: props.mac.hue, colors: props.mac.colors, theme: props.mac.theme, grain: props.mac.grain });
  const back: string[] = [];
  const fwd: string[] = [];
  let prev = look();
  let last = 0;
  createEffect(() => {
    const now = look();
    if (now === prev) return;
    if (Date.now() - last > 400) (back.push(prev), (fwd.length = 0));
    last = Date.now();
    prev = now;
  });
  const go = (from: string[], to: string[]) => {
    const s = from.pop();
    if (s === undefined) return;
    to.push(look());
    const v = JSON.parse(s) as Look;
    prev = s;
    last = 0;
    setLook(props.mac.id, { hue: v.hue, colors: v.colors, theme: v.theme, grain: v.grain });
  };
  const undoKeys = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) go(fwd, back);
    else go(back, fwd);
  };
  const newStep = () => void (last = 0);
  onMount(() => (window.addEventListener("keydown", undoKeys, true), window.addEventListener("pointerdown", newStep, true)));
  onCleanup(() => (window.removeEventListener("keydown", undoKeys, true), window.removeEventListener("pointerdown", newStep, true)));
  const put = (list: { h: number; c: number }[]) => {
    setLook(props.mac.id, { colors: list.map((x) => ({ h: Math.round(x.h + 360) % 360, c: Math.round(Math.min(MAX_C, Math.max(0, x.c)) * 1000) / 1000 })) });
    if (!theme()) setLook(props.mac.id, { theme: 40 });
  };
  const setOne = (i: number, x: { h: number; c: number }) => put(cs().map((y, j) => (j === i ? x : y)));
  let area!: HTMLDivElement;
  const at = (e: PointerEvent) => {
    const r = area.getBoundingClientRect();
    let dx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2);
    let dy = (e.clientY - (r.top + r.height / 2)) / (r.height / 2);
    const cx = Math.max(-1, Math.min(1, dx)), cy = Math.max(-1, Math.min(1, dy));
    const d = Math.max(Math.abs(cx), Math.abs(cy));
    dy = cy;
    dx = cx;
    setOne(sel(), { h: d < 0.04 ? cs()[sel()].h : (Math.atan2(dy, dx) * 180) / Math.PI, c: d * MAX_C });
  };
  const spot = (x: { h: number; c: number }) => {
    const d = x.c / MAX_C, rad = (x.h * Math.PI) / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    const k = d / Math.max(Math.abs(cos), Math.abs(sin), 1e-6);
    return { left: `${50 + cos * k * 50}%`, top: `${50 + sin * k * 50}%` };
  };
  const keys = (i: number) => (e: KeyboardEvent) => {
    const step = e.shiftKey ? 30 : 6;
    const x = cs()[i];
    const v = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, 0.01], ArrowDown: [0, -0.01] } as Record<string, number[]>)[e.key];
    if (!v) return;
    e.preventDefault();
    setOne(i, { h: x.h + v[0], c: x.c + v[1] });
  };
  const add = () => {
    const last = cs()[cs().length - 1];
    put([...cs(), { h: last.h + 120, c: Math.max(0.1, last.c) }]);
    setActive(cs().length - 1);
  };
  const drop = () => {
    put(cs().filter((_, j) => j !== sel()));
    setActive(0);
  };
  const modes = [
    { id: "system" as const, icon: Sparkles, label: "시스템" },
    { id: "light" as const, icon: Sun, label: "밝게" },
    { id: "dark" as const, icon: Moon, label: "어둡게" },
  ];
  return (
    <Pop at={props.at} class="ml-color-pop" label={t("색 바꾸기")} style={tintVars(props.mac)}>
      <div class="ml-bar">
        <Show when={!open()?.there} fallback={<span />}>
          <div class="ml-modes" role="radiogroup" aria-label={t("화면 모드")}>
            <For each={modes}>
              {(m) => (
                <button role="radio" aria-checked={state.settings.theme === m.id} classList={{ on: state.settings.theme === m.id }} title={t(m.label)} aria-label={t(m.label)} onClick={() => setState("settings", "theme", m.id)}>
                  <Dynamic component={m.icon} size={18} stroke-width={1.75} />
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="ml-count">
          <button aria-label={t("색 빼기")} title={t("색 빼기")} disabled={cs().length < 2} onClick={drop}>
            <Minus size={18} stroke-width={1.75} />
          </button>
          <button aria-label={t("색 더하기")} title={t("색 더하기")} disabled={cs().length > 2} onClick={add}>
            <Plus size={18} stroke-width={1.75} />
          </button>
        </div>
      </div>
      <div
        ref={field}
        class="ml-field"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          at(e);
        }}
        onPointerMove={(e) => e.buttons && field.hasPointerCapture(e.pointerId) && at(e)}
      >
        <div class="ml-area" ref={area}>
          <For each={cs()}>
            {(x, i) => (
              <button
                class="ml-knob"
                classList={{ on: i() === sel() && cs().length > 1 }}
                role="slider"
                aria-label={t("색 {n}", { n: i() + 1 })}
                aria-valuemin={0}
                aria-valuemax={360}
                aria-valuenow={x.h}
                style={{ ...spot(x), "--kh": String(x.h), "--kc": String(x.c) }}
                onPointerDown={() => setActive(i())}
                onFocus={() => setActive(i())}
                onKeyDown={keys(i())}
              />
            )}
          </For>
        </div>
      </div>
      <div class="ml-presets">
        <button class="ml-page" aria-label={t("이전")} onClick={() => presets.scrollBy({ left: -presets.clientWidth, behavior: "smooth" })}>
          <ChevronLeft size={18} stroke-width={1.75} />
        </button>
        <div class="ml-swatches" ref={presets} role="radiogroup" aria-label={t("색")}>
          <For each={HUES}>
            {(h, i) => (
              <button
                role="radio"
                aria-checked={!props.mac.colors?.length && hueIndex(props.mac) === i()}
                aria-label={t("색 {n}", { n: i() + 1 })}
                classList={{ on: !props.mac.colors?.length && hueIndex(props.mac) === i() }}
                style={{ "--mh": String(h.h), "--mc": String(h.c) }}
                onClick={() => (setLook(props.mac.id, { hue: i(), colors: undefined }), !theme() && setLook(props.mac.id, { theme: 40 }))}
              />
            )}
          </For>
        </div>
        <button class="ml-page" aria-label={t("다음")} onClick={() => presets.scrollBy({ left: presets.clientWidth, behavior: "smooth" })}>
          <ChevronRight size={18} stroke-width={1.75} />
        </button>
      </div>
      <div class="ml-row">
        <button class="ml-reset" title={t("기본으로 초기화")} aria-label={t("기본으로 초기화")} disabled={!props.mac.colors?.length && props.mac.hue === undefined && !theme() && !props.mac.grain} onClick={() => (setLook(props.mac.id, { colors: undefined, hue: undefined, theme: undefined, grain: undefined }), setActive(0))}>
          <RotateCcw size={16} stroke-width={1.75} />
        </button>
        <Wave value={theme()} label={t("색 진하기")} onChange={(v) => setLook(props.mac.id, { theme: v })} />
        <Dial value={props.mac.grain ?? 0} label={t("질감")} onChange={(v) => setLook(props.mac.id, { grain: v })} />
      </div>
    </Pop>
  );
}

const [dragMac, setDragMac] = createSignal<{ id: string; to: number } | null>(null);
let dragFrom: { id: string; x: number; pointer: number; cancelled?: boolean } | undefined;
let justDragged = false;
const barIds = () => macs().map((m) => m.id);
function macDown(e: PointerEvent, id: string) {
  if (e.button !== 0) return;
  dragFrom = { id, x: e.clientX, pointer: e.pointerId };
}
function macMove(e: PointerEvent & { currentTarget: HTMLElement }) {
  if (!dragFrom || dragFrom.cancelled || e.pointerId !== dragFrom.pointer) return;
  if (!dragMac()) {
    if (!(e.buttons & 1)) return void (dragFrom = undefined);
    if (Math.abs(e.clientX - dragFrom.x) < 5) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.documentElement.classList.add("mbar-dragging");
    document.addEventListener("keydown", escDrag, true);
  }
  const id = dragFrom.id;
  const others = [...document.querySelectorAll<HTMLElement>(".mbar [data-mac]")].filter((b) => b.dataset.mac !== id);
  const to = others.filter((b) => {
    const r = b.getBoundingClientRect();
    return r.left + r.width / 2 < e.clientX;
  }).length;
  setDragMac({ id, to });
}
function stopDrag() {
  setDragMac(null);
  document.documentElement.classList.remove("mbar-dragging");
  document.removeEventListener("keydown", escDrag, true);
}
function macDragEnd(drop: boolean) {
  const d = dragMac();
  const cancelled = dragFrom?.cancelled;
  dragFrom = undefined;
  stopDrag();
  if (!d && !cancelled) return;
  justDragged = true;
  setTimeout(() => (justDragged = false), 0);
  if (drop && d && barIds().indexOf(d.id) !== d.to) moveMac(barIds(), d.id, d.to);
}
const escDrag = (e: KeyboardEvent) => {
  if (e.key !== "Escape" || !dragFrom) return;
  e.preventDefault();
  e.stopPropagation();
  dragFrom.cancelled = true;
  stopDrag();
};
function dropAt(id: string): "before" | "after" | undefined {
  const d = dragMac();
  if (!d || d.id === id) return undefined;
  const ids = barIds();
  if (ids.indexOf(d.id) === d.to) return undefined;
  const others = ids.filter((x) => x !== d.id);
  if (others[d.to] === id) return "before";
  if (d.to >= others.length && others[others.length - 1] === id) return "after";
  return undefined;
}

function macMenu(m: Mac, at: DOMRect): MenuEntry[] {
  const pick = (p: Choice) => () => requestAnimationFrame(() => setOpen({ id: m.id, at, pick: p }));
  const ids = barIds();
  const i = ids.indexOf(m.id);
  return [
    { id: "rename", label: t("이름 바꾸기"), icon: "pencil", run: pick("name") },
    ...(i > 0 ? [{ id: "left", label: t("왼쪽으로 옮기기"), icon: "back", run: () => moveMac(ids, m.id, i - 1) }] : []),
    ...(i < ids.length - 1 ? [{ id: "right", label: t("오른쪽으로 옮기기"), icon: "arrow", run: () => moveMac(ids, m.id, i + 1) }] : []),
    "sep",
    { id: "icon", label: t("아이콘 바꾸기"), icon: "smilePlus", run: pick("icon") },
    { id: "color", label: t("색 바꾸기"), icon: "palette", run: pick("color") },
    { id: "settings", label: t("연결 설정"), icon: "gear", run: () => setView({ name: "settings", tab: "remote" }) },
    ...(m.local ? [] : (["sep", hostConnectItem(m.id), "sep", { id: "remove", label: t("제거"), icon: "trash", danger: true, run: () => askRemoveDevice(m.id) }] as MenuEntry[])),
  ];
}

export function MacBar() {
  createEffect(() => {
    const root = document.documentElement.style;
    const m = macs().find((x) => x.id === current());
    if (!m?.theme && !m?.grain) return void (root.removeProperty("--mac-wash"), root.removeProperty("--mac-work"));
    root.setProperty("--mac-wash", washOf(m));
    if (m.theme || m.grain) root.setProperty("--mac-work", workOf(m));
    else root.removeProperty("--mac-work");
  });
  return (
    <>
      <div class="mbar" role="toolbar" aria-label={t("기기")}>
        <For each={macs().map((x) => x.id)}>
          {(id, i) => (
            <Show when={macs().find((x) => x.id === id)}>
              {(m) => (
                <button
                  class="mbar-mac"
                  style={tintVars(m())}
                  data-mac={id}
                  data-link={m().local ? undefined : toneOf(m())}
                  classList={{
                    on: current() === id,
                    ctx: ctxFor() === `mac:${id}` || open()?.id === id,
                    off: !tabsOf(m()).length,
                    away: toneOf(m()) !== "ok",
                    dragging: dragMac()?.id === id,
                    "drop-before": dropAt(id) === "before",
                    "drop-after": dropAt(id) === "after",
                  }}
                  aria-pressed={current() === id}
                  aria-label={m().local ? m().name : `${m().name}, ${t(linkWord(mirror.hosts[id]))}`}
                  title={[m().name, m().local ? "" : hostState(id), i() < 9 ? shortcutHint(`mac${i() + 1}` as ShortcutId) : ""].filter(Boolean).join(" · ")}
                  onClick={() => !justDragged && pickMac(id)}
                  onPointerDown={(e) => macDown(e, id)}
                  onPointerMove={macMove}
                  onPointerUp={() => macDragEnd(true)}
                  onPointerCancel={() => macDragEnd(false)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    const at = e.currentTarget.getBoundingClientRect();
                    openMenuAt(`mac:${id}`, () => macMenu(m(), at), e);
                  }}
                >
                  <span class="mbar-mark">
                    <MacMark mac={m()} />
                    <Show when={!m().local && (m().emoji || (m().icon && MAC_ICONS[m().icon!]))}><i class="mbar-link" aria-hidden="true" /></Show>
                  </span>
                  <Show when={current() !== id && tabsOf(m()).some((s) => decisionsIn(s.id).length)}><i class="space-alert" /></Show>
                  <span class="mbar-name">{m().name}</span>
                </button>
              )}
            </Show>
          )}
        </For>
      </div>
      <LookPop />
    </>
  );
}
