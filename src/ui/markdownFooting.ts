import type { TokenizerAndRendererExtension, Tokens } from "marked";

const KINDS: Record<string, "seen" | "read" | "guess"> = {
  확인함: "seen", 측정함: "seen", verified: "seen", measured: "seen",
  추론: "read", inferred: "read",
  추측: "guess", guess: "guess",
};
const LABEL = /^[(（]\s*(확인함|측정함|추론|추측|verified|measured|inferred|guess)\s*[)）]/i;

export const footing: TokenizerAndRendererExtension = {
  name: "footing",
  level: "inline",
  start: (src) => {
    const m = /[(（]\s*(확인함|측정함|추론|추측|verified|measured|inferred|guess)\s*[)）]/i.exec(src);
    return m ? m.index : undefined;
  },
  tokenizer(src) {
    const m = LABEL.exec(src);
    return m ? ({ type: "footing", raw: m[0], text: m[1] } as Tokens.Generic) : undefined;
  },
  renderer: (t) => `<span class="md-footing md-footing-${KINDS[String(t.text).toLowerCase()] ?? KINDS[String(t.text)] ?? "read"}">${String(t.text)}</span>`,
};
