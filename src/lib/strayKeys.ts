const STRAY = /[-]/g;
const HAS_STRAY = /[-]/;

export function withoutStrays(text: string, at: number): { text: string; at: number } {
  if (!HAS_STRAY.test(text)) return { text, at };
  const before = text.slice(0, at).replace(STRAY, "");
  return { text: before + text.slice(at).replace(STRAY, ""), at: before.length };
}

type Field = { tagName: string; type?: string; value: string; selectionEnd: number | null; setSelectionRange(a: number, b: number): void };
const field = (t: unknown): t is Field => {
  const f = t as Field | null;
  return !!f && typeof f.value === "string" && (f.tagName === "TEXTAREA" || (f.tagName === "INPUT" && /^(text|search|url|email|tel|password|)$/.test(f.type ?? "")));
};

export function keepStrayKeysOut(doc: Pick<Document, "addEventListener"> = document) {
  doc.addEventListener(
    "beforeinput",
    (e) => {
      const ev = e as InputEvent;
      if (ev.cancelable && ev.data && HAS_STRAY.test(ev.data) && !ev.data.replace(STRAY, "")) e.preventDefault();
    },
    true,
  );
  doc.addEventListener(
    "input",
    (e) => {
      const t = e.target;
      if (!field(t) || !HAS_STRAY.test(t.value)) return;
      const end = t.selectionEnd ?? t.value.length;
      const clean = withoutStrays(t.value, end);
      t.value = clean.text;
      t.setSelectionRange(clean.at, clean.at);
    },
    true,
  );
}
