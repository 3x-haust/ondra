import { onCleanup } from "solid-js";

export const GLIDE = "cubic-bezier(.32,.72,0,1)";
export const GLIDE_MS = 280;
export const noMotion = () => typeof matchMedia === "undefined" || matchMedia("(prefers-reduced-motion: reduce)").matches;

const fits = new Set<() => void>();
export function onFit(f: () => void) {
  fits.add(f);
  onCleanup(() => fits.delete(f));
}
export const fitAll = () => fits.forEach((f) => f());

const running = new Map<HTMLElement, Animation>();
export const moving = (el: HTMLElement) => running.has(el);
export const anyMoving = () => running.size > 0;
const waiting = new Set<() => void>();
export function whenStill(f: () => void) {
  if (!anyMoving()) return f();
  waiting.add(f);
}
const still = () => {
  if (anyMoving()) return;
  const all = [...waiting];
  waiting.clear();
  all.forEach((f) => f());
};

export function play(el: HTMLElement, from: Keyframe, to: Keyframe, stay = false, ms = GLIDE_MS): Promise<unknown> {
  running.get(el)?.cancel();
  const a = el.animate([from, to], { duration: ms, easing: GLIDE, fill: stay ? "both" : "backwards" });
  running.set(el, a);
  a.pause();
  let begun = false;
  const go = () => {
    if (begun || running.get(el) !== a) return;
    begun = true;
    a.play();
  };
  let last = 0;
  const calm = (at: number) => {
    if (last && at - last < 34) return go();
    last = at;
    if (!begun) requestAnimationFrame(calm);
  };
  requestAnimationFrame(calm);
  setTimeout(go, 160);
  const end = () => {
    if (running.get(el) !== a) return;
    running.delete(el);
    queueMicrotask(still);
  };
  a.oncancel = end;
  return a.finished.then(end, () => {});
}
export function settle(el: HTMLElement) {
  running.get(el)?.cancel();
  for (const a of el.getAnimations()) if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.cancel();
}

const pushed = (el: HTMLElement) => Math.max(0, -(parseFloat(getComputedStyle(el).marginRight) || 0));
const shifted = (el: HTMLElement) => Math.max(0, new DOMMatrixReadOnly(getComputedStyle(el).transform).m41);
export function slideIn(el: HTMLElement, over = false) {
  if (noMotion()) return Promise.resolve();
  const at = moving(el) ? (over ? shifted(el) : pushed(el)) : el.offsetWidth;
  return over ? play(el, { transform: `translateX(${at}px)` }, { transform: "none" }) : play(el, { marginRight: `${-at}px` }, { marginRight: "0px" });
}
export function slideOut(el: HTMLElement, over = false) {
  if (noMotion()) return Promise.resolve();
  const at = moving(el) ? (over ? shifted(el) : pushed(el)) : 0;
  const w = el.offsetWidth;
  return over ? play(el, { transform: `translateX(${at}px)` }, { transform: `translateX(${w}px)` }, true) : play(el, { marginRight: `${-at}px` }, { marginRight: `${-w}px` }, true);
}

let handed: { rect: DOMRect; at: number } | null = null;
export function handComposer(el: Element | null | undefined) {
  if (el) handed = { rect: el.getBoundingClientRect(), at: Date.now() };
}
export const composerHanded = () => !!handed && Date.now() - handed.at < 400;
export function takeComposer(root: HTMLElement) {
  const h = composerHanded() ? handed : null;
  handed = null;
  const el = root.querySelector<HTMLElement>(".dock .composer-wrap");
  if (!h || !el || noMotion()) return;
  const to = (el.querySelector(".composer") ?? el).getBoundingClientRect();
  void play(el, { transform: `translate(${h.rect.left + h.rect.width / 2 - to.left - to.width / 2}px, ${h.rect.bottom - to.bottom}px)` }, { transform: "none" }, false, 360);
  root.querySelector<HTMLElement>(".thread-inner")?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: "ease-out" });
}
