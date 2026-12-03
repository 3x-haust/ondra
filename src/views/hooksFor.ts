import type { Hook } from "./Hooks";

export const hooksFor = (list: Hook[], space: string, own: string[]) => list.filter((h) => !h.space || h.space === space || !own.includes(h.space));
