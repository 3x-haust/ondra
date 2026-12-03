import type { Block } from "../state/types";

export function liveKey(v: unknown): string | undefined {
  if (typeof v !== "string" && typeof v !== "number") return undefined;
  const k = String(v).trim().slice(0, 60);
  return k || undefined;
}

export const liveKeys = (blocks: readonly unknown[]): Set<string> =>
  new Set(blocks.map((b) => liveKey((b as Block | undefined)?.live)).filter((k): k is string => !!k));
