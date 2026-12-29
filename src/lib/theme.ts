const mq = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : undefined;
const root = () => document.documentElement;
let chosen = "system";

const apply = () => void (root().dataset.theme = chosen === "system" ? (mq?.matches ? "dark" : "light") : chosen);

export function setTheme(theme: string) {
  chosen = theme;
  apply();
}

export const isDark = () => root().dataset.theme === "dark";

if (typeof document !== "undefined") {
  apply();
  mq?.addEventListener("change", apply);
}
