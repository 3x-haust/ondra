import type { Tokenizer, Tokens } from "marked";

const CJK = /[ᄀ-ᇿ　-ヿ㄰-㆏㐀-䶿一-鿿가-힯＀-￯]/;
const STRONG = /^\*\*(?![\s*])((?:\\[\s\S]|[^\\*]|\*(?!\*))+?)\*\*(?!\*)/;

export function cjkStrong(this: Tokenizer, src: string, _masked: string, prevChar = ""): Tokens.Strong | false {
  const m = STRONG.exec(src);
  if (!m || /[\s*]$/.test(m[1])) return false;
  if (!CJK.test(prevChar) && !CJK.test(src[m[0].length] ?? "")) return false;
  return { type: "strong", raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
}
