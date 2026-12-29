import { createSignal, onCleanup } from "solid-js";
import { ignoredKey, noModifiers } from "../lib/shortcuts";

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
