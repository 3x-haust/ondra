import { viewState } from "../state/viewState";

let holding = false;
let holdAt: Element | null = null;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
export function holdScroll(ms = 600, at: Element | null = null) {
  holding = true;
  holdAt = at;
  clearTimeout(holdTimer);
  holdTimer = setTimeout(() => ((holding = false), (holdAt = null)), ms);
}

export const toBottomSent = (el: HTMLElement | undefined) => el?.dispatchEvent(new Event("sent"));

export function keepBottom(el: HTMLElement, onStick?: (stuck: boolean) => void, opts: { key?: () => string | undefined; vs?: Pick<typeof viewState, "spot" | "keepSpot"> } = {}): () => void {
  const vs = opts.vs ?? viewState;
  let stuck = true;
  let ours = false;
  let last = 0;
  let pinUntil = 0;
  const pinned = () => Date.now() < pinUntil;
  let intentUntil = 0;
  let dragging = false;
  let overFrame = false;
  const meant = () => overFrame || dragging || Date.now() < intentUntil || (holding && (!holdAt || el.contains(holdAt)));
  const intent = (ms: number) => (intentUntil = Math.max(intentUntil, Date.now() + ms));
  let lastTop = el.scrollTop;
  let mend = 0;
  const putBack = () => {
    const to = stuck ? el.scrollHeight : lastTop;
    ours = true;
    el.scrollTop = to;
    cancelAnimationFrame(mend);
    mend = requestAnimationFrame(() => {
      if (meant()) return;
      if (stuck) {
        if (gap() > 4) ((ours = true), (el.scrollTop = el.scrollHeight));
      } else if (el.scrollTop < lastTop - 2) ((ours = true), (el.scrollTop = lastTop));
    });
  };
  const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
  let k = opts.key?.();
  const note = () => k && vs.keepSpot(k, { top: el.scrollTop, left: 0, bottom: stuck });
  const set = (v: boolean) => {
    if (v === stuck) return;
    stuck = v;
    onStick?.(v);
    note();
  };
  const resume = () => {
    const s = k ? vs.spot(k) : undefined;
    pinUntil = 0;
    const v = !s || !!s.bottom;
    if (v !== stuck) ((stuck = v), onStick?.(v));
    ours = true;
    el.scrollTop = v ? el.scrollHeight : s!.top;
    lastTop = v ? el.scrollTop : s!.top;
    last = gap();
  };
  const rekey = () => {
    const nk = opts.key?.();
    if (nk === k) return;
    k = nk;
    resume();
  };
  const follow = () => {
    if (!pinned() && (!stuck || (holding && (!holdAt || el.contains(holdAt))))) {
      if (!stuck && !meant() && el.scrollTop < lastTop - 2) putBack();
      return;
    }
    ours = true;
    el.scrollTop = el.scrollHeight;
    last = gap();
    lastTop = el.scrollTop;
  };
  const onScroll = () => {
    rekey();
    const d = gap();
    if (pinned() && d > 4) {
      ours = true;
      el.scrollTop = el.scrollHeight;
      last = gap();
      lastTop = el.scrollTop;
      return;
    }
    if (el.scrollTop < lastTop - 2 && !meant()) {
      putBack();
      return;
    }
    lastTop = el.scrollTop;
    if (ours) ours = false;
    else if (d <= 4) set(true);
    else if (d > last + 1) set(false);
    last = d;
    note();
  };
  const onWheel = (e: WheelEvent) => {
    intent(500);
    if (e.deltaY < 0) (pinUntil = 0), set(false);
  };
  let touchY = 0;
  const onTouchStart = (e: TouchEvent) => (intent(1500), (touchY = e.touches[0]?.clientY ?? 0));
  const onTouchMove = (e: TouchEvent) => (intent(1500), (e.touches[0]?.clientY ?? 0) > touchY && ((pinUntil = 0), set(false)));
  const onKey = (e: KeyboardEvent) => {
    intent(1000);
    if (["PageUp", "Home", "ArrowUp"].includes(e.key) && !(e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) (pinUntil = 0), set(false);
  };
  const onWinKey = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && (e.key === "f" || e.key === "g")) intent(3000);
  };
  let bar = false;
  const onOver = (e: PointerEvent) => (overFrame = (e.target as Element)?.tagName === "IFRAME");
  const onLeave = () => (overFrame = false);
  const onDown = (e: PointerEvent) => {
    dragging = true;
    bar = e.target === el;
  };
  const onUp = () => {
    if (dragging && bar) intent(400);
    dragging = bar = false;
  };
  const onSent = () => {
    pinUntil = Date.now() + 2500;
    set(true);
    ours = true;
    el.scrollTop = el.scrollHeight;
    last = gap();
    lastTop = el.scrollTop;
    note();
  };
  el.addEventListener("sent", onSent);
  el.addEventListener("pointerdown", onDown, { passive: true });
  el.addEventListener("pointerover", onOver, { passive: true });
  el.addEventListener("pointerleave", onLeave, { passive: true });
  window.addEventListener("pointerup", onUp, { passive: true });
  window.addEventListener("keydown", onWinKey, { capture: true, passive: true } as AddEventListenerOptions);
  const ro = new ResizeObserver(follow);
  ro.observe(el);
  const watch = () => {
    for (const c of el.children) ro.observe(c);
  };
  watch();
  if (k && vs.spot(k)) resume();
  const mo = new MutationObserver(() => (rekey(), watch(), follow()));
  mo.observe(el, { childList: true, subtree: true, characterData: true });
  el.addEventListener("scroll", onScroll, { passive: true });
  el.addEventListener("wheel", onWheel, { passive: true });
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: true });
  el.addEventListener("keydown", onKey);
  return () => {
    mo.disconnect();
    ro.disconnect();
    el.removeEventListener("scroll", onScroll);
    el.removeEventListener("wheel", onWheel);
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("keydown", onKey);
    el.removeEventListener("sent", onSent);
    el.removeEventListener("pointerdown", onDown);
    el.removeEventListener("pointerover", onOver);
    el.removeEventListener("pointerleave", onLeave);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("keydown", onWinKey, { capture: true } as EventListenerOptions);
    cancelAnimationFrame(mend);
  };
}
