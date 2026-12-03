import { state } from "../state/store";

export type Lang = "ko" | "en";

const files = import.meta.glob<{ default: Record<string, string> }>("./en/*.ts", { eager: true });
const en: Record<string, string> = Object.assign({}, ...Object.values(files).map((m) => m.default));

function system(): Lang {
  if (typeof window === "undefined") return "ko";
  return (navigator.languages?.[0] ?? navigator.language ?? "ko").toLowerCase().startsWith("ko") ? "ko" : "en";
}

let forced: Lang | undefined;

export const lang = (): Lang => {
  if (forced) return forced;
  const l = state.settings?.language ?? "system";
  return l === "system" ? system() : l;
};

export function inLang<T>(l: Lang, make: () => T): T {
  const was = forced;
  forced = l;
  try {
    return make();
  } finally {
    forced = was;
  }
}

export const langName = (): string => (lang() === "en" ? "English" : "Korean");

export const memorySentence = (): string => (lang() === "en" ? "one short plain English sentence" : "one short plain Korean sentence ending in ~요");

export function t(ko: string, vars?: Record<string, string | number>): string {
  const bar = ko.indexOf("|");
  const base = bar < 0 ? ko : ko.slice(0, bar);
  let s = lang() === "en" ? (en[ko] ?? en[base] ?? base) : base;
  if (s.includes("|") && vars && typeof vars.n === "number") {
    const [one, other] = s.split("|");
    s = vars.n === 1 ? one : (other ?? one);
  }
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

export const missing = (keys: string[]) => keys.filter((k) => !(k in en));
