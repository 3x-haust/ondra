import { createEffect, createMemo, createSignal, onCleanup, onMount, Show } from "solid-js";
import { allTasks, state } from "../state/store";
import type { Task } from "../state/types";
import { openPanel, openTask, panelOpen, panelShared, panelTab, view } from "../state/ui";
import { lastPage } from "../engine/lastPage";
import { srcOf } from "../engine/far";
import { useBrowserStream } from "./browserStream";
import { cornerOf, cornerSpot, nearestCorner, PIP_W, pipJob, projectRelease, type Corner } from "./pip";
import { Icon } from "./Icon";
import { t } from "../i18n";

const KEY = "ondra.pip.corner";
const stored = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
const store = (c: Corner) => {
  try {
    localStorage.setItem(KEY, c);
  } catch {
  }
};
const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());

const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

export function BrowserPip() {
  const [corner, setCorner] = createSignal<Corner>(cornerOf(stored()));
  const job = createMemo(() =>
    state.settings.browserPip === false ? undefined : pipJob(allTasks().filter((x) => x.space === state.space), closed(), ((v) => (v.name === "task" ? v.id : undefined))(view())),
  );
  const onScreen = () => {
    const j = job();
    const v = view();
    return !!j && v.name === "task" && v.id === j.id && panelOpen() && panelTab() === "browser" && !panelShared();
  };
  const want = createMemo(() => (onScreen() ? undefined : job()));
  const [shown, setShown] = createSignal<Task>();
  const [leaving, setLeaving] = createSignal(false);
  let gone: number | undefined;
  createEffect(() => {
    const j = want();
    clearTimeout(gone);
    if (j) return void (setShown(j), setLeaving(false));
    if (!shown()) return;
    setLeaving(true);
    gone = window.setTimeout(() => (setShown(undefined), setLeaving(false)), calm() ? 0 : 200);
  });
  onCleanup(() => clearTimeout(gone));
  const live = useBrowserStream(() => want(), { fps: 5 });
  const visited = () => lastPage((shown()?.entries ?? []).flatMap((e) => (e.kind === "tool" && e.tool.kind === "browser" ? [e.tool.target] : [])));
  const site = () => (live.url() || visited() || "").replace(/^https?:\/\//, "").replace(/\/$/, "");

  const open = () => {
    const j = shown();
    if (!j) return;
    openTask(j.id);
    openPanel("browser");
  };
  const close = (e: MouseEvent) => {
    e.stopPropagation();
    const j = shown();
    if (j) setClosed((s) => new Set([...s, j.id]));
  };

  let el: HTMLDivElement | undefined;
  const size = () => ({ w: window.innerWidth, h: window.innerHeight, ph: el?.offsetHeight ?? PIP_W * 0.625 });
  const inputBox = () => document.querySelector<HTMLElement>(".app .main .composer-wrap");
  const spotOf = (c: Corner) => {
    const s = size();
    const main = document.querySelector(".app .main")?.getBoundingClientRect();
    const input = inputBox()?.getBoundingClientRect();
    return cornerSpot(c, s.w, s.h, PIP_W, s.ph, { left: main?.left ?? 0, input: input?.height ? { left: input.left, right: input.right, top: input.top } : undefined });
  };
  let at = { x: 0, y: 0 };
  let anim: Animation | undefined;
  const put = (p: { x: number; y: number }, scale = 1) => {
    at = p;
    if (el) el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) scale(${scale})`;
  };
  const settle = (c: Corner) => {
    const to = spotOf(c);
    const from = at;
    put(to);
    if (!el || calm()) return;
    anim?.cancel();
    const d = Math.hypot(to.x - from.x, to.y - from.y);
    anim = el.animate(
      [{ transform: `translate3d(${from.x}px, ${from.y}px, 0) scale(1)` }, { transform: `translate3d(${to.x}px, ${to.y}px, 0) scale(1)` }],
      { duration: Math.min(520, 280 + d * 0.35), easing: EASE },
    );
  };
  const onResize = () => void (dragging() || leaving() || put(spotOf(corner())));
  onMount(() => window.addEventListener("resize", onResize));
  onCleanup(() => window.removeEventListener("resize", onResize));

  const enter = (node: HTMLDivElement) => {
    el = node;
    onMount(() => {
      put(spotOf(corner()));
      const watch = new ResizeObserver(onResize);
      watch.observe(node);
      const box = inputBox();
      if (box) watch.observe(box);
      const main = document.querySelector(".app .main");
      if (main) watch.observe(main);
      onCleanup(() => watch.disconnect());
      if (calm()) return;
      const p = at;
      const towardEdge = { x: corner().endsWith("l") ? -4 : 4, y: corner().startsWith("t") ? -4 : 4 };
      node.animate(
        [
          { opacity: 0, transform: `translate3d(${p.x + towardEdge.x}px, ${p.y + towardEdge.y}px, 0) scale(0.98)` },
          { opacity: 1, transform: `translate3d(${p.x}px, ${p.y}px, 0) scale(1)` },
        ],
        { duration: 220, easing: EASE },
      );
    });
  };
  let out: Animation | undefined;
  createEffect(() => {
    if (!leaving()) {
      if (out && el) (out.cancel(), put(at));
      out = undefined;
      return;
    }
    if (!el || calm()) return;
    const p = at;
    out = el.animate(
      [{ opacity: 1, transform: `translate3d(${p.x}px, ${p.y}px, 0) scale(1)` }, { opacity: 0, transform: `translate3d(${p.x}px, ${p.y}px, 0) scale(0.98)` }],
      { duration: 180, easing: "cubic-bezier(0.4, 0, 1, 1)", fill: "forwards" },
    );
  });

  const [dragging, setDragging] = createSignal(false);
  let press: { x: number; y: number; ox: number; oy: number; id: number } | undefined;
  let trail: { x: number; y: number; t: number }[] = [];
  const down = (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button") || !el) return;
    anim?.cancel();
    press = { x: e.clientX, y: e.clientY, ox: at.x, oy: at.y, id: e.pointerId };
    trail = [{ x: e.clientX, y: e.clientY, t: e.timeStamp }];
    el.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!press) return;
    const dx = e.clientX - press.x;
    const dy = e.clientY - press.y;
    if (!dragging() && Math.hypot(dx, dy) <= 4) return;
    setDragging(true);
    trail = [...trail.filter((p) => e.timeStamp - p.t < 100), { x: e.clientX, y: e.clientY, t: e.timeStamp }];
    put({ x: press.ox + dx, y: press.oy + dy }, 1.03);
  };
  const up = (e: PointerEvent) => {
    if (!press) return;
    press = undefined;
    if (!dragging()) return open();
    setDragging(false);
    const first = trail[0];
    const dt = Math.max(16, e.timeStamp - first.t);
    const v = { x: (e.clientX - first.x) / dt, y: (e.clientY - first.y) / dt };
    const s = size();
    const end = projectRelease({ x: at.x + PIP_W / 2, y: at.y + s.ph / 2 }, v);
    const c = nearestCorner(end.x, end.y, s.w, s.h);
    setCorner(c);
    store(c);
    settle(c);
  };
  const cancel = () => {
    press = undefined;
    if (dragging()) (setDragging(false), settle(corner()));
  };

  return (
    <Show when={shown()}>
      {(j) => (
        <div
          ref={enter}
          class="pip"
          classList={{ dragging: dragging(), leaving: leaving() }}
          role="button"
          tabindex="0"
          aria-label={t("{name} 브라우저 크게 보기", { name: j().title })}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={cancel}
          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), open())}
        >
          <div class="pip-screen">
            <Show
              when={live.frame()}
              fallback={<Show when={j().shot} fallback={<span class="pip-wait">{t("연결 중")}</span>}>{(p) => <img src={srcOf(p(), j().host)} alt="" draggable={false} onLoad={(e) => (e.currentTarget.style.visibility = "")} onError={(e) => (e.currentTarget.style.visibility = "hidden")} />}</Show>}
            >
              {(f) => <img src={f()} alt="" draggable={false} />}
            </Show>
          </div>
          <span class="pip-tag" aria-hidden="true">
            <i class="pip-live" />
            <span class="pip-title">{site() || t("연결 중")}</span>
          </span>
          <span class="pip-acts">
            <button class="pip-btn" title={t("크게 보기")} aria-label={t("크게 보기")} onClick={(e) => (e.stopPropagation(), open())}>
              <Icon name="zoom" size={14} />
            </button>
            <button class="pip-btn" title={t("닫기")} aria-label={t("닫기")} onClick={close}>
              <Icon name="x" size={14} />
            </button>
          </span>
        </div>
      )}
    </Show>
  );
}
