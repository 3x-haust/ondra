import type { Lang } from "../i18n";

export type DictateError = "mic-denied" | "speech-denied" | "no-mic" | "unavailable" | "no-on-device" | "no-model" | "failed";
const ERRORS: DictateError[] = ["mic-denied", "speech-denied", "no-mic", "unavailable", "no-on-device", "no-model", "failed"];

type DictateEvent =
  | { kind: "download"; progress: number }
  | { kind: "ready" }
  | { kind: "level"; level: number }
  | { kind: "partial"; text: string }
  | { kind: "limit" }
  | { kind: "final"; text: string }
  | { kind: "error"; code: DictateError; detail?: string }
  | { kind: "end" };

export function readDictate(ev: Record<string, unknown>, run: number): DictateEvent | null {
  if (!run || ev.id !== run) return null;
  if (typeof ev.error === "string") {
    const code = (ERRORS as string[]).includes(ev.error) ? (ev.error as DictateError) : "failed";
    return { kind: "error", code, ...(typeof ev.detail === "string" ? { detail: ev.detail } : {}) };
  }
  if (typeof ev.final === "string") return { kind: "final", text: ev.final };
  if (typeof ev.partial === "string") return { kind: "partial", text: ev.partial };
  if (typeof ev.level === "number" && Number.isFinite(ev.level)) return { kind: "level", level: Math.min(1, Math.max(0, ev.level)) };
  if (typeof ev.download === "number" && Number.isFinite(ev.download)) return { kind: "download", progress: Math.min(1, Math.max(0, ev.download)) };
  if (ev.ready === true) return { kind: "ready" };
  if (ev.limit === true) return { kind: "limit" };
  if (ev.end === true) return { kind: "end" };
  return null;
}

export const dictateLang = (lang: Lang) => (lang === "en" ? "en-US" : "ko-KR");

export const smoothLevel = (shown: number, heard: number) => shown + (heard - shown) * (heard > shown ? 0.8 : 0.3);

export const pushLevel = (bars: number[], level: number, still = false) => (still ? bars.map(() => level) : [...bars.slice(1), level]);

export const clock = (seconds: number) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export function insertWords(value: string, start: number, end: number, words: string) {
  const w = words.trim();
  const before = value.slice(0, start);
  const after = value.slice(end);
  if (!w) return { value, caret: end };
  const lead = before && !/[\s([{"'“‘]$/.test(before) && !/^[.,!?;:)\]}…]/.test(w) ? " " : "";
  const trail = after && !/^[\s.,!?;:)\]}…]/.test(after) ? " " : "";
  const head = `${before}${lead}${w}`;
  return { value: `${head}${trail}${after}`, caret: head.length };
}
