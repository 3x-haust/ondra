import { FAMILY_KINDS } from "../ui/viz/kinds";

const JSON_FENCES = new Set(["route", "blocks", "tidy", "pieces", "suggest", "holds"]);

const PICTURES = new Set([
  "arch", "bars", "beforeAfter", "checklist", "classes", "compare", "deps", "diagram", "diff", "er", "evidence", "files", "flow", "git", "groups", "link",
  "metric", "options", "page", "progress", "scope", "sequence", "shot", "states", "steps", "table", "tests", "timeline", "trace", "tree",
  ...Object.values(FAMILY_KINDS).flat(),
]);

type Span = { lang: string; start: number; body: string; end: number; closed: boolean };

const OPEN = /`{3,}|~{3,}/g;

function runAt(text: string, i: number, ch: string): number {
  let n = 0;
  while (text[i + n] === ch) n++;
  return n;
}

function closeJson(text: string, from: number, ch: string): number {
  let inStr = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === ch && runAt(text, i, ch) >= 3) return i;
  }
  return -1;
}

function closeLine(text: string, from: number, ch: string, n: number): number {
  const m = new RegExp(`(^|\\n)[ \\t]*\\${ch}{${n},}`, "g");
  m.lastIndex = from === 0 ? 0 : from - 1;
  const hit = m.exec(text);
  return hit ? hit.index + hit[1].length + hit[0].slice(hit[1].length).search(/[`~]/) : -1;
}

function spans(text: string, from = 0): Span[] {
  const out: Span[] = [];
  let i = from;
  for (;;) {
    OPEN.lastIndex = i;
    const hit = OPEN.exec(text);
    if (!hit) break;
    const open = hit.index;
    const ch = hit[0][0];
    const n = hit[0].length;
    const nl = text.indexOf("\n", open + n);
    const info = text.slice(open + n, nl < 0 ? text.length : nl).trim();
    const lang = (info.split(/\s/)[0] ?? "").toLowerCase();
    if (nl < 0) {
      out.push({ lang, start: open, body: "", end: text.length, closed: false });
      break;
    }
    const close = JSON_FENCES.has(lang) ? closeJson(text, nl + 1, ch) : closeLine(text, nl + 1, ch, n);
    if (close < 0) {
      out.push({ lang, start: open, body: text.slice(nl + 1), end: text.length, closed: false });
      break;
    }
    const end = close + runAt(text, close, ch);
    out.push({ lang, start: open, body: text.slice(nl + 1, close), end, closed: true });
    i = end;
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

function drawnJson(s: Span): boolean {
  if (s.lang !== "json") return false;
  if (!s.closed) return PICTURES.has(/^\s*\{\s*"type"\s*:\s*"([^"]+)"/.exec(s.body)?.[1] ?? "");
  const items = parseBody(s.body);
  return items.length > 0 && items.every((x) => x && typeof x === "object" && PICTURES.has(x.type) && Object.keys(x).length > 1);
}

const isRoute = (x: any) => !!x && typeof x === "object" && !Array.isArray(x) && (Array.isArray(x.routes) || (typeof x.reply === "string" && Object.keys(x).every((k) => k === "reply" || k === "routes")));

function routeLike(s: Span): boolean {
  if (!s.closed || (s.lang !== "json" && s.lang !== "")) return false;
  const items = parseBody(s.body);
  return items.length > 0 && items.every(isRoute);
}

function jsonEnd(text: string, from: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === "\\") i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i + 1;
  }
  return -1;
}

function bareRoute(text: string, all: Span[], from = 0): { start: number; end: number; item: any } | undefined {
  const re = /\{\s*"(?:reply|routes)"\s*:/g;
  re.lastIndex = from;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index;
    if (all.some((s) => start >= s.start && start < s.end)) continue;
    const end = jsonEnd(text, start);
    if (end < 0) return undefined;
    try {
      const item = JSON.parse(text.slice(start, end));
      if (isRoute(item)) return { start, end, item };
    } catch {
    }
    re.lastIndex = end;
  }
  return undefined;
}

export function readFences(text: string, lang: string, from = 0): { items: any[]; end: number } {
  const items: any[] = [];
  let end = from;
  const all = spans(text, from);
  for (const s of all) {
    if (!s.closed || !(s.lang.startsWith(lang) || (lang === "blocks" && (selfNamed(s) || drawnJson(s))) || (lang === "route" && routeLike(s)))) continue;
    items.push(...parseBody(s.body));
    end = s.end;
  }
  if (lang === "route" && !items.length) {
    const bare = bareRoute(text, all, from);
    if (bare) return { items: [bare.item], end: bare.end };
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
  const fenced = [...text.matchAll(/(?:`{3,}|~{3,})[ \t]*route/gi)].pop();
  const bare = fenced ? undefined : /\{\s*"(?:reply|routes)"\s*:/.exec(text);
  const open = fenced?.index ?? bare?.index ?? -1;
  if (open < 0) return "";
  const body = text.slice(open);
  const m = /"(?:kind|type)"\s*:\s*"answer"[^{}]*?"text"\s*:\s*"/.exec(body);
  if (!m) return "";
  const said = partialString(body, m.index + m[0].length);
  const shown = prose(said);
  return shown === said.trim() ? said : shown;
}

export function liftBlocks(text: string): { text: string; blocks: any[] } {
  const blocks = readFences(text, "blocks").items.filter((b) => b && typeof b === "object" && typeof b.type === "string");
  return { text: prose(text), blocks };
}

export function prose(text: string): string {
  const all = spans(text);
  const cut: { start: number; end: number }[] = all.filter((s) => JSON_FENCES.has(s.lang) || selfNamed(s) || drawnJson(s) || routeLike(s) || (!s.closed && !text.includes("\n", s.start)));
  for (let from = 0, bare = bareRoute(text, all); bare; bare = bareRoute(text, all, from)) {
    cut.push(bare);
    from = bare.end;
  }
  const open = /\{\s*"(?:reply|routes)"\s*:/g;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const start = m.index;
    if (!all.some((s) => start >= s.start && start < s.end) && jsonEnd(text, start) < 0) {
      cut.push({ start, end: text.length });
      break;
    }
  }
  cut.sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const c of cut) {
    if (c.start < at) continue;
    out += text.slice(at, c.start);
    at = c.end;
  }
  return (out + text.slice(at)).trim();
}
