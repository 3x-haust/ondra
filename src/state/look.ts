export interface Look { name?: string; icon?: string; emoji?: string; hue?: number; colors?: { h: number; c: number }[]; grain?: number; theme?: number }
export type LookPatch = { [K in keyof Look]?: Look[K] | null };

export const lookOf = (x: Look | undefined): Look => ({ name: x?.name, icon: x?.icon, emoji: x?.emoji, hue: x?.hue, colors: x?.colors?.map((c) => ({ ...c })), grain: x?.grain, theme: x?.theme });

const between = (v: unknown, lo: number, hi: number) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const short = (v: unknown, max: number) => typeof v === "string" && !!v.trim() && v.length <= max;
const CHECKS: Record<keyof Look, (v: unknown) => boolean> = {
  name: (v) => short(v, 40),
  icon: (v) => short(v, 40),
  emoji: (v) => short(v, 32),
  hue: (v) => Number.isInteger(v) && between(v, 0, 11),
  colors: (v) => Array.isArray(v) && v.length > 0 && v.length <= 8 && v.every((c) => between(c?.h, 0, 360) && between(c?.c, 0, 0.4)),
  grain: (v) => between(v, 0, 100),
  theme: (v) => between(v, 0, 100),
};

export function checkedLook(v: unknown): Look | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    const ok = Object.prototype.hasOwnProperty.call(CHECKS, k) ? CHECKS[k as keyof Look] : undefined;
    if (!ok || (x === null ? k === "name" : !ok(x))) return undefined;
    out[k] = x === null ? undefined : k === "name" ? (x as string).trim() : k === "colors" ? (x as { h: number; c: number }[]).map((c) => ({ h: c.h, c: c.c })) : x;
  }
  return out as Look;
}

export const sentLook = (p: Look): LookPatch => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v ?? null]));
