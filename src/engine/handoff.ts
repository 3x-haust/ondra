const KNOWN: [RegExp, number][] = [
  [/\[1m\]|-1m\b|gemini/i, 1_000_000],
  [/gpt-5|gpt-6|codex/i, 272_000],
  [/claude|opus|sonnet|haiku|fable/i, 200_000],
];
const DEFAULT_WINDOW = 200_000;

export function windowFor(model?: string): number {
  return KNOWN.find(([re]) => re.test(model ?? ""))?.[1] ?? DEFAULT_WINDOW;
}

const HANDOFF_SHARE = [0.5, 0.65] as const;
const FLOOR = 100_000;

export function handoffAt(window?: number, model?: string): [number, number] {
  const w = window && window > 0 ? window : windowFor(model);
  const first = Math.max(Math.round(w * HANDOFF_SHARE[0]), Math.min(FLOOR, Math.round(w * HANDOFF_SHARE[1])));
  const second = Math.max(Math.round(w * HANDOFF_SHARE[1]), first + Math.round(w * 0.05));
  return [first, Math.min(second, Math.round(w * 0.9))];
}

export function handoffSteer(level: number, prompt: number, window: number): string {
  const k = (n: number) => `${Math.round(n / 1000)}k`;
  const at = `(Ondra) This session's context is at ${k(prompt)} of ${k(window)} tokens.`;
  return level === 0
    ? `${at} Keep working. At the next point where nothing is half-done, send a {"type":"handoff"} block (did, found, next, doneWhen, evidence) so a fresh session continues; if only the wrap-up is left by then, send done instead.`
    : `${at} It is nearly full: send the {"type":"handoff"} block now (or done if only the wrap-up is left).`;
}
