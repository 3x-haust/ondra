import { createMemo, createRoot } from "solid-js";
import { agentListed, allTasks, carriedOn, listed } from "./store";
import type { Task } from "./types";

const followers = createRoot(() =>
  createMemo(() => {
    const m = new Map<string, Task[]>();
    for (const x of allTasks()) {
      const up = listed(x) || agentListed(x) ? carriedOn(x) : undefined;
      if (!up) continue;
      const l = m.get(up.id);
      if (l) l.push(x);
      else m.set(up.id, [x]);
    }
    return m;
  }),
);
export function followUps(t: Task): Task[] {
  const by = followers();
  if (!by.has(t.id)) return [];
  const out: Task[] = [];
  const seen = new Set([t.id]);
  let ring = [t.id];
  while (ring.length) {
    const next: string[] = [];
    for (const id of ring)
      for (const x of by.get(id) ?? []) {
        if (seen.has(x.id)) continue;
        seen.add(x.id);
        out.push(x);
        next.push(x.id);
      }
    ring = next;
  }
  return out.sort((a, b) => a.createdAt - b.createdAt);
}
export const lineOf = (t: Task) => [t, ...followUps(t)];
