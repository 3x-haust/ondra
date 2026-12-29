export interface Edit {
  from: number;
  to: number;
  old: string;
}
export interface Woven {
  lines: (Edit[] | "new")[];
  gone: { before: number; lines: string[] }[];
}

const LABEL = 0.86;
const ALIKE = 0.5;
const MOST = 6_000;

const words = (s: string) => s.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) ?? [];
const weight = (w: string) => (/\s/.test(w[0]) ? 0 : w.length);

function common(a: string[], b: string[]): Uint32Array[] {
  const t = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + weight(a[i]) * 4 + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  return t;
}

function alike(a: string[], b: string[]): number {
  const all = [...a, ...b].reduce((n, w) => n + weight(w), 0);
  if (!all) return 0;
  const t = common(a, b);
  let same = 0;
  for (let i = 0, j = 0; i < a.length && j < b.length; )
    if (a[i] === b[j]) (same += weight(a[i])), i++, j++;
    else if (t[i + 1][j] >= t[i][j + 1]) i++;
    else j++;
  return (2 * same) / all;
}

export function editsOf(before: string, after: string): Edit[] {
  const a = words(before);
  const b = words(after);
  const t = common(a, b);
  const raw: { a0: number; a1: number; from: number; to: number }[] = [];
  let i = 0;
  let j = 0;
  let pa = 0;
  let pb = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      (pa += a[i++].length), (pb += b[j++].length);
      continue;
    }
    const at = { a0: pa, a1: pa, from: pb, to: pb };
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) break;
      if (j >= b.length || (i < a.length && t[i + 1][j] >= t[i][j + 1])) pa += a[i++].length;
      else pb += b[j++].length;
    }
    raw.push({ ...at, a1: pa, to: pb });
  }
  const out: typeof raw = [];
  for (const e of raw) {
    const last = out.length ? out[out.length - 1] : undefined;
    const between = last ? after.slice(last.to, e.from) : "";
    const crowded = last && last.a1 > last.a0 && e.a1 > e.a0 && (last.a1 - last.a0) * LABEL + 1 > e.from - last.from;
    if (last && (crowded || between.trim().length <= 2)) (last.a1 = e.a1), (last.to = e.to);
    else out.push({ ...e });
  }
  return out.flatMap(({ a0, a1, from, to }) => {
    while (from < to && a0 < a1 && /\s/.test(after[from]) && after[from] === before[a0]) from++, a0++;
    while (from < to && /\s/.test(after[to - 1])) to--;
    while (from < to && /\s/.test(after[from])) from++;
    const old = before.slice(a0, a1).trim();
    return old || to > from ? [{ from, to, old }] : [];
  });
}

const wordy = (s: string) => /^[\p{L}\p{N}_$]/u.test(s) && /[\p{L}\p{N}_$]$/u.test(s);
const sign = (s: string) => s.length <= 3 && /^[^\p{L}\p{N}\s(){}[\]]+$/u.test(s);
const swaps = (after: string, edits: Edit[]) =>
  edits.every((e) => {
    const now = after.slice(e.from, e.to);
    return !e.old || !now || (wordy(e.old) && wordy(now)) || (sign(e.old) && sign(now));
  });

export function weave(before: string[], after: string[]): Woven {
  const a = before.map(words);
  const b = after.map(words);
  const n = a.length;
  const m = b.length;
  const small = n * m <= MOST && [...before, ...after].every((l) => l.length < 600);
  const score = small ? a.map((x, i) => b.map((y, j) => (before[i].trim() === after[j].trim() && before[i].trim() ? 1 : alike(x, y)))) : [];
  const best = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  if (small)
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], score[i][j] >= ALIKE ? best[i + 1][j + 1] + score[i][j] : 0);
  const lines: Woven["lines"] = after.map(() => "new");
  const gone: Woven["gone"] = [];
  const drop = (line: string, at: number) => {
    while (at > 0 && lines[at - 1] === "new") at--;
    const last = gone.length ? gone[gone.length - 1] : undefined;
    if (last?.before === at) last.lines.push(line);
    else gone.push({ before: at, lines: [line] });
  };
  let i = 0;
  let j = 0;
  while (i < n) {
    if (j < m && small && score[i][j] >= ALIKE && best[i][j] === best[i + 1][j + 1] + score[i][j]) {
      const edits = editsOf(before[i], after[j]);
      if (swaps(after[j], edits)) lines[j] = edits;
      else drop(before[i], j);
      i++;
      j++;
    } else if (j < m && small && best[i][j] === best[i][j + 1] && best[i][j] > best[i + 1][j]) j++;
    else drop(before[i++], j);
  }
  return { lines, gone };
}
