import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import { availableMonitors } from "@tauri-apps/api/window";
import { emit } from "@tauri-apps/api/event";
import { fileSrc, inTauri, onEvent, petCall, petClicked, petFrame, petGet, petList, petTell, petWindows, type PetCallEvent, type PetConfig, type PetHand, type PetWord } from "../lib/native";
import { actFor, type Body, type Box, carried, carry, type Carry, hear, letGo, meet, type Other, pictureFor, release, shown, step, wallMiddle, type Win, type Word, type World, worldOf } from "./brain";
import { BUILTIN, drawnAs, parseSpec, type PictureBody, type PetSpec, pictureBody } from "./spec";
import { talkCard } from "./talk";
import { t } from "../i18n";

const BUBBLE_W = 240;
const ASK_W = 280;
const MENU_W = 168;
const MENU_IDLE_MS = 5_000;
const DOUBLE_MS = 280;

async function loadSpec(id: string, v = 0): Promise<PetSpec> {
  if (!id || id === "default") return BUILTIN;
  const found = (await petList().catch(() => [])).find((p) => p.id === id);
  return (found && parseSpec(found.id, found.json, (f) => `${fileSrc(`${found.dir}/${f}`)}?v=${v}`)) || BUILTIN;
}

async function screens(): Promise<Box[]> {
  const ms = await availableMonitors().catch(() => []);
  const out = ms.map((m) => {
    const s = m.scaleFactor || 1;
    const a = m.workArea ?? { position: m.position, size: m.size };
    return { x: a.position.x / s, y: a.position.y / s, w: a.size.width / s, h: a.size.height / s };
  });
  return out.length ? out : [{ x: 0, y: 25, w: window.screen.availWidth || 1440, h: (window.screen.availHeight || 875) - 25 }];
}

const inBox = (b: Box, x: number, y: number) => x >= b.x && x <= b.x + b.w && y >= b.y - 4 && y <= b.y + b.h + 4;

export function Pet() {
  const index = Number(location.hash.split("/")[1]) || 0;
  const talker = index === 0;
  const [spec, setSpec] = createSignal<PetSpec>(BUILTIN);
  const [config, setConfig] = createSignal<PetConfig>({ on: false, ids: ["default"], size: 88 });
  const [body, setBody] = createSignal<Body>({ x: 400, y: 400, vx: 0, vy: 0, act: "fall", dir: 1, until: 0, stirred: Date.now() });
  const [words, setWords] = createSignal<Word[]>([]);
  const [sizes, setSizes] = createSignal<Record<string, { w: number; h: number }>>({});
  const nat = () => sizes()[pic() ?? ""] ?? sizes()[spec().actions.idle ?? ""] ?? { w: 80, h: 100 };
  const [refH, setRefH] = createSignal(100);
  const [bodies, setBodies] = createSignal<Record<string, PictureBody>>({});
  const [bubbleH, setBubbleH] = createSignal(60);
  const [now, setNow] = createSignal(Date.now());
  let busy = 0;
  let wins: Win[] = [];
  let works: Box[] = [];
  let work: Box = { x: 0, y: 25, w: 1440, h: 850 };
  let world: World = { ledges: [], walls: [] };
  let placed = false;
  const others = new Map<number, Other & { at: number }>();
  const met = new Map<number, number>();
  let told = 0;
  let hand: Carry | undefined;

  const size = () => Math.max(40, Math.min(200, config().sizes?.[config().ids[index] ?? ""] || config().size || 88));
  const pic = () => pictureFor(spec().actions, body().act);
  const pics = () => [...new Set(Object.values(spec().actions).filter((x): x is string => !!x))];
  const scale = () => size() / Math.max(1, refH());
  const petW = () => Math.round(nat().w * scale());
  const petH = () => Math.round(nat().h * scale());
  const wallOf = () => {
    const id = body().wall;
    return id === undefined ? undefined : world.walls.find((w) => w.id === id);
  };
  const word = () => {
    const w = shown(words(), now());
    return w && (w.ask || !hand) && body().wall === undefined ? w : undefined;
  };
  const [call, setCall] = createSignal<Extract<PetCallEvent, { kind: "call" }>>();
  const talk = () => (talker && !hand && body().wall === undefined ? talkCard(call(), hint()) : undefined);
  const name = () => config().names?.[config().ids[index] ?? ""] || spec().name;
  const [hint, setHint] = createSignal("");
  let trouble = 0;
  let failed: string | undefined;
  const hearCall = (ev: PetCallEvent) => {
    if (ev.kind === "confirm") {
      const id = `voice:${ev.id}`;
      setWords((l) => hear(l, ev.closed ? { kind: "clear", taskId: id }
        : { kind: "waiting", taskId: id, title: ev.title ?? "", at: Date.now(), ask: { decisionId: id, question: ev.message ?? "", options: [{ id: "no", label: t("취소") }, { id: "yes", label: t("이번만 허용"), primary: true }] } }));
    }
    if (ev.kind !== "call") return;
    const before = call();
    if (ev.phase === "failed") {
      clearTimeout(trouble);
      if (failed === (ev.error ?? "")) return void setCall(undefined);
      failed = ev.error ?? "";
      trouble = window.setTimeout(() => setCall(undefined), 8_000);
    } else if (failed !== undefined && (ev.phase === "offline" || !ev.ready)) return void setCall(undefined);
    if (ev.ready && !before?.ready) {
      failed = undefined;
      clearTimeout(trouble);
      setHint(name());
      trouble = window.setTimeout(() => setHint(""), 6_000);
    }
    if (ev.phase === "offline" || ev.phase === "failed") setWords((l) => l.filter((w) => !w.taskId.startsWith("voice:")));
    setCall(ev);
    if (ev.awake === false) return;
    setHint("");
    setBody((b) => ({ ...b, stirred: Date.now(), ...(b.act === "sleep" ? { act: "idle" as const, until: 0 } : {}) }));
  };
  const overlap = () => Math.round(petH() * 0.22);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const card = () => (menuOpen() ? "menu" : word() ? "word" : talk() ? "talk" : undefined);
  const bubbleW = () => (menuOpen() ? MENU_W : word()?.ask ? ASK_W : BUBBLE_W);
  const frame = () => {
    const b = body();
    const w = wallOf();
    let pet = { x: b.x - petW() / 2, y: b.y - petH(), w: petW(), h: petH() };
    if (w) {
      const m = wallMiddle(w, b.y, petW());
      const p = bodies()[pic() ?? ""];
      const gap = p ? ((w.side === 1) !== flip() ? p.w - 1 - p.box.r : p.box.l) * (petW() / p.w) : 0;
      pet = { x: m.x - petW() / 2 + w.side * gap, y: m.y - petH() / 2, w: petW(), h: petH() };
    }
    if (!card()) return pet;
    const fw = Math.max(pet.w, bubbleW());
    const up = bubbleH() - overlap();
    return { x: pet.x + pet.w / 2 - fw / 2, y: pet.y - up, w: fw, h: pet.h + up };
  };

  const relook = () => {
    const b = body();
    work = works.find((s) => inBox(s, b.x, b.y)) ?? works[0] ?? work;
    world = worldOf(work, wins.filter((w) => w.x < work.x + work.w && w.x + w.w > work.x));
  };
  const refresh = async () => {
    wins = await petWindows().catch(() => []);
    relook();
  };

  const apply = async (c: PetConfig) => {
    setConfig(c);
    const sp = await loadSpec(c.ids[index] ?? c.ids[0] ?? "default", c.v);
    void pictureBody(sp.actions.idle ?? "").then((p) => p && setRefH(p.box.b - p.box.t + 1));
    for (const src of [sp.actions.climb, sp.actions.cling, pictureFor(sp.actions, "greet"), pictureFor(sp.actions, "work")]) if (src) void pictureBody(src).then((p) => p && setBodies((m) => ({ ...m, [src]: p })));
    setSpec(sp);
  };

  const takeHand = (h: PetHand) => {
    if (h.done) {
      if (hand) setBody((b) => letGo(b, true, Date.now()));
      hand = undefined;
      return relook();
    }
    if (grab) return;
    if (menuOpen()) closeMenu();
    let b = body();
    const w = wallOf();
    if (w) {
      const m = wallMiddle(w, b.y, petW());
      b = { ...b, wall: undefined, x: m.x, y: m.y + petH() / 2 };
      setBody(b);
    }
    hand = carry(hand, b, h, Date.now());
  };
  const hearWord = (w: PetWord) => {
    if (w.kind === "busy") return void (busy = w.n);
    if (talker) setWords((l) => hear(l, w));
    if (w.kind === "clear" || hand) return;
    setBody((b) => (b.act === "drag" || b.act === "fall" ? { ...b, stirred: Date.now() } : { ...b, act: actFor(w.kind), until: Date.now() + 2_400, stirred: Date.now() }));
  };

  let grab: { dx: number; dy: number; x: number; y: number; at: number; vx: number; vy: number; moved: number } | undefined;
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    if (menuOpen()) closeMenu();
    hand = undefined;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    let b = body();
    const w = wallOf();
    if (w) {
      const m = wallMiddle(w, b.y, petW());
      b = { ...b, wall: undefined, act: "drag", x: m.x, y: m.y + petH() / 2, on: undefined };
      setBody(b);
    }
    grab = { dx: e.screenX - b.x, dy: e.screenY - b.y, x: e.screenX, y: e.screenY, at: performance.now(), vx: 0, vy: 0, moved: 0 };
  };
  const move = (e: PointerEvent) => {
    if (!grab) return;
    const t0 = performance.now();
    const dt = Math.max(1, t0 - grab.at) / 1000;
    grab.vx = (e.screenX - grab.x) / dt;
    grab.vy = (e.screenY - grab.y) / dt;
    grab.moved += Math.abs(e.screenX - grab.x) + Math.abs(e.screenY - grab.y);
    grab.x = e.screenX;
    grab.y = e.screenY;
    grab.at = t0;
    if (grab.moved > 4) setBody((b) => ({ ...b, act: "drag", x: e.screenX - grab!.dx, y: e.screenY - grab!.dy, stirred: Date.now() }));
  };
  const up = () => {
    const g = grab;
    grab = undefined;
    if (!g) return;
    if (g.moved > 4) {
      setBody((b) => release(b, g.vx, g.vy));
      relook();
      return;
    }
    const w = word();
    if (w?.taskId.startsWith("voice:")) return;
    if (w) {
      void petClicked({ taskId: w.taskId });
      if (w.kind !== "waiting") setWords((l) => hear(l, { kind: "clear", taskId: w.taskId }));
      return;
    }
    clearTimeout(press);
    if (talker && (talk()?.on || config().talk)) press = window.setTimeout(() => void petTell({ talk: true }), talk()?.on ? 0 : DOUBLE_MS);
    setBody((b) => ({ ...b, act: b.act === "sleep" ? "idle" : "poke", until: Date.now() + 1_600, stirred: Date.now(), on: b.act === "drag" ? undefined : b.on }));
  };
  let press = 0;
  const dbl = () => {
    clearTimeout(press);
    if (!talk()?.on) void petClicked({});
  };
  const answer = (w: Word, optionId: string) => {
    if (!w.ask) return;
    if (w.taskId.startsWith("voice:")) void petCall({ action: "reply", id: w.taskId.slice(6), approved: optionId === "yes" }).catch(() => {});
    else void petTell({ answer: { decisionId: w.ask.decisionId, optionId } });
    setWords((l) => hear(l, { kind: "clear", taskId: w.taskId }));
    setBody((b) => ({ ...b, act: "happy", until: Date.now() + 1_400, stirred: Date.now() }));
  };
  let menuTimer = 0;
  let menuHovered = false;
  const closeMenu = () => {
    clearTimeout(menuTimer);
    setMenuOpen(false);
  };
  const menu = (e: MouseEvent) => {
    e.preventDefault();
    if (menuOpen()) return closeMenu();
    menuHovered = false;
    setMenuOpen(true);
    clearTimeout(menuTimer);
    menuTimer = window.setTimeout(() => !menuHovered && closeMenu(), MENU_IDLE_MS);
  };
  const asleep = () => body().act === "sleep";
  const menuItems = () => [
    ...(talker && config().talk ? [{ id: "mic", label: call()?.ready ? t("마이크 끄기") : t("마이크 켜기"), run: () => void petTell({ mic: !call()?.ready }) }] : []),
    { id: "settings", label: t("펫 설정…"), run: () => void petClicked({ settings: true }) },
    {
      id: "sleep",
      label: asleep() ? t("깨우기") : t("재우기"),
      run: () => {
        const wake = asleep();
        setBody((b) => (wake ? { ...b, act: "happy", until: Date.now() + 1_600, stirred: Date.now() } : { ...b, act: "sleep", until: Date.now() + 120_000, stirred: 0 }));
      },
    },
    { id: "hide", label: t("펫 숨기기"), run: () => void petTell({ hide: true }) },
  ];

  onMount(async () => {
    const un = [await onEvent<PetConfig>("pet:config", (c) => void apply(c)), await onEvent<PetWord>("pet:say", hearWord), await onEvent<PetHand>("pet:hand", (h) => talker && takeHand(h)), await onEvent<PetCallEvent>("pet-call", (ev) => talker && hearCall(ev))];
    if (import.meta.env.DEV) un.push(await onEvent<Partial<Body>>("pet:poke", (p) => setBody((b) => ({ ...b, ...p }))));
    un.push(await onEvent<Other & { at?: number }>("pet:where", (o) => o.i !== index && others.set(o.i, { ...o, at: Date.now() })));
    works = await screens();
    work = works[0];
    const c = await petGet().catch(() => null);
    if (c) await apply(c);
    const b = body();
    setBody({ ...b, x: work.x + work.w * Math.max(0.15, 0.75 - index * 0.13), y: work.y + 10, act: "fall", dir: index % 2 ? -1 : 1 });
    placed = true;
    await refresh();
    const look = setInterval(() => void refresh(), 700);
    const scr = setInterval(async () => ((works = await screens()), relook()), 15_000);
    let last = performance.now();
    let sent = "";
    let raf = 0;
    const tick = (t0: number) => {
      const dt = Math.min(0.05, (t0 - last) / 1000);
      last = t0;
      const n = Date.now();
      setNow(n);
      const hold = words().some((w) => w.kind === "waiting") ? "alert" : undefined;
      for (const [i, o] of others) if (n - o.at > 2_000) others.delete(i);
      const near = [...others.values()];
      if (hand && n > hand.until) {
        hand = undefined;
        setBody((b) => letGo(b, false, n));
        relook();
      }
      const c = hand;
      if (c) {
        const on = works.find((s) => inBox(s, c.x, c.y)) ?? work;
        setBody((b) => carried(b, c, on, n, { w: petW(), h: petH(), top: (bodies()[pic() ?? ""]?.box.t ?? 0) * scale(), paw: spec().paw }));
      } else if (!menuOpen()) setBody((b) => {
        const moved = step(b, world, work, dt, n, Math.random, { busy: busy > 0, hold, size: { w: petW(), h: petH() }, others: near });
        return hold || !near.length ? moved : meet(moved, near, n, met, petW());
      });
      if (inTauri && config().ids.length > 1 && n - told > 150) {
        told = n;
        const b = body();
        void emit("pet:where", { i: index, x: Math.round(b.x), y: Math.round(b.y), act: b.act, dir: b.dir, wall: b.wall }).catch(() => {});
      }
      if (placed) {
        const f = frame();
        const key = [f.x, f.y, f.w, f.h].map(Math.round).join(",");
        if (key !== sent) {
          sent = key;
          const [x, y, w, h] = key.split(",").map(Number);
          void petFrame(x, y, w, h);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    onCleanup(() => (cancelAnimationFrame(raf), clearInterval(look), clearInterval(scr), un.forEach((f) => f())));
  });

  const flip = () => {
    const b = body();
    const w = wallOf();
    const wantRight = w ? w.side === 1 : b.dir === 1;
    return wantRight !== (spec().faces === "right");
  };
  const imgStyle = (): JSX.CSSProperties => {
    const base = { width: `${petW()}px`, height: `${petH()}px`, "image-rendering": drawnAs(nat().h, petH()) };
    const mirror = flip() ? "scaleX(-1)" : "";
    return { ...base, transform: mirror || undefined };
  };
  const say = (w: Word) => (w.kind === "done" ? t("다 했어요") : w.kind === "waiting" ? w.title : t("잘 안 됐어요"));
  let bubbleEl: HTMLDivElement | undefined;
  onMount(() => {
    const ro = new ResizeObserver(() => bubbleEl && setBubbleH(Math.ceil(bubbleEl.offsetHeight)));
    let seen: Element | undefined;
    const watch = setInterval(() => {
      if (bubbleEl && bubbleEl !== seen) (ro.observe(bubbleEl), (seen = bubbleEl));
    }, 200);
    onCleanup(() => (clearInterval(watch), ro.disconnect()));
  });

  return (
    <div
      class="pet"
      onDblClick={dbl}
      onContextMenu={menu}
      onPointerLeave={() => menuHovered && closeMenu()}
      onKeyDown={(e) => e.key === "Escape" && closeMenu()}
    >
      <Show when={menuOpen()}>
        <div ref={bubbleEl} class="pet-bubble pet-menu" role="menu" style={{ "margin-bottom": `${-overlap()}px` }} onPointerEnter={() => (menuHovered = true)}>
          <For each={menuItems()}>
            {(m) => (
              <button
                class="pet-menu-item"
                role="menuitem"
                onClick={() => {
                  closeMenu();
                  m.run();
                }}
              >
                {m.label}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={card() === "word" && word()}>
        {(w) => (
          <div
            ref={bubbleEl}
            class={`pet-bubble pet-${w().kind}`}
            role="button"
            tabIndex={0}
            style={{ "margin-bottom": `${-overlap()}px` }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
          >
            <b>{say(w())}</b>
            <span class="pet-bubble-text">{w().ask?.question ?? (w().kind === "waiting" ? t("물어볼 게 있어요") : w().title)}</span>
            <Show when={w().ask?.options.length}>
              <div class="pet-opts" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
                <For each={w().ask!.options}>
                  {(o) => (
                    <button class="pet-opt" classList={{ primary: !!o.primary }} title={o.label} onClick={() => answer(w(), o.id)}>
                      {o.label}
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        )}
      </Show>
      <Show when={card() === "talk" && talk()}>
        {(c) => (
          <div
            ref={bubbleEl}
            class="pet-bubble pet-talk"
            classList={{ "pet-failed": !!c().bad, live: c().on }}
            role="status"
            style={{ "margin-bottom": `${-overlap()}px` }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
          >
            <b>{c().title}</b>
            <span class="pet-bubble-text">{c().text}</span>
          </div>
        )}
      </Show>
      <For each={pics()}>
        {(src) => (
          <img
            class="pet-img"
            classList={{ off: src !== pic() }}
            src={src}
            alt={src === pic() ? spec().name : ""}
            draggable={false}
            style={imgStyle()}
            onLoad={(e) => {
              const im = e.currentTarget;
              if (im.naturalHeight) setSizes((m) => ({ ...m, [src]: { w: im.naturalWidth, h: im.naturalHeight } }));
            }}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
          />
        )}
      </For>
    </div>
  );
}
