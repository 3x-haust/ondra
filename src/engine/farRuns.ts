import { uid } from "../state/store";
import { askApp } from "../state/shelf";

export interface RunNow {
  said: Record<string, unknown>;
  end?: { ok?: unknown; error?: string };
  gone?: boolean;
}
interface Run extends RunNow { seen: number; stop?: () => void }
const runs = new Map<string, Run>();
const FORGET = 15 * 60_000;
const wordOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sweep() {
  for (const [id, r] of runs) if (Date.now() - r.seen > FORGET) (r.end || r.stop?.(), runs.delete(id));
}

export function beginRun(work: (say: (o: Record<string, unknown>) => void, onStop: (fn: () => void) => void) => Promise<unknown>): { run: string } {
  sweep();
  const id = uid("run");
  const r: Run = { said: {}, seen: Date.now() };
  runs.set(id, r);
  void work((o) => (r.said = { ...r.said, ...o }), (fn) => (r.stop = fn)).then(
    (ok) => (r.end = { ok: ok ?? null }),
    (e) => (r.end = { error: wordOf(e) }),
  );
  return { run: id };
}

export function runNow(id: string): RunNow {
  const r = runs.get(id);
  if (!r) return { said: {}, gone: true };
  r.seen = Date.now();
  if (r.end) runs.delete(id);
  return { said: r.said, ...(r.end ? { end: r.end } : {}) };
}

export function stopRun(id: string) {
  const r = runs.get(id);
  runs.delete(id);
  if (!r?.end) r?.stop?.();
}

const LOST = 3 * 60_000;
export async function followRun<T>(host: string, run: string, hear?: (said: Record<string, unknown>) => void, o: { every?: number; left?: () => boolean } = {}): Promise<T> {
  let ok = Date.now();
  for (;;) {
    await new Promise((f) => setTimeout(f, o.every ?? 800));
    if (o.left?.()) {
      void askApp(host, "runStop", [run]).catch(() => {});
      throw new Error("cancelled");
    }
    let now: RunNow;
    try {
      now = await askApp<RunNow>(host, "run", [run], 15_000);
    } catch (e) {
      if (Date.now() - ok > LOST) throw e;
      continue;
    }
    ok = Date.now();
    if (now.gone) throw new Error("cancelled");
    hear?.(now.said);
    if (now.end?.error !== undefined) throw new Error(now.end.error);
    if (now.end) return now.end.ok as T;
  }
}
