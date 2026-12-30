export type Act = "idle" | "walk" | "sit" | "sleep" | "fall" | "drag" | "happy" | "alert" | "sad" | "work" | "climb" | "cling" | "poke" | "play" | "greet";
export const ACTS: Act[] = ["idle", "walk", "sit", "sleep", "fall", "drag", "happy", "alert", "sad", "work", "climb", "cling", "poke", "play", "greet"];

const FALLBACK: Record<Act, Act[]> = {
  idle: [],
  walk: ["idle"],
  sit: ["idle"],
  sleep: ["sit", "idle"],
  fall: ["drag", "idle"],
  drag: ["fall", "idle"],
  happy: ["idle"],
  alert: ["happy", "idle"],
  sad: ["sit", "idle"],
  work: ["sit", "idle"],
  climb: ["walk", "idle"],
  cling: ["idle"],
  poke: ["happy", "idle"],
  play: ["idle"],
  greet: ["happy", "idle"],
};

export function pictureFor(actions: Partial<Record<Act, string>>, act: Act): string | undefined {
  for (const a of [act, ...FALLBACK[act]]) if (actions[a]) return actions[a];
  return actions.idle ?? Object.values(actions)[0];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Ledge {
  id: number;
  x0: number;
  x1: number;
  y: number;
  floor?: boolean;
}
export type Win = Box & { id: number };
export interface Wall {
  id: number;
  x: number;
  y0: number;
  y1: number;
  side: 1 | -1;
}
export interface World {
  ledges: Ledge[];
  walls: Wall[];
}

const MIN_LEDGE = 60;
const TOP_MARGIN = 40;

function cut(segs: [number, number][], b0: number, b1: number): [number, number][] {
  const out: [number, number][] = [];
  for (const [a0, a1] of segs) {
    if (b1 <= a0 || b0 >= a1) out.push([a0, a1]);
    else {
      if (b0 > a0) out.push([a0, b0]);
      if (b1 < a1) out.push([b1, a1]);
    }
  }
  return out;
}

export function ledgesOf(work: Box, wins: Win[]): Ledge[] {
  const out: Ledge[] = [{ id: -1, x0: work.x, x1: work.x + work.w, y: work.y + work.h, floor: true }];
  wins.forEach((w, i) => {
    const y = w.y;
    if (y < work.y + TOP_MARGIN || y >= work.y + work.h - 8) return;
    let segs: [number, number][] = [[Math.max(w.x, work.x), Math.min(w.x + w.w, work.x + work.w)]];
    for (const f of wins.slice(0, i)) if (f.y <= y - 1 && f.y + f.h >= y - 1) segs = cut(segs, f.x, f.x + f.w);
    segs.filter(([a, b]) => b - a >= MIN_LEDGE).forEach(([a, b], k) => out.push({ id: w.id * 16 + k, x0: a, x1: b, y }));
  });
  return out;
}

export function wallsOf(work: Box, wins: Win[]): Wall[] {
  const out: Wall[] = [
    { id: -2, x: work.x, y0: work.y, y1: work.y + work.h, side: -1 },
    { id: -3, x: work.x + work.w, y0: work.y, y1: work.y + work.h, side: 1 },
  ];
  wins.forEach((w, i) => {
    const sides: [number, 1 | -1][] = [
      [w.x, 1],
      [w.x + w.w, -1],
    ];
    sides.forEach(([x, side], k) => {
      if (x <= work.x + 4 || x >= work.x + work.w - 4) return;
      let segs: [number, number][] = [[Math.max(w.y, work.y + TOP_MARGIN), Math.min(w.y + w.h, work.y + work.h)]];
      for (const f of wins.slice(0, i)) if (f.x <= x + side * -2 && f.x + f.w >= x + side * -2) segs = cut(segs, f.y, f.y + f.h);
      segs.filter(([a, b]) => b - a >= MIN_LEDGE).forEach(([a, b], j) => out.push({ id: w.id * 16 + k * 8 + j, x, y0: a, y1: b, side }));
    });
  });
  return out;
}

export const worldOf = (work: Box, wins: Win[]): World => ({ ledges: ledgesOf(work, wins), walls: wallsOf(work, wins) });

export function groundUnder(ledges: Ledge[], x: number, y: number, slack = 2): Ledge {
  let best: Ledge | undefined;
  for (const l of ledges) if (x >= l.x0 && x <= l.x1 && l.y >= y - slack && (!best || l.y < best.y)) best = l;
  return best ?? ledges.find((l) => l.floor) ?? ledges[0];
}

export interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  act: Act;
  dir: 1 | -1;
  wall?: number;
  until: number;
  on?: number;
  stirred: number;
}

const GRAVITY = 2200;
export const WALK = 46;
const CLIMB = 34;
const CLIMB_CHANCE = 0.5;
const STICK_SPEED = 250;
const HOP_VY = 800;
const HOP_VX = 150;
export const BORED_MS = 150_000;

type Rand = () => number;
const between = (r: Rand, a: number, b: number) => a + (b - a) * r();

export function nextAct(b: Body, now: number, r: Rand, busy: boolean): { act: Act; ms: number; dir?: 1 | -1 } {
  const bored = now - b.stirred > BORED_MS;
  if (b.act === "sleep" && bored) return { act: "sleep", ms: between(r, 20_000, 40_000) };
  const roll = r();
  if (bored && roll < 0.35) return { act: "sleep", ms: between(r, 30_000, 90_000) };
  if (busy && roll < 0.25) return { act: "work", ms: between(r, 6_000, 14_000) };
  if (roll < 0.55) return { act: "walk", ms: between(r, 2_500, 8_000), dir: r() < 0.5 ? -1 : 1 };
  if (roll < 0.72) return { act: "sit", ms: between(r, 4_000, 10_000) };
  if (!busy && roll < 0.84) return { act: "play", ms: between(r, 2_500, 5_000) };
  return { act: "idle", ms: between(r, 1_500, 5_000) };
}

const STILL: Act[] = ["idle", "sit", "sleep", "happy", "alert", "sad", "work", "poke", "play", "greet"];

interface StepOpts {
  busy?: boolean;
  hold?: Act;
  size?: { w: number; h: number };
  others?: Other[];
}

export function step(b: Body, world: World, work: Box, dt: number, now: number, r: Rand, o: StepOpts = {}): Body {
  const n: Body = { ...b };
  const W = o.size?.w ?? 70, H = o.size?.h ?? 88;
  const half = W / 2;
  const minX = work.x + half, maxX = work.x + work.w - half;
  if (n.act === "drag") return n;
  if (n.wall !== undefined) return onWall(n, world, dt, now, r, o, W, H);
  if (n.act === "fall") {
    const y0 = n.y;
    n.vy += GRAVITY * dt;
    const nx = n.x + n.vx * dt;
    if ((nx < minX || nx > maxX) && Math.abs(n.vx) >= STICK_SPEED) {
      const w = world.walls.find((x) => x.id === (nx < minX ? -2 : -3));
      if (w) {
        const y = Math.min(w.y1 - H / 2, Math.max(w.y0 + H / 2, n.y - H / 2));
        return { ...n, wall: w.id, x: w.x, y, vx: 0, vy: 0, act: "cling", dir: -1, on: undefined, until: now + between(r, 1_500, 4_000) };
      }
    }
    n.x = Math.min(maxX, Math.max(minX, nx));
    n.y += n.vy * dt;
    const g = groundUnder(world.ledges, n.x, y0);
    if (n.y >= g.y) {
      n.y = g.y;
      n.vy = 0;
      n.vx = 0;
      n.on = g.id;
      n.act = o.hold ?? "idle";
      n.until = now + 600;
    }
    return n;
  }
  const on = world.ledges.find((l) => l.id === n.on);
  if (!on || n.x < on.x0 - 2 || n.x > on.x1 + 2 || Math.abs(on.y - n.y) > 40) {
    return { ...n, act: "fall", vy: 0, vx: 0, on: undefined };
  }
  n.y = on.y;
  if (o.hold && n.act !== o.hold) return { ...n, act: o.hold, until: now + 4_000 };
  if (n.act === "walk") {
    const before = n.x + n.dir * half;
    n.x += n.dir * WALK * dt;
    const front = n.x + n.dir * half;
    const w = world.walls.find((x) => x.side === n.dir && (before - x.x) * (front - x.x) <= 0 && x.y1 >= on.y - 6 && x.y0 <= on.y - 60);
    if (w && r() < CLIMB_CHANCE) {
      return { ...n, wall: w.id, x: w.x, y: Math.min(on.y, w.y1) - H / 2 - 1, act: "climb", dir: -1, on: undefined, until: now + between(r, 3_000, 9_000) };
    }
    if (n.x <= minX || n.x >= maxX) {
      n.x = Math.min(maxX, Math.max(minX, n.x));
      n.dir = n.x <= minX ? 1 : -1;
    } else if (!on.floor && (n.x <= on.x0 + 4 || n.x >= on.x1 - 4)) {
      if (r() < 0.3) return { ...n, act: "fall", vx: n.dir * WALK, vy: -120, on: undefined };
      n.dir = n.x <= on.x0 + 4 ? 1 : -1;
      n.x = Math.min(on.x1 - 5, Math.max(on.x0 + 5, n.x));
    }
  }
  if (now >= n.until && (STILL.includes(n.act) || n.act === "walk")) {
    if (o.hold) return { ...n, act: o.hold, until: now + 4_000 };
    const next = (o.others?.length && joinIn(n, o.others, r, W)) || nextAct(n, now, r, !!o.busy);
    n.act = next.act;
    n.until = now + next.ms;
    if (next.dir) n.dir = next.dir;
  }
  return n;
}

export const wallMiddle = (w: Wall, y: number, W: number) => ({ x: w.x - w.side * (W / 2), y });

function onWall(n: Body, world: World, dt: number, now: number, r: Rand, o: StepOpts, W: number, H: number): Body {
  const half = H / 2;
  const w = world.walls.find((x) => x.id === n.wall);
  const off = (vx = 0): Body => {
    const m = w ? wallMiddle(w, n.y, W) : { x: n.x, y: n.y };
    return { ...n, wall: undefined, act: "fall", x: m.x, y: m.y + H / 2, vx, vy: 0, on: undefined, dir: vx < 0 ? -1 : vx > 0 ? 1 : n.dir };
  };
  if (!w || Math.abs(w.x - n.x) > 40 || n.y < w.y0 - 40 || n.y > w.y1 + 40) return off();
  n.x = w.x;
  if (o.hold || (n.act !== "climb" && n.act !== "cling")) return off(-w.side * 60);
  if (n.act === "climb") {
    n.y += n.dir * CLIMB * dt;
    if (n.y - half <= w.y0) {
      const tx = w.x + w.side * (W / 2 + 2);
      const top = world.ledges.find((l) => !l.floor && Math.abs(l.y - w.y0) <= 3 && tx >= l.x0 && tx <= l.x1);
      if (top) {
        const m = wallMiddle(w, n.y, W);
        return { ...n, wall: undefined, act: "fall", x: m.x, y: m.y + H / 2, vx: w.side * HOP_VX, vy: -HOP_VY, on: undefined, dir: w.side };
      }
      n.y = w.y0 + half;
      n.dir = 1;
      n.act = "cling";
      n.until = now + between(r, 1_500, 4_000);
    } else if (n.y + half >= w.y1) {
      return off(-w.side * 30);
    }
  }
  if (now >= n.until) {
    const roll = r();
    if (roll < 0.15) return off(-w.side * 80);
    if (roll < 0.45) {
      n.act = "cling";
      n.until = now + between(r, 2_000, 6_000);
    } else {
      n.act = "climb";
      n.dir = r() < 0.6 ? -1 : 1;
      n.until = now + between(r, 2_000, 7_000);
    }
  }
  return n;
}

export function release(b: Body, vx: number, vy: number): Body {
  const cap = (v: number, m: number) => Math.max(-m, Math.min(m, v));
  return { ...b, act: "fall", vx: cap(vx, 900), vy: cap(vy, 900), on: undefined, wall: undefined, dir: vx < -20 ? -1 : vx > 20 ? 1 : b.dir };
}

type WordKind = "done" | "waiting" | "failed";
export interface Word {
  kind: WordKind;
  taskId: string;
  title: string;
  at: number;
  ask?: { decisionId: string; question: string; options: { id: string; label: string; primary?: boolean }[] };
}
export const WORD_MS = 12_000;

export function hear(words: Word[], w: Word | { kind: "clear"; taskId: string }): Word[] {
  const rest = words.filter((x) => x.taskId !== w.taskId);
  return w.kind === "clear" ? rest : [...rest, w].slice(-6);
}
export function shown(words: Word[], now: number): Word | undefined {
  const ask = words.filter((w) => w.kind === "waiting");
  if (ask.length) return ask[ask.length - 1];
  return [...words].reverse().find((w) => now - w.at < WORD_MS);
}
export const actFor = (k: WordKind): Act => (k === "done" ? "happy" : k === "waiting" ? "alert" : "sad");

export interface Other {
  i: number;
  x: number;
  y: number;
  act: Act;
  dir: 1 | -1;
  wall?: number;
}
const MEET_NEAR = 150;
export const MEET_AGAIN_MS = 60_000;
const GREET_MS = 2_200;
const FREE: Act[] = ["idle", "walk", "sit", "play"];

const sameGround = (b: Body, o: Other) => o.wall === undefined && Math.abs(o.y - b.y) < 6;

export function meet(b: Body, others: Other[], now: number, met: Map<number, number>, W = 70): Body {
  if (b.wall !== undefined || b.on === undefined) return b;
  const landed = others.find((o) => o.act === "fall" && Math.abs(o.x - b.x) < W * 0.8 && b.y - o.y < 90 && b.y - o.y > -10);
  if (landed && b.act !== "poke" && b.act !== "sleep" && (FREE.includes(b.act) || b.act === "greet"))
    return { ...b, act: "poke", until: now + 1_400, dir: landed.x < b.x ? -1 : 1, stirred: now };
  if (!FREE.includes(b.act)) return b;
  const near = others.filter((o) => sameGround(b, o) && Math.abs(o.x - b.x) < MEET_NEAR).sort((p, q) => Math.abs(p.x - b.x) - Math.abs(q.x - b.x));
  const o = near[0];
  if (o && o.act !== "sleep" && now - (met.get(o.i) ?? -Infinity) > MEET_AGAIN_MS) {
    met.set(o.i, now);
    return { ...b, act: "greet", until: now + GREET_MS, dir: o.x < b.x ? -1 : 1, stirred: now };
  }
  if (b.act === "walk" && o && Math.abs(o.x - b.x) < W * 0.9 && Math.sign(o.x - b.x) === b.dir) return { ...b, dir: b.dir === 1 ? -1 : 1 };
  return b;
}

export function joinIn(b: Body, others: Other[], r: Rand, W = 70): { act: Act; ms: number; dir?: 1 | -1 } | undefined {
  if (b.wall !== undefined || b.on === undefined) return;
  const roll = r();
  const sleeper = others.find((o) => sameGround(b, o) && o.act === "sleep" && Math.abs(o.x - b.x) < 300);
  if (sleeper && roll < 0.3) {
    if (Math.abs(sleeper.x - b.x) < W * 1.3) return { act: "sleep", ms: between(r, 20_000, 50_000), dir: sleeper.x < b.x ? -1 : 1 };
    return { act: "walk", ms: (Math.abs(sleeper.x - b.x) - W) / WALK * 1000, dir: sleeper.x < b.x ? -1 : 1 };
  }
  const walker = others.find((o) => sameGround(b, o) && o.act === "walk" && Math.abs(o.x - b.x) < 400);
  if (walker && roll < 0.35) return { act: "walk", ms: between(r, 3_000, 7_000), dir: walker.dir };
  return;
}

export interface Carry {
  x: number;
  y: number;
  from: { x: number; y: number };
  at: number;
  ms: number;
  pose: Act;
  pressed: number;
  until: number;
}
export const CARRY_MS = 6_000;
const PRESS_MS = 220;
const TYPING = ["type", "set-value"];
const CURSOR_TAIL = { x: 9, y: 17 };
const PAW_X = 0.36;

export function carry(c: Carry | undefined, b: Body, h: { x?: number; y?: number; ms?: number; press?: boolean; kind?: string }, now: number): Carry | undefined {
  const pose: Act | undefined = h.kind === undefined ? undefined : TYPING.includes(h.kind) ? "work" : "greet";
  const moves = typeof h.x === "number" && typeof h.y === "number";
  if (!c && !moves) return undefined;
  const base: Carry = c ?? { x: 0, y: 0, from: b, at: now, ms: 0, pose: "greet", pressed: 0, until: 0 };
  const next: Carry = { ...base, pose: pose ?? base.pose, until: now + CARRY_MS };
  if (h.press) next.pressed = now + (h.ms ?? 0);
  if (!moves || (c && c.x === h.x && c.y === h.y)) return next;
  const far = Math.hypot(h.x! - b.x, h.y! - b.y);
  return { ...next, x: h.x!, y: h.y!, from: { x: b.x, y: b.y }, at: now, ms: c ? Math.max(120, h.ms ?? 0) : Math.min(420, 160 + far * 0.25) };
}

export function carried(b: Body, c: Carry, work: Box, now: number, size: { w: number; h: number; top?: number; paw?: { x: number; y: number } }): Body {
  const hand = c.pose === "work" ? undefined : size.paw;
  const paw = size.w * (hand?.x ?? PAW_X);
  const tail = { x: c.x + CURSOR_TAIL.x, y: c.y + CURSOR_TAIL.y };
  const dir: 1 | -1 = tail.x + paw + size.w / 2 > work.x + work.w ? 1 : -1;
  const x = Math.min(work.x + work.w - size.w / 2, Math.max(work.x + size.w / 2, tail.x - dir * paw));
  const y = Math.min(work.y + work.h, tail.y + size.h - (hand ? size.h * hand.y : (size.top ?? 0)));
  const p = c.ms > 0 ? Math.min(1, Math.max(0, (now - c.at) / c.ms)) : 1;
  const ease = 1 - (1 - p) ** 3;
  const hop = Math.sin(Math.PI * p) * Math.min(60, Math.hypot(x - c.from.x, y - c.from.y) * 0.18);
  const tap = c.pressed && now >= c.pressed && now < c.pressed + PRESS_MS ? Math.sin((Math.PI * (now - c.pressed)) / PRESS_MS) * 7 : 0;
  return { ...b, x: c.from.x + (x - c.from.x) * ease, y: c.from.y + (y - c.from.y) * ease - hop + tap, vx: 0, vy: 0, dir, act: p < 1 ? "greet" : c.pose, wall: undefined, on: undefined, stirred: now };
}

export const letGo = (b: Body, done: boolean, now: number): Body => ({ ...b, act: "fall", vx: 0, vy: done ? -260 : 0, on: undefined, wall: undefined, stirred: now });
