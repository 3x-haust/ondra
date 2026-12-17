import type { Decision, FrameModel, LiveOptions, LiveSample } from "./computer-live";

function frame(data?: string) {
  if (!data || data.length > 1_400_000) return;
  const raw = Buffer.from(data, "base64");
  if (raw.toString("ascii", 0, 4) !== "RGBX") return;
  const w = raw[4] * 32, h = raw[5] * 32;
  if (!w || !h || w > 512 || h > 512 || raw.length !== 6 + 4 * w * h) return;
  return { w, h, bytes: raw.subarray(6) };
}

function shift(a: Float64Array, b: Float64Array) {
  const n = a.length;
  let energyA = 0, energyB = 0;
  for (let i = 0; i < n - 1; i++) {
    a[i] -= a[i + 1];
    b[i] -= b[i + 1];
    energyA += a[i] ** 2;
    energyB += b[i] ** 2;
  }
  if (!energyA || !energyB) return;
  const limit = Math.floor(n * 0.42);
  const scores: number[] = [];
  let peak = 0, offset = 0;
  for (let d = -limit; d <= limit; d++) {
    let score = 0;
    for (let i = Math.max(0, -d); i < n - 1 - Math.max(0, d); i++) score += a[i] * b[i + d];
    scores.push(score);
    if (score > peak) { peak = score; offset = d; }
  }
  if (peak < Math.sqrt(energyA * energyB) * 0.32 || scores.some((s, i) => Math.abs(i - limit - offset) > 2 && s > peak * 0.75)) return;
  return offset;
}

export function motion(before: string | undefined, after: string | undefined, opposite: boolean) {
  const a = frame(before), b = frame(after);
  if (!a || !b || a.w !== b.w || a.h !== b.h) return 0;
  const { w, h } = a;
  const ax = new Float64Array(w), bx = new Float64Array(w), ay = new Float64Array(h), by = new Float64Array(h);
  const mask = new Uint8Array(w * h);
  const difference = (i: number, j: number) => Math.max(
    Math.abs(a.bytes[i] - b.bytes[j]), Math.abs(a.bytes[i + 1] - b.bytes[j + 1]), Math.abs(a.bytes[i + 2] - b.bytes[j + 2]));
  let changed = 0;
  for (let y = 0, k = 0; y < h; y++) for (let x = 0; x < w; x++, k++) {
    const i = k * 4;
    const p = a.bytes[i] + a.bytes[i + 1] * 2 + a.bytes[i + 2];
    const q = b.bytes[i] + b.bytes[i + 1] * 2 + b.bytes[i + 2];
    ax[x] += p; ay[y] += p;
    bx[x] += q; by[y] += q;
    if (difference(i, i) > 24) { mask[k] = 1; changed++; }
  }
  if (changed < Math.max(20, w * h * 0.002)) return 0;
  const dx = shift(ax, bx), dy = shift(ay, by);
  if (dx === undefined || dy === undefined || Math.max(Math.abs(dx), Math.abs(dy)) < Math.max(3, 1.8 * Math.min(Math.abs(dx), Math.abs(dy)))) return 0;
  let moved = 0, mismatched = 0;
  for (let y = Math.max(0, -dy); y < h - Math.max(0, dy); y++) {
    for (let x = Math.max(0, -dx); x < w - Math.max(0, dx); x++) {
      const i = y * w + x, j = i + dy * w + dx;
      if (!mask[i] && !mask[j]) continue;
      moved++;
      if (difference(i * 4, j * 4) > 32) mismatched++;
    }
  }
  if (moved < changed * 0.6 || mismatched > moved * 0.23) return 0;
  return Math.abs(dx) > Math.abs(dy) ? ((dx < 0) !== opposite ? 1 : 2) : ((dy < 0) !== opposite ? 3 : 4);
}

function slide(board: number[], n: number, d: number) {
  const next = board.map(() => 0);
  let reward = 0;
  for (let lane = 0; lane < n; lane++) {
    const at = (k: number) => {
      const pos = d % 2 ? n - 1 - k : k;
      return d < 2 ? lane * n + pos : pos * n + lane;
    };
    const line = Array.from({ length: n }, (_, k) => board[at(k)]).filter(Boolean);
    for (let i = 0, dest = 0; i < line.length; i++, dest++) {
      let rank = line[i];
      if (line[i + 1] === rank) {
        i++;
        reward += 2 ** ++rank;
      }
      next[at(dest)] = rank;
    }
  }
  if (next.every((v, i) => v === board[i])) return;
  const best = Math.max(...next), corner = Math.max(next[0], next[n - 1], next[n * n - n], next[n * n - 1]);
  let score = 14 * next.filter(v => !v).length + 3 * (corner - best) * best;
  for (const stride of [1, n]) for (let lane = 0; lane < n; lane++) {
    let rise = 0, fall = 0;
    for (let k = 0; k < n - 1; k++) {
      const i = lane * (stride === 1 ? n : 1) + k * stride;
      const a = next[i], b = next[i + stride];
      rise += Math.max(0, a - b);
      fall += Math.max(0, b - a);
      if (a && b) score += a === b ? 3 : -Math.abs(a - b);
    }
    score -= 2 * Math.min(rise, fall);
  }
  return { next, score, gain: 32 - Math.clz32(reward) };
}

export function tileMove(board: number[], n: number, expected?: number[]) {
  if (!Number.isInteger(n) || n < 3 || n > 6 || board.length !== n * n || board.some(v => !Number.isInteger(v) || v < 0 || v > 16)) return;
  if (expected) {
    const delta = board.filter((v, i) => v !== expected[i]);
    if (delta.length !== 1 || (delta[0] !== 1 && delta[0] !== 2) || board.some((v, i) => expected[i] && v !== expected[i])) return;
  }
  let pick: { score: number; choice: number; next: number[] } | undefined;
  for (let d = 0; d < 4; d++) {
    const move = slide(board, n, d);
    if (!move) continue;
    let future = 0, count = 0;
    const cells = move.next;
    for (let i = 0; i < cells.length; i++) {
      if (cells[i]) continue;
      cells[i] = 1;
      let best = -500;
      for (let k = 0; k < 4; k++) {
        const reply = slide(cells, n, k);
        if (reply) best = Math.max(best, reply.score + reply.gain);
      }
      cells[i] = 0;
      count++;
      future += best;
    }
    const score = move.score + 1.5 * move.gain + (count ? 0.8 * future / count : 0);
    if (!pick || pick.score < score) pick = { score, choice: d + 1, next: cells };
  }
  return pick;
}

export class LiveRules implements FrameModel {
  readonly source = "rules";
  private options?: LiveOptions;
  private expected?: number[];
  private pending?: { revision: number; next: number[] };
  detail(options: LiveOptions) {
    return options.tiles ? `grid:${options.tiles}` as const : "motion" as const;
  }
  async open(options: LiveOptions, signal: AbortSignal) {
    this.close();
    signal.throwIfAborted();
    if (!options.arrows || !options.region || (!options.tiles && !options.motion)) throw new Error("Missing numeric rule");
    this.options = options;
  }
  async predict(current: LiveSample, before?: LiveSample): Promise<Decision> {
    const start = performance.now();
    let choice = 0;
    const frame = current.revision;
    this.pending = undefined;
    if (this.options?.motion && before && before.revision + 1 === frame) {
      choice = motion(before.data, current.data, this.options.motion === "opposite");
    } else if (this.options?.tiles && current.data && current.data.length <= 48) {
      const move = tileMove([...Buffer.from(current.data, "base64")], this.options.tiles, this.expected);
      if (move) {
        choice = move.choice;
        this.pending = { revision: frame, next: move.next };
      }
    }
    return { frame, choice, score: choice ? 1 : 0, ms: Math.round((performance.now() - start) * 10) / 10 };
  }
  acted(frame: LiveSample) {
    if (this.pending?.revision !== frame.revision) throw new Error("Unverified grid transition");
    this.expected = this.pending.next;
    this.pending = undefined;
  }
  close() {
    this.pending = this.options = this.expected = undefined;
  }
}
