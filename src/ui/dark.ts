import { createSignal, onCleanup, onMount } from "solid-js";
import { isDark } from "../lib/theme";

export function useDark() {
  const [dark, setDark] = createSignal(isDark());
  onMount(() => {
    const seen = new MutationObserver(() => setDark(isDark()));
    seen.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    onCleanup(() => seen.disconnect());
  });
  return dark;
}
