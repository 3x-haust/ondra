import type { Task } from "../state/types";

export type Corner = "tl" | "tr" | "bl" | "br";
const CORNERS: Corner[] = ["tl", "tr", "bl", "br"];

export function pipJob(tasks: Task[], closed: ReadonlySet<string>, viewing?: string): Task | undefined {
  const here = viewing ? tasks.find((t) => t.id === viewing) : undefined;
  return here && !!here.browser && here.status === "running" && !closed.has(here.id) ? here : undefined;
}

export function nearestCorner(x: number, y: number, w: number, h: number): Corner {
  return `${y < h / 2 ? "t" : "b"}${x < w / 2 ? "l" : "r"}` as Corner;
}

export const PIP_W = 320;
const EDGE = { top: 60, bottom: 16, side: 16 };
export interface Around { left: number; input?: { left: number; right: number; top: number } }

export function cornerSpot(c: Corner, w: number, h: number, pw: number, ph: number, around: Around = { left: 0 }): { x: number; y: number } {
  const right = Math.max(EDGE.side, w - EDGE.side - pw);
  const x = c.endsWith("l") ? Math.min(right, around.left + EDGE.side) : right;
  const box = around.input;
  const over = box && x < box.right && x + pw > box.left;
  const floor = over ? box.top - EDGE.bottom : h - EDGE.bottom;
  return { x, y: c.startsWith("t") ? EDGE.top : Math.max(EDGE.top, floor - ph) };
}

export function projectRelease(at: { x: number; y: number }, v: { x: number; y: number }): { x: number; y: number } {
  const carry = 180;
  return { x: at.x + v.x * carry, y: at.y + v.y * carry };
}

export const cornerOf = (v: unknown): Corner => (CORNERS.includes(v as Corner) ? (v as Corner) : "br");
