const OTHER = /(?!\p{Script=Latin})\p{L}/u;
const WORD = /\b[A-Za-z]{2,}\b/g;

export function tongueOf(...texts: (string | undefined)[]): string | undefined {
  const s = texts.filter(Boolean).join("\n");
  if (/\p{Script=Hangul}/u.test(s)) return "Korean";
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(s)) return "Japanese";
  if (/\p{Script=Han}/u.test(s)) return "Chinese";
  if (/\p{Script=Cyrillic}/u.test(s)) return "Russian";
  if (/\p{Script=Arabic}/u.test(s)) return "Arabic";
  if (/\p{Script=Thai}/u.test(s)) return "Thai";
  return undefined;
}

export const nonLatin = (text?: string) => !!text && OTHER.test(text);

const latinProse = (line: string, least: number) => {
  const s = line.trim();
  if (!s || OTHER.test(s) || s.includes("`") || /https?:\/\//.test(s)) return false;
  return (s.match(WORD) ?? []).length >= least;
};

export function otherScript(...heard: (string | undefined)[]): boolean {
  const said = heard.filter(Boolean).join("\n");
  return nonLatin(said) && !said.split("\n").some((l) => latinProse(l, 2));
}

const GLUE = /\b(the|a|an|to|for|of|in|on|at|with|from|and|but|so|then|now|next|is|are|was|be|it|this|that|i|i'll|i'm|let|let's|we|you|my|not|no|done|good|ok|okay)\b/i;

export function englishLine(line: string): boolean {
  if (latinProse(line, 4)) return true;
  const s = line.trim();
  if (!s || s.includes("`") || /https?:\/\//.test(s)) return false;
  const words = s.match(WORD) ?? [];
  if (words.length < 3 || !words.some((w) => GLUE.test(w))) return false;
  const letters = [...s].filter((c) => /\p{L}/u.test(c));
  const other = letters.filter((c) => OTHER.test(c)).length;
  return other / Math.max(1, letters.length) <= 0.35;
}

export function forThem(text: string, ...heard: (string | undefined)[]): string {
  if (!otherScript(...heard)) return text;
  let fence = false;
  return text
    .split("\n")
    .filter((l) => {
      if (/^\s*```/.test(l)) return (fence = !fence), true;
      return fence || !englishLine(l);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
