import { onCleanup } from "solid-js";
import type { Spot, useBrowserStream } from "./browserStream";
import { primaryKey } from "../lib/shortcuts";
import { t } from "../i18n";

export function StreamView(props: { stream: ReturnType<typeof useBrowserStream>; src: string; held?: boolean }) {
  let img!: HTMLImageElement;
  let keys!: HTMLTextAreaElement;
  let down = false;
  let moved: { p: Spot; shift: boolean } | undefined;
  let raf = 0;
  const spot = (e: MouseEvent): Spot => {
    const r = img.getBoundingClientRect();
    const part = (v: number) => Math.min(1, Math.max(0, v));
    return { x: part((e.clientX - r.left) / r.width), y: part((e.clientY - r.top) / r.height) };
  };
  const flush = () => {
    cancelAnimationFrame(raf);
    raf = 0;
    if (moved) props.stream.mouse("mouseMoved", moved.p, { down, shift: moved.shift });
    moved = undefined;
  };
  onCleanup(() => cancelAnimationFrame(raf));
  const press = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const box = img.parentElement!.getBoundingClientRect();
    keys.style.left = `${e.clientX - box.left + img.parentElement!.scrollLeft}px`;
    keys.style.top = `${e.clientY - box.top + img.parentElement!.scrollTop}px`;
    keys.focus({ preventScroll: true });
    try {
      img.setPointerCapture(e.pointerId);
    } catch {
    }
    down = true;
    clicks = e.timeStamp - last.at < 400 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5 ? clicks + 1 : 1;
    last = { at: e.timeStamp, x: e.clientX, y: e.clientY };
    props.stream.mouse("mousePressed", spot(e), { clicks, shift: e.shiftKey });
  };
  let clicks = 1;
  let last = { at: -1000, x: 0, y: 0 };
  const move = (e: PointerEvent) => {
    if (!down && !props.held) return;
    moved = { p: spot(e), shift: e.shiftKey };
    raf ||= requestAnimationFrame(flush);
  };
  const release = (e: PointerEvent) => {
    if (!down) return;
    flush();
    down = false;
    props.stream.mouse("mouseReleased", spot(e), { clicks, shift: e.shiftKey });
  };
  const wheel = (e: WheelEvent) => {
    if (e.ctrlKey) return;
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    props.stream.wheel(spot(e), e.deltaX * k, e.deltaY * k);
  };
  const wheeled = (el: HTMLImageElement) => {
    img = el;
    el.addEventListener("wheel", wheel, { passive: false });
  };
  const grab = (text: Promise<string>) => {
    const plain = text.then((v) => (v ? new Blob([v], { type: "text/plain" }) : Promise.reject(new Error("nothing selected"))));
    void navigator.clipboard.write([new ClipboardItem({ "text/plain": plain })]).catch(() => {});
  };
  const key = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const letter = primaryKey(e) && !e.altKey && !e.shiftKey ? e.code : "";
    if (letter === "KeyC") grab(props.stream.copy());
    else if (letter === "KeyX") grab(props.stream.cut());
    else if (!props.stream.key(e)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  const take = () => {
    const text = keys.value;
    keys.value = "";
    if (text) props.stream.type(text);
  };
  return (
    <>
      <img ref={wheeled} class="click" src={props.src} alt="" onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release} draggable={false} />
      <textarea
        ref={keys}
        class="bkeys"
        aria-label={t("브라우저")}
        autocomplete="off"
        spellcheck={false}
        onKeyDown={key}
        onInput={(e) => !e.isComposing && take()}
        onCompositionEnd={take}
      />
    </>
  );
}
