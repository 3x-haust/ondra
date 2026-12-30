import { onFit } from "../ui/glide";
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import type { AndroidSdk, Device, DeviceAction } from "../lib/native";
import {
  androidSdkGet, androidSdkStatus, deviceAway, deviceBoot, deviceDelete, deviceInput, deviceInputWarm, deviceKey, deviceKeyboard, deviceLandscape, deviceRecord, deviceRecording, deviceRelease,
  deviceRotate, deviceScreenshot, deviceShotSrc, deviceShutdown, deviceStream, deviceStreamPoke, deviceStreamStop, deviceTouch, onAndroidSdk, placeDevice, revealShot, savedAt,
} from "../engine/deviceOps";
import { splitSpaceId } from "../state/mirror";
import { bootedDevices, deviceSpace, devices, lookDevices, rawDevice, usedBy } from "../state/devices";
import { noModifiers, viewKey } from "../lib/shortcuts";
import { spaceById, spacesOf, state } from "../state/store";
import { inSpace, kept, scrollKept } from "../state/viewState";
import type { SpaceId } from "../state/types";
import { openTask, setView, toast } from "../state/ui";
import { Icon } from "../ui/Icon";
import { confirmAsk, openMenuAt, type MenuEntry } from "../ui/taskMenu";
import { t } from "../i18n";
import { PaneControls } from "./PaneControls";
import { PageBar } from "./PageBar";
import { usePaneFocused, useView } from "../state/panes";
import { Empty, MoreButton, Seg } from "../ui/kit";

type Filter = "all" | "ios" | "android";
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function act(label: string, f: () => Promise<unknown>) {
  try {
    await f();
    toast(label);
  } catch (e) {
    toast(errText(e), "bad");
  }
  setTimeout(() => void lookDevices(), 800);
}

const [moving, setMoving] = createSignal<string[]>([]);
const toggle = async (d: Device) => {
  if (moving().includes(d.id)) return;
  setMoving([...moving(), d.id]);
  await act(d.booted ? t("{name} 껐어요", { name: d.name }) : t("{name} 켰어요", { name: d.name }), () => (d.booted ? deviceShutdown(d) : deviceBoot(d)));
  await lookDevices();
  setMoving(moving().filter((x) => x !== d.id));
};

const ownDevice = (d: Device) => /^ondra-/.test(d.name) || /^ondra-/.test(rawDevice(d));

function manageItems(d: Device): MenuEntry[] {
  const places: [string, string][] = [["", t("모든 워크스페이스")], ...spacesOf(d.host).map((s) => [s.id, t(s.label)] as [string, string])];
  const pick: MenuEntry[] =
    ownDevice(d) || places.length < 3
      ? []
      : places.map(([id, label]) => ({
          id: `space-${id}`,
          label,
          icon: "folder",
          checked: (deviceSpace(d) ?? "") === id,
          run: () => void placeDevice(d, (id || undefined) as SpaceId | undefined).catch((e) => toast(errText(e), "bad")),
        }));
  const end: MenuEntry[] =
    d.kind === "phone" || d.booted
      ? []
      : [{
          id: "delete",
          label: t("삭제"),
          icon: "trash",
          danger: true,
          run: () => confirmAsk({
            title: t("{name} 삭제할까요?", { name: d.name }),
            action: t("삭제"),
            danger: true,
            run: () => void act(t("{name} 삭제했어요", { name: d.name }), () => deviceDelete(d)),
          }),
        }];
  return pick.length && end.length ? [...pick, "sep", ...end] : [...pick, ...end];
}

const More = (props: { id: string; items: () => MenuEntry[] }) => (
  <Show when={props.items().length}><MoreButton lg id={`dev:${props.id}`} items={props.items} /></Show>
);

function UsedBy(props: { d: Device }) {
  const job = createMemo(() => {
    const x = usedBy(props.d);
    return x?.status === "running" ? x : undefined;
  });
  return (
    <Show when={job()}>
      {(x) => (
        <button class="dev-job" onClick={() => openTask(x().id)} title={t("작업 열기")}>
          <span class="dot live" />
          <span>{x().title}</span>
        </button>
      )}
    </Show>
  );
}

function NoScreen() {
  return (
    <span class="dev-wait dev-lost">
      <b>{t("연결 안 됨")}</b>
      <span>{t("끄고 다시 켜 보세요")}</span>
    </span>
  );
}

function Thumb(props: { d: Device; hidden: boolean; onOpen: () => void }) {
  const [src, setSrc] = createSignal("");
  const [lost, setLost] = createSignal(false);
  let alive = true;
  let pending = false;
  let seen = true;
  let el!: HTMLButtonElement;
  const grab = async () => {
    if (pending || document.hidden || props.hidden || !seen) return;
    pending = true;
    const url = await deviceShotSrc(props.d).catch(() => "");
    pending = false;
    if (!alive) return;
    if (!url) return void (!src() && setLost(true));
    const img = new Image();
    img.onload = () => alive && (setSrc(url), setLost(false));
    img.onerror = () => alive && !src() && setLost(true);
    img.src = url;
  };
  onMount(() => {
    void grab();
    const id = setInterval(() => void grab(), 5000);
    const io = new IntersectionObserver(([e]) => {
      const was = seen;
      seen = e.isIntersecting;
      if (seen && !was) void grab();
    });
    io.observe(el);
    onCleanup(() => ((alive = false), clearInterval(id), io.disconnect()));
  });
  createEffect(on(() => props.hidden, (h) => !h && void grab(), { defer: true }));
  return (
    <button ref={el} class="dev-screen" classList={{ android: props.d.platform === "android" }} onClick={() => props.onOpen()} title={t("열기")}>
      <Show when={src()} fallback={lost() ? <NoScreen /> : <span class="dev-wait">{t("불러오는 중…")}</span>}>
        <img src={src()} alt={t("{name} 화면", { name: props.d.name })} draggable={false} />
      </Show>
    </button>
  );
}

const [turned, setTurned] = createSignal<Record<string, boolean>>({});
const [recording, setRecording] = createSignal<string[]>([]);
const pokes = new Map<string, () => void>();

function LiveScreen(props: { d: Device }) {
  const ios = props.d.platform === "ios";
  const [size, setSize] = createSignal<{ w: number; h: number } | null>(null);
  const [box, setBox] = createSignal({ w: 0, h: 0 });
  const [mark, setMark] = createSignal<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [, setPolling] = createSignal(false);
  const [lost, setLost] = createSignal(false);
  let misses = 0;
  const turn = () => ios && !!turned()[props.d.id];
  const [turning, setTurning] = createSignal(false);
  createEffect(on(turn, () => { setTurning(true); setTimeout(() => setTurning(false), 400); }, { defer: true }));
  let stage!: HTMLDivElement;
  let canvas!: HTMLCanvasElement;
  let alive = true;

  let latest: ArrayBuffer | null = null;
  let decoding = false;
  const paint = (img: CanvasImageSource, w: number, h: number) => {
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    canvas.getContext("2d")?.drawImage(img, 0, 0);
    const s = size();
    if (!s || s.w !== w || s.h !== h) setSize({ w, h });
  };
  const pump = async () => {
    decoding = true;
    while (latest && alive) {
      const buf = latest;
      latest = null;
      try {
        const bmp = await createImageBitmap(new Blob([buf]));
        if (alive) paint(bmp, bmp.width, bmp.height);
        bmp.close();
      } catch {
      }
    }
    decoding = false;
  };

  let token: number | null = null;
  let tries = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  const poll = () => {
    if (pollTimer) return;
    setPolling(true);
    let pending = false;
    const grab = async () => {
      if (pending || document.hidden) return;
      pending = true;
      const url = await deviceShotSrc(props.d).catch(() => "");
      pending = false;
      if (!alive) return;
      if (!url) return void (!size() && ++misses >= 2 && setLost(true));
      const img = new Image();
      img.onload = () => alive && (paint(img, img.naturalWidth, img.naturalHeight), setLost(false));
      img.src = url;
    };
    void grab();
    pollTimer = setInterval(() => void grab(), 1200);
  };
  let paused = false;
  const start = async () => {
    const tall = stage?.clientHeight || window.innerHeight;
    const max = Math.min(2400, Math.round(Math.max(tall, 480) * (window.devicePixelRatio || 1)));
    let got = false;
    const t = await deviceStream(props.d, { max, fps: ios ? 30 : 6 }, (buf) => {
      if (!alive || paused) return;
      if (buf.byteLength === 0) {
        token = null;
        if (got) tries = 0;
        if (++tries <= 2) setTimeout(() => alive && void start(), 1500);
        else poll();
        return;
      }
      got = true;
      latest = buf;
      if (!decoding) void pump();
    }).catch(() => null);
    if (!alive || paused) return void (t != null && deviceStreamStop(props.d, t));
    if (t == null && deviceAway(props.d)) setTimeout(() => alive && !paused && void start(), 2000);
    else if (t == null) poll();
    else token = t;
  };
  const visibility = () => {
    if (document.hidden && !paused && !pollTimer) {
      paused = true;
      if (token != null) void deviceStreamStop(props.d, token);
      token = null;
    } else if (!document.hidden && paused) {
      paused = false;
      tries = 0;
      void start();
    }
  };
  const poke = () => !ios && token != null && void deviceStreamPoke(props.d, token);
  pokes.set(props.d.id, poke);
  onCleanup(() => pokes.get(props.d.id) === poke && pokes.delete(props.d.id));
  onMount(() => {
    void start();
    if (ios) void deviceInputWarm(props.d).catch(() => {});
    void deviceLandscape(props.d).then((land) => alive && setTurned((t) => ({ ...t, [props.d.id]: land })));
    const ro = new ResizeObserver(([e]) => setBox({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(stage);
    const inner = () => {
      const c = getComputedStyle(stage);
      setBox({ w: stage.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight), h: stage.clientHeight - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom) });
    };
    fitted = inner;
    inner();
    document.addEventListener("visibilitychange", visibility);
    onCleanup(() => {
      alive = false;
      document.removeEventListener("visibilitychange", visibility);
      ro.disconnect();
      clearInterval(pollTimer);
      if (token != null) void deviceStreamStop(props.d, token);
      if (ios) void deviceRelease(props.d);
    });
  });

  let fitted = () => {};
  onFit(() => fitted());
  const fit = createMemo(() => {
    const s = size() ?? (ios ? { w: 9, h: 19.5 } : { w: 9, h: 20 });
    const b = { w: box().w, h: box().h };
    const [w, h] = turn() ? [s.h, s.w] : [s.w, s.h];
    const k = Math.min(b.w / w, b.h / h) || 0;
    return { w: Math.floor(w * k), h: Math.floor(h * k) };
  });

  let chain: Promise<unknown> = Promise.resolve();
  let failed = false;
  const fail = (e: unknown) => {
    if (failed) return;
    failed = true;
    toast(errText(e), "bad");
    setTimeout(() => (failed = false), 3000);
  };
  const queue = (f: () => Promise<unknown>) => (chain = chain.then(f).catch(fail));
  let moveTo: { x: number; y: number } | null = null;
  const touch = (phase: "down" | "move" | "up", p: { x: number; y: number }) => {
    if (phase !== "move") return void queue(() => deviceTouch(props.d, phase, p.x, p.y));
    const queued = moveTo !== null;
    moveTo = p;
    if (!queued)
      queue(() => {
        const m = moveTo!;
        moveTo = null;
        return deviceTouch(props.d, "move", m.x, m.y);
      });
  };
  const send = async (action: DeviceAction, o: Parameters<typeof deviceInput>[2] = {}) => {
    poke();
    setBusy(true);
    await deviceInput(props.d, action, o).catch(fail);
    setBusy(false);
  };

  const at = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const v = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    return { dev: turn() ? { x: v, y: 1 - u } : { x: u, y: v }, view: { x: u, y: v } };
  };
  let start0: { x: number; y: number; t: number } | null = null;
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || !size()) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).focus();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
    }
    const p = at(e);
    setMark(p.view);
    start0 = { ...p.dev, t: Date.now() };
    if (ios) touch("down", p.dev);
  };
  const move = (e: PointerEvent) => {
    if (!start0) return;
    const p = at(e);
    setMark(p.view);
    if (ios) touch("move", p.dev);
  };
  const up = (e: PointerEvent) => {
    if (!start0) return;
    const s = start0;
    start0 = null;
    const p = at(e);
    setMark(null);
    if (ios) return touch("up", p.dev);
    const ms = Math.min(1500, Math.max(100, Date.now() - s.t));
    if (Math.hypot(p.dev.x - s.x, p.dev.y - s.y) < 0.02) void send("tap", { x: s.x, y: s.y });
    else void send("swipe", { x: s.x, y: s.y, x2: p.dev.x, y2: p.dev.y, ms });
  };
  const keys = new Set(["Enter", "Backspace", "Tab", "Escape", "Delete", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
  const key = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const physical = ios && /^(Key[A-Z]|Digit\d|Space|Minus|Equal|Bracket|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash)/.test(e.code);
    if (!physical && (e.isComposing || (e.key.length !== 1 && !keys.has(e.key)))) return;
    e.preventDefault();
    const k = { key: e.key, code: e.code, shift: e.shiftKey };
    poke();
    queue(() => deviceKey(props.d, k));
  };
  const paste = (e: ClipboardEvent) => {
    const t = e.clipboardData?.getData("text/plain");
    if (!t) return;
    e.preventDefault();
    void send("text", { text: t });
  };

  return (
    <div class="dev-stage" ref={stage}>
      <div
        class="dev-frame"
        classList={{ android: !ios, busy: busy(), ready: !!size(), turning: turning() }}
        style={{ width: `${fit().w}px`, height: `${fit().h}px` }}
        tabIndex={0}
        role="application"
        aria-label={t("{name} 화면", { name: props.d.name })}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onKeyDown={key}
        onPaste={paste}
      >
        <canvas
          ref={canvas}
          class="dev-canvas"
          style={{
            width: `${turn() ? fit().h : fit().w}px`,
            height: `${turn() ? fit().w : fit().h}px`,
            transform: `translate(-50%, -50%) rotate(${turn() ? 90 : 0}deg)`,
          }}
        />
        <Show when={!size()}>
          <Show when={lost()} fallback={<span class="dev-wait">{t("불러오는 중…")}</span>}>
            <NoScreen />
          </Show>
        </Show>
        <Show when={mark()}>{(m) => <span class="dev-mark" style={{ left: `${m().x * 100}%`, top: `${m().y * 100}%` }} />}</Show>
      </div>
    </div>
  );
}

function Bar(props: { d: Device; children: JSX.Element }) {
  const ios = props.d.platform === "ios";
  const [kb, setKb] = createSignal(false);
  const rec = () => recording().includes(props.d.id);
  onMount(() => void deviceRecording(props.d).then(setRecording));
  const run = async (f: () => Promise<unknown>) => {
    pokes.get(props.d.id)?.();
    try {
      await f();
    } catch (e) {
      toast(errText(e), "bad");
    }
  };
  const saved = (label: string, p: string) => toast(label, "info", { label: t("보기"), run: () => void revealShot(props.d, p).catch((e) => toast(errText(e), "bad")) });
  const press = (key: DeviceAction) => run(() => deviceInput(props.d, key));
  const shoot = () => run(async () => saved(savedAt(props.d, "스크린샷을 데스크톱에 저장했어요", "스크린샷을 {name}의 데스크톱에 저장했어요"), await deviceScreenshot(props.d, spaceById(state.space)?.label)));
  const record = () => run(async () => {
    const p = await deviceRecord(props.d, spaceById(state.space)?.label);
    setRecording(await deviceRecording(props.d));
    if (p) saved(savedAt(props.d, "녹화를 데스크톱에 저장했어요", "녹화를 {name}의 데스크톱에 저장했어요"), p);
  });
  const rotate = () => run(async () => {
    const land = await deviceRotate(props.d);
    setTurned((x) => ({ ...x, [props.d.id]: land }));
  });
  const items = (): MenuEntry[] => {
    const manage = manageItems(props.d);
    return [
      ...(ios ? [{ id: "back", label: t("뒤로"), icon: "back", run: () => void press("back") }] : []),
      { id: "rotate", label: t("회전"), icon: "rotate", run: () => void rotate() },
      ...(ios ? [{ id: "keyboard", label: kb() ? t("키보드 숨기기") : t("키보드 표시"), icon: "keyboard", run: () => void run(async () => setKb(await deviceKeyboard(props.d))) }] : []),
      ...(rec() ? [] : [{ id: "record", label: t("녹화"), icon: "video", run: () => void record() }]),
      ...(manage.length ? ["sep" as const, ...manage] : []),
      ...(props.d.kind === "phone" ? [] : ["sep" as const, { id: "off", label: t("끄기"), icon: "off", run: () => void toggle(props.d) }]),
    ];
  };
  const T = (p: { icon: string; label: string; click: () => unknown }) => (
    <button class="icon-btn" title={p.label} aria-label={p.label} onClick={() => void p.click()}><Icon name={p.icon} size={16} /></button>
  );
  return (
    <>
      {props.children}
      <span class="spacer" />
      <div class="dev-tools" role="toolbar" aria-label={t("기기 조작")}>
        <Show when={rec()}>
          <button class="btn sm danger" onClick={() => void record()}><Icon name="stop" size={12} />{t("녹화 중지")}</button>
        </Show>
        <T icon="home" label={t("홈")} click={() => press("home")} />
        <Show when={!ios}><T icon="back" label={t("뒤로")} click={() => press("back")} /></Show>
        <T icon="camera" label={t("스크린샷")} click={shoot} />
        <More id={`${props.d.id}:tools`} items={items} />
      </div>
    </>
  );
}

function TypeBox(props: { d: Device }) {
  const [text, setText] = createSignal("");
  const send = async (action: DeviceAction, o: { text?: string } = {}) => {
    try {
      await deviceInput(props.d, action, o);
    } catch (e) {
      toast(errText(e), "bad");
    }
  };
  return (
    <form
      class="dev-type"
      onSubmit={(e) => {
        e.preventDefault();
        const t = text();
        if (!t) return void send("enter");
        setText("");
        void send("text", { text: t });
      }}
    >
      <input value={text()} placeholder={t("텍스트 입력")} aria-label={t("텍스트 입력")} onInput={(e) => setText(e.currentTarget.value)} />
      <button type="submit" class="icon-btn" title={text() ? t("보내기") : t("리턴 키 보내기")} aria-label={text() ? t("보내기") : t("리턴 키 보내기")}>
        <Icon name="send" size={16} />
      </button>
    </form>
  );
}

function LiveCard(props: { d: Device; hidden: boolean; onOpen: () => void }) {
  return (
    <div class="dev-card">
      <Thumb d={props.d} hidden={props.hidden} onOpen={props.onOpen} />
      <div class="dev-info">
        <span class="dev-name"><b>{props.d.name}</b><span class="dev-sub">{t(props.d.runtime)}</span></span>
        <Show when={props.d.kind !== "phone"}>
          <button class="icon-btn sm" title={t("끄기")} aria-label={t("끄기")} disabled={moving().includes(props.d.id)} onClick={() => void toggle(props.d)}><Icon name="off" size={16} /></button>
        </Show>
        <More id={props.d.id} items={() => manageItems(props.d)} />
      </div>
      <UsedBy d={props.d} />
    </div>
  );
}

function Control(props: { d: Device; onClose: () => void }) {
  const focused = usePaneFocused();
  onMount(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !focused() || !viewKey(e) || !noModifiers(e)) return;
      e.preventDefault();
      props.onClose();
    };
    window.addEventListener("keydown", k, true);
    onCleanup(() => window.removeEventListener("keydown", k, true));
  });
  return (
    <div class="dev-control">
      <LiveScreen d={props.d} />
      <TypeBox d={props.d} />
    </div>
  );
}

const byRuntime = (a: string, b: string) => {
  const os = (s: string) => (s.startsWith("iOS") ? 0 : s.startsWith("Android") ? 2 : 1);
  return os(a) - os(b) || b.localeCompare(a, undefined, { numeric: true });
};
const recent = (a: Device, b: Device) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0) || byRuntime(a.runtime, b.runtime) || a.name.localeCompare(b.name);

const ACCEL_HOW = {
  windows: "이 PC는 가상화가 꺼져 있어요. 시작 › ‘Windows 기능 켜기/끄기’에서 ‘Windows 하이퍼바이저 플랫폼’을 켜고 PC를 다시 시작해 주세요. BIOS의 가상화도 켜져 있어야 해요.",
  kvm: "이 컴퓨터는 KVM을 쓸 수 없어요. BIOS에서 가상화(VT-x/AMD-V)를 켜고, KVM을 설치한 뒤 sudo usermod -aG kvm $USER를 실행하고 다시 로그인해 주세요.",
} as const;

function AndroidSetup(props: { host?: string }) {
  const [s, setS] = createSignal<AndroidSdk>();
  const [license, setLicense] = createSignal(false);
  const load = async () => {
    const v = await androidSdkStatus(props.host, true);
    setS(v);
    if (!v.adb && !v.busy) void androidSdkGet(props.host, "adb");
  };
  onMount(() => {
    void load().catch(() => {});
    const off = onAndroidSdk(props.host, (v) => {
      const was = s();
      setS({ ...v, size: was?.size ?? v.size, license: was?.license ?? v.license, accel: was?.accel ?? v.accel });
      if (was?.busy && !v.busy) {
        void load().catch(() => {});
        void lookDevices();
      }
    });
    onCleanup(() => void off.then((f) => f()));
  });
  const shown = () => {
    const v = s();
    return !!v && (!v.emulator || !v.avd) && (!!v.busy || v.license != null);
  };
  return (
    <Show when={shown() && s()} keyed>
      {(v) => (
        <div class="dev-list dev-setup">
          <div class="dev-row">
            <Icon name="phone" size={16} />
            <b>{t("Android 에뮬레이터")}</b>
            <span class="dev-sub">
              {v.busy === "emulator"
                ? t("받는 중 {p}%", { p: v.percent })
                : v.busy
                  ? t("준비 중")
                  : v.error
                    ? t("받지 못했어요")
                    : v.size
                      ? t("약 {gb}GB를 받아요", { gb: (v.size / 1e9).toFixed(1) })
                      : ""}
            </span>
            <span class="spacer" />
            <Show when={!v.busy}>
              <Show when={v.license}>
                <button class="btn sm ghost" onClick={() => setLicense(!license())}>{t("라이선스")}</button>
              </Show>
              <button class="btn sm" onClick={() => void androidSdkGet(props.host, "emulator").catch((e) => toast(errText(e), "bad"))}>{v.size ? t("동의하고 받기") : t("만들기")}</button>
            </Show>
          </div>
          <Show when={v.accel}>
            {(a) => <p class="dev-setup-note">{t(ACCEL_HOW[a()])}</p>}
          </Show>
          <Show when={license() && v.license}>
            <pre class="dev-license">{v.license}</pre>
          </Show>
        </div>
      )}
    </Show>
  );
}

export function Devices() {
  const [filter, setFilter] = kept<Filter>(() => inSpace(state.space, "devices.filter"), "all");
  const here = useView();
  const focus = () => { const v = here(); return v.name === "devices" ? v.device : undefined; };
  const setFocus = (device?: string) => setView({ name: "devices", device });
  const focused = () => devices().find((d) => d.id === focus() && d.booted);
  createEffect(() => void lookDevices());
  const shown = () => devices().filter((d) => filter() === "all" || d.platform === filter());
  const on = () => shown().filter((d) => d.booted);
  const off = () => shown().filter((d) => !d.booted).sort(recent);
  return (
    <div class="devices-view">
      <PageBar place="devices-view">
        <Show
          when={focused()}
          keyed
          fallback={
            <>
              <h1 class="head-title">{t("디바이스")}</h1>
              <span class="spacer" />
              <Seg value={filter()} options={[["all", t("전체")], ["ios", "iOS"], ["android", "Android"]]} pick={setFilter} />
              <button class="icon-btn" title={t("새로고침")} aria-label={t("새로고침")} onClick={() => void lookDevices()}><Icon name="refresh" size={16} /></button>
            </>
          }
        >
          {(d) => (
            <Bar d={d}>
              <button class="icon-btn dev-back" title={t("목록으로 (Esc)")} aria-label={t("목록으로")} onClick={() => setFocus(undefined)}><Icon name="back" size={16} /></button>
              <h1 class="head-title">{d.name}</h1>
              <UsedBy d={d} />
            </Bar>
          )}
        </Show>
        <PaneControls />
      </PageBar>
      <Show when={focused()} keyed>
        {(d) => <Control d={d} onClose={() => setFocus(undefined)} />}
      </Show>
      <div class="devices-body" classList={{ hidden: !!focused() }} ref={scrollKept(() => inSpace(state.space, "devices"))}>
        <Show when={filter() !== "ios"}>
          <For each={[splitSpaceId(state.space)?.host ?? ""]}>{(host) => <AndroidSetup host={host || undefined} />}</For>
        </Show>
        <Show when={on().length}>
          <h2 class="dev-section">{t("켜짐")}</h2>
          <div class="dev-grid">
            <For each={on()}>{(d) => <LiveCard d={d} hidden={!!focused()} onOpen={() => setFocus(d.id)} />}</For>
          </div>
        </Show>
        <Show when={off().length}>
          <h2 class="dev-section">{t("꺼짐")}</h2>
          <div class="dev-list">
            <For each={off()}>
              {(d) => (
                <div class="dev-row" classList={{ busy: moving().includes(d.id) }}>
                  <button class="dev-on" disabled={moving().includes(d.id)} onClick={() => void toggle(d)}>
                    <Icon name="phone" size={16} />
                    <b>{d.name}</b>
                    <span class="dev-sub">{t(d.runtime)}</span>
                    <span class="spacer" />
                    <Show when={moving().includes(d.id)} fallback={<span class="dev-act">{t("켜기")}</span>}><span class="spin" /></Show>
                  </button>
                  <More id={d.id} items={() => manageItems(d)} />
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}

export function DevicePane() {
  const [want, setWant] = kept<string>(() => inSpace(state.space, "panel.device"), "");
  const cur = createMemo(() => bootedDevices().find((d) => d.id === want()) ?? bootedDevices()[0]);
  const choices = (): MenuEntry[] => bootedDevices().map((x) => ({ id: x.id, label: x.name, icon: "phone", checked: x.id === cur()?.id, run: () => setWant(x.id) }));
  createEffect(() => void lookDevices());
  onMount(() => {
    const timer = setInterval(() => !document.hidden && splitSpaceId(state.space) && void lookDevices(), 5000);
    onCleanup(() => clearInterval(timer));
  });
  return (
    <div class="dev-pane">
      <Show
        when={cur()}
        keyed
        fallback={
          <Empty>
            <span>{t("켜진 기기 없음")}</span>
            <button class="btn sm" onClick={() => setView({ name: "devices" })}>{t("디바이스 열기")}</button>
          </Empty>
        }
      >
        {(d) => (
          <>
            <div class="dev-bar">
              <Bar d={d}>
                <Show when={bootedDevices().length > 1} fallback={<b class="dev-pick">{d.name}</b>}>
                  <button class="dev-pick" onClick={(e) => openMenuAt("dev:pick", choices, e.currentTarget.getBoundingClientRect(), e.detail === 0)}>
                    <b>{d.name}</b>
                    <Icon name="down" size={12} />
                  </button>
                </Show>
              </Bar>
            </div>
            <LiveScreen d={d} />
          </>
        )}
      </Show>
    </div>
  );
}
