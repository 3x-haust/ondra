import type { AppState, Entry, Permission, Shell, Task, ToolCall } from "./types";

export function packTask(t: Task): Task {
  const cmd = new Map<string, string>();
  let entries: Entry[] | undefined;
  for (let i = 0; i < t.entries.length; i++) {
    const e = t.entries[i];
    if (e.kind !== "tool") continue;
    if (e.tool.shellId) cmd.set(e.tool.shellId, e.tool.detail ?? e.tool.target);
    if (e.tool.detail !== undefined && e.tool.detail === e.tool.target) {
      entries ??= t.entries.slice();
      const { detail: _, ...tool } = e.tool;
      entries[i] = { ...e, tool };
    }
  }
  let shells: Shell[] | undefined;
  for (let i = 0; i < t.shells.length; i++) {
    const s = t.shells[i];
    if (s.endedAt && s.command !== undefined && cmd.get(s.id) === s.command) {
      shells ??= t.shells.slice();
      const { command: _, ...rest } = s;
      shells[i] = rest as Shell;
    }
  }
  return entries || shells ? { ...t, entries: entries ?? t.entries, shells: shells ?? t.shells } : t;
}

export const permissionOf = (p: unknown): Permission | undefined => (p === "edits" ? "auto" : p === "ask" || p === "auto" || p === "full" ? p : undefined);

export function unpackTask(t: Task): Task {
  if (t.permission) t.permission = permissionOf(t.permission);
  t.entries ??= [];
  t.shells ??= [];
  const cmd = new Map<string, string>();
  for (const e of t.entries) {
    if (e.kind !== "tool" || !e.tool) continue;
    const tool = e.tool as ToolCall;
    if (tool.detail === undefined && typeof tool.target === "string") tool.detail = tool.target;
    if (tool.shellId) cmd.set(tool.shellId, tool.detail ?? tool.target);
  }
  for (const s of t.shells) if (s.command === undefined) s.command = cmd.get(s.id) ?? "";
  return t;
}

type Slot = string;
const slotsOf = (tasks: readonly Task[]): Slot[] => {
  const seen = new Map<string, number>();
  return tasks.map((t) => {
    const n = seen.get(t.id) ?? 0;
    seen.set(t.id, n + 1);
    return n ? `${t.id}#${n}` : t.id;
  });
};

export interface Parts {
  names: string[];
  fields: Record<string, string>;
  order: Slot[];
  tasks: Record<Slot, string>;
}

export class Saver {
  private json = new Map<Slot, string>();
  private dirty = new Set<string>();
  private fieldJson = new Map<string, string>();
  private dirtyFields = new Set<string>();
  private all = true;
  private sent = new Set<Slot>();
  private sentFields = new Set<string>();
  private turn = 0;
  private fieldTurn = 0;
  private readonly sweep: number;
  constructor(sweep = 8) {
    this.sweep = sweep;
  }

  mark(args: readonly unknown[], s: AppState) {
    if (this.all) return;
    if (args[0] !== "tasks") {
      if (typeof args[0] !== "string") this.all = true;
      else this.dirtyFields.add(args[0]);
      return;
    }
    const sel = args[1];
    if (args.length < 3) return void (this.all = true);
    const tasks = s.tasks ?? [];
    if (typeof sel === "function") {
      tasks.forEach((t, i) => (sel as (t: Task, i: number) => boolean)(t, i) && this.dirty.add(t.id));
    } else if (typeof sel === "number") {
      if (tasks[sel]) this.dirty.add(tasks[sel].id);
    } else if (Array.isArray(sel)) {
      for (const i of sel) if (tasks[i]) this.dirty.add(tasks[i].id);
    } else this.all = true;
  }

  reset() {
    this.sent.clear();
    this.sentFields.clear();
  }

  build(s: AppState): Parts {
    const { tasks: list = [], ...rest } = s;
    const order = slotsOf(list);
    const live = new Set<Slot>();
    const n = Math.max(1, list.length);
    for (let k = 0; k < Math.min(this.sweep, list.length); k++) live.add(order[(this.turn + k) % n]);
    this.turn = (this.turn + this.sweep) % n;
    const tasks: Record<Slot, string> = {};
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      const slot = order[i];
      const old = this.json.get(slot);
      const again = this.all || old === undefined || this.dirty.has(t.id) || t.status === "running" || t.status === "waiting" || live.has(slot);
      const text = again ? JSON.stringify(packTask(t)) : old!;
      if (text !== old) this.json.set(slot, text);
      if (text !== old || !this.sent.has(slot)) tasks[slot] = text;
    }
    if (this.json.size > order.length) {
      const keep = new Set(order);
      for (const k of this.json.keys()) if (!keep.has(k)) this.json.delete(k);
    }
    const values = rest as Record<string, unknown>;
    const names = Object.keys(values).filter((k) => values[k] !== undefined && typeof values[k] !== "function");
    const swept = names.length ? names[this.fieldTurn++ % names.length] : undefined;
    const fields: Record<string, string> = {};
    for (const k of names) {
      const old = this.fieldJson.get(k);
      const text = this.all || old === undefined || this.dirtyFields.has(k) || k === swept ? JSON.stringify(values[k]) : old;
      if (text !== old) this.fieldJson.set(k, text);
      if (text !== old || !this.sentFields.has(k)) fields[k] = text;
    }
    if (this.fieldJson.size > names.length) for (const k of [...this.fieldJson.keys()]) if (!names.includes(k)) this.fieldJson.delete(k);
    this.all = false;
    this.dirty.clear();
    this.dirtyFields.clear();
    return { names, fields, order, tasks };
  }

  sentAll(p: Pick<Parts, "names" | "order">) {
    this.sent = new Set(p.order);
    this.sentFields = new Set(p.names);
  }

  text(slot: Slot) {
    return this.json.get(slot);
  }
  field(name: string) {
    return this.fieldJson.get(name);
  }
}

export function joinParts(p: Pick<Parts, "names" | "order">, field: (name: string) => string | undefined, text: (slot: Slot) => string | undefined): string {
  const tasks = `"tasks":[${p.order.map((s) => text(s) ?? "null").join(",")}]`;
  const rest = p.names.flatMap((k) => {
    const v = field(k);
    return v === undefined ? [] : [`${JSON.stringify(k)}:${v}`];
  });
  return `{${[tasks, ...rest].join(",")}}`;
}

export function debounce(run: () => void, quiet = 500, max = 2000, clock = () => Date.now()) {
  let first = 0;
  let last = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    timer = undefined;
    const now = clock();
    const wait = Math.min(quiet - (now - last), max - (now - first));
    if (wait > 0) return void (timer = setTimeout(tick, wait));
    first = 0;
    run();
  };
  return {
    poke() {
      last = clock();
      if (!first) first = last;
      timer ??= setTimeout(tick, quiet);
    },
    flush() {
      if (!first) return false;
      clearTimeout(timer);
      timer = undefined;
      first = 0;
      run();
      return true;
    },
    get pending() {
      return first > 0;
    },
  };
}
