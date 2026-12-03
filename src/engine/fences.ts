const JSON_FENCES = new Set(["route", "blocks", "tidy", "pieces", "suggest"]);

type Span = { lang: string; start: number; body: string; end: number; closed: boolean };

function closeJson(text: string, from: number): number {
  let inStr = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "`" && text.startsWith("```", i)) return i;
  }
  return -1;
}

function closeLine(text: string, from: number): number {
  const m = /(^|\n)[ \t]*```/g;
  m.lastIndex = from === 0 ? 0 : from - 1;
  const hit = m.exec(text);
  return hit ? hit.index + hit[0].length - 3 : -1;
}

function spans(text: string, from = 0): Span[] {
  const out: Span[] = [];
  let i = from;
  for (;;) {
    const open = text.indexOf("```", i);
    if (open < 0) break;
    const nl = text.indexOf("\n", open + 3);
    const info = text.slice(open + 3, nl < 0 ? text.length : nl).trim();
    const lang = info.split(/\s/)[0] ?? "";
    if (nl < 0) {
      out.push({ lang, start: open, body: "", end: text.length, closed: false });
      break;
    }
    const close = JSON_FENCES.has(lang) ? closeJson(text, nl + 1) : closeLine(text, nl + 1);
    if (close < 0) {
      out.push({ lang, start: open, body: text.slice(nl + 1), end: text.length, closed: false });
      break;
    }
    out.push({ lang, start: open, body: text.slice(nl + 1, close), end: close + 3, closed: true });
    i = close + 3;
  }
  return out;
}

function parseBody(body: string): any[] {
  const trimmed = body.trim();
  if (!trimmed) return [];
  try {
    const whole = JSON.parse(trimmed);
    return Array.isArray(whole) ? whole : [whole];
  } catch {
  }
  const out: any[] = [];
  for (const line of trimmed.split("\n")) {
    const l = line.trim().replace(/,$/, "");
    if (!l.startsWith("{")) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
    }
  }
  return out;
}

function selfNamed(s: Span): boolean {
  if (!s.closed || !/^[a-z][a-z-]*$/.test(s.lang)) return false;
  const items = parseBody(s.body);
  return items.length > 0 && items.every((x) => x && typeof x === "object" && x.type === s.lang);
}

export function readFences(text: string, lang: string, from = 0): { items: any[]; end: number } {
  const items: any[] = [];
  let end = from;
  for (const s of spans(text, from)) {
    if (!s.closed || !(s.lang.startsWith(lang) || (lang === "blocks" && selfNamed(s)))) continue;
    items.push(...parseBody(s.body));
    end = s.end;
  }
  return { items, end };
}

function partialString(s: string, i: number): string {
  let out = "";
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '"') break;
    if (c !== "\\") {
      out += c;
      continue;
    }
    const n = s[i + 1];
    if (n === undefined) break;
    if (n === "u") {
      const hex = s.slice(i + 2, i + 6);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) break;
      out += String.fromCharCode(parseInt(hex, 16));
      i += 5;
      continue;
    }
    out += ({ n: "\n", t: "\t", r: "", b: "", f: "" } as Record<string, string>)[n] ?? n;
    i++;
  }
  return out;
}

export function draftAnswer(text: string): string {
  const open = text.lastIndexOf("```route");
  if (open < 0) return "";
  const body = text.slice(open);
  const m = /"(?:kind|type)"\s*:\s*"answer"[^{}]*?"text"\s*:\s*"/.exec(body);
  return m ? partialString(body, m.index + m[0].length) : "";
}

export function prose(text: string): string {
  let out = "";
  let at = 0;
  for (const s of spans(text)) {
    const hide = JSON_FENCES.has(s.lang) || selfNamed(s) || (!s.closed && !text.includes("\n", s.start));
    if (!hide) continue;
    out += text.slice(at, s.start);
    at = s.end;
  }
  return (out + text.slice(at)).trim();
}
