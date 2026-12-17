import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Type } from "typebox";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36";
const text = (t: string, details: Record<string, unknown> = {}) => ({ content: [{ type: "text", text: t }], details });

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'", "#x27": "'" };
const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) =>
    ENT[e.toLowerCase()] ?? (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : m),
  );
const strip = (s: string) => unescape(s.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();

function get(url: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; type: string; body: string }> {
  return new Promise((done) => {
    const mark = "\n@@ondra@@";
    const child = execFile(
      "/usr/bin/curl",
      ["-sL", "--compressed", "-m", "20", "-A", UA, "-H", "Accept-Language: en-US,en;q=0.9,ko;q=0.8", "-w", `${mark}%{http_code} %{content_type}`, url],
      { maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
      (err, out) => {
        const at = out.lastIndexOf(mark);
        if (at < 0) return done({ ok: false, status: 0, type: "", body: err ? String(err.message) : "" });
        const [code, ...type] = out.slice(at + mark.length).trim().split(" ");
        const status = Number(code) || 0;
        done({ ok: status >= 200 && status < 300, status, type: type.join(" "), body: out.slice(0, at) });
      },
    );
    signal?.addEventListener("abort", () => child.kill(), { once: true });
  });
}

export type Hit = { title: string; url: string; snippet: string; site?: string };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Pace {
  constructor(
    private dir: string,
    private gapMs = 2000,
    private now = () => Date.now(),
    private sleep = wait,
  ) {
    mkdirSync(dir, { recursive: true });
  }
  private read(name: string) {
    try {
      return Number(readFileSync(join(this.dir, name), "utf8")) || 0;
    } catch {
      return 0;
    }
  }
  private write(name: string, v: number) {
    const tmp = join(this.dir, `${name}.${process.pid}`);
    writeFileSync(tmp, String(v));
    renameSync(tmp, join(this.dir, name));
  }
  private async lock(signal?: AbortSignal) {
    const at = join(this.dir, "lock");
    for (;;) {
      if (signal?.aborted) throw new Error("aborted");
      try {
        mkdirSync(at);
        return () => rmdirSync(at);
      } catch {
        try {
          if (this.now() - statSync(at).mtimeMs > 10_000) rmdirSync(at);
        } catch {}
        await this.sleep(100);
      }
    }
  }
  async turn(signal?: AbortSignal, maxWaitMs = 90_000): Promise<boolean> {
    const start = this.now();
    for (;;) {
      const free = this.read("until");
      const due = Math.max(free, this.read("last") + this.gapMs);
      if (due - this.now() > maxWaitMs - (this.now() - start)) return false;
      if (due > this.now()) await this.sleep(Math.min(due - this.now(), 5000));
      const unlock = await this.lock(signal);
      try {
        if (Math.max(this.read("until"), this.read("last") + this.gapMs) <= this.now()) {
          this.write("last", this.now());
          return true;
        }
      } finally {
        unlock();
      }
    }
  }
  coolDown(ms: number) {
    this.write("until", Math.max(this.read("until"), this.now() + ms));
  }
  pausedUntil() {
    const u = this.read("until");
    return u > this.now() ? u : 0;
  }
}

export class Cache {
  constructor(
    private dir: string,
    private ttlMs = 10 * 60_000,
    private now = () => Date.now(),
  ) {
    mkdirSync(dir, { recursive: true });
  }
  private file(q: string) {
    return join(this.dir, `${createHash("sha1").update(q.trim().toLowerCase().replace(/\s+/g, " ")).digest("hex")}.json`);
  }
  get(q: string): Hit[] | undefined {
    try {
      const v = JSON.parse(readFileSync(this.file(q), "utf8"));
      return this.now() - v.at < this.ttlMs ? v.hits : undefined;
    } catch {
      return undefined;
    }
  }
  set(q: string, hits: Hit[]) {
    const f = this.file(q);
    writeFileSync(`${f}.${process.pid}`, JSON.stringify({ at: this.now(), hits }));
    renameSync(`${f}.${process.pid}`, f);
  }
}

const webDir = join(tmpdir(), "ondra-web");
let pace: Pace | undefined;
let cache: Cache | undefined;
const shared = () => ((pace ??= new Pace(join(webDir, "pace"))), (cache ??= new Cache(join(webDir, "cache"))), { pace, cache });

async function search(query: string, signal?: AbortSignal, live = false): Promise<{ hits: Hit[]; status: number; cached?: boolean; busyUntil?: number }> {
  const { pace, cache } = shared();
  const had = cache.get(query);
  if (had) return { hits: had, status: 200, cached: true };
  let status = 0;
  for (let i = 0; i < (live ? 1 : 2); i++) {
    if (!(await pace.turn(signal, live ? 500 : undefined))) return { hits: [], status: 429, busyUntil: pace.pausedUntil() };
    const r = await get(`https://search.brave.com/search?q=${encodeURIComponent(query)}&source=web`, signal);
    status = r.status;
    const hits = r.ok ? parseBrave(r.body) : [];
    if (hits.length) cache.set(query, hits);
    if (hits.length || (r.ok && r.status !== 202)) return { hits, status };
    if (r.status !== 429 && r.status !== 202 && r.status < 500) break;
    pace.coolDown(20_000);
  }
  return { hits: [], status, busyUntil: pace.pausedUntil() };
}

export function parseBrave(html: string): Hit[] {
  const out: Hit[] = [];
  const blocks = html.split(/(?=<div class="snippet [^"]*" data-pos="\d+" data-type=")/);
  for (const block of blocks) {
    if (!/^<div class="snippet [^"]*" data-pos="\d+" data-type="web"/.test(block)) continue;
    const result = block.split(/<div class="(?:infobox|footer|pagination)|<script\b/, 1)[0];
    const anchor = result.match(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!anchor) continue;
    const href = unescape(anchor[1]);
    const viaBrave = /^\/go\/v1\/[a-z0-9_=-]+$/i.test(href);
    if (!viaBrave && !/^https?:\/\/[^\s]+$/i.test(href)) continue;
    const url = viaBrave ? "https://search.brave.com" + href : href;
    const title = anchor[2].match(/class="title(?: [^"]*)?"(?:[^">]|"[^"]*")*>([\s\S]*?)<\/div>/)?.[1];
    const snip = result.match(/class="content(?: [^"]*)?"[^>]*>([\s\S]*?)<\/div>/)?.[1];
    if (!title || out.some((h) => h.url === url)) continue;
    const cite = strip(anchor[2].match(/<cite\b[^>]*>([\s\S]*?)<\/cite>/)?.[1] ?? "");
    const site = viaBrave && cite.match(/^https?:\/\/[a-z0-9.-]+/i)?.[0];
    out.push({ title: strip(title), url, snippet: snip ? strip(snip) : "", ...(site ? { site } : {}) });
  }
  return out;
}

export function pageText(html: string): { title: string; text: string } {
  const title = strip(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "");
  const body = (html.match(/<(main|article)[\s>][\s\S]*?<\/\1>/i)?.[0] ?? html)
    .replace(/<(script|style|noscript|svg|nav|footer|header|form|iframe)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/?(p|div|li|h[1-6]|br|tr|section|article|pre|blockquote)[^>]*>/gi, "\n")
    .replace(/<[^>]*>/g, " ");
  const lines = body.split("\n").map(strip).filter(Boolean);
  return { title, text: lines.join("\n") };
}

export function passages(text: string, phrase: string, around = 2): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  const want = norm(phrase);
  const lines = text.split("\n");
  const out: string[] = [];
  let until = -1;
  for (let i = 0; i < lines.length && out.length < 8; i++) {
    const here = norm(lines[i]).includes(want) || (!norm(lines[i + 1] ?? "").includes(want) && norm(`${lines[i]} ${lines[i + 1] ?? ""}`).includes(want));
    if (i <= until || !here) continue;
    const from = Math.max(0, i - around);
    until = Math.min(lines.length - 1, i + around + 1);
    out.push(lines.slice(from, until + 1).join("\n"));
  }
  return out;
}

const ENGINES: Record<string, string> = {
  naver: "https://search.naver.com/search.naver?where=web&query={q}",
  google: "https://www.google.com/search?q={q}&hl={hl}",
  bing: "https://www.bing.com/search?q={q}",
  yahoo: "https://search.yahoo.com/search?p={q}",
};
const SERP = `(() => {
  const own = /(^|\\.)(bing|google|naver|yahoo|msn|microsoft|duckduckgo)\\.(com|net|co\\.kr)$|(^|\\.)gstatic\\.com$/;
  const unwrap = (href) => {
    try {
      const u = new URL(href, location.href);
      if (/bing\\.com$/.test(u.hostname) && u.searchParams.get('u')) {
        let s = u.searchParams.get('u').slice(2).replace(/-/g, '+').replace(/_/g, '/');
        s += '='.repeat((4 - s.length % 4) % 4);
        return decodeURIComponent(escape(atob(s)));
      }
      if (/google\\./.test(u.hostname) && u.pathname === '/url') return u.searchParams.get('q') || u.searchParams.get('url');
      const ru = href.match(/\\/RU=([^/]+)\\/R[KS]=/); if (ru) return decodeURIComponent(ru[1]);
      return u.href;
    } catch (e) { return null; }
  };
  const page = (document.title + ' ' + location.href + ' ' + (document.body ? document.body.innerText.slice(0, 800) : '')).toLowerCase();
  const blocked = /\\/sorry\\/|unusual traffic|captcha|not a robot|verify (you|you're)|verifying|are you a robot|자동입력 방지/.test(page);
  const hits = new Map();
  for (const a of document.querySelectorAll('a[href]')) {
    if (a.closest('header, nav, footer, [role=navigation], [aria-label*="광고"], .b_ad, #tads, #bottomads')) continue;
    const url = unwrap(a.getAttribute('href'));
    if (!url || !/^https?:/.test(url)) continue;
    let host; try { host = new URL(url).hostname; } catch (e) { continue; }
    if (own.test(host)) continue;
    const t = (a.innerText || '').replace(/새 창 열림/g, '').replace(/\\s+/g, ' ').trim();
    const h = hits.get(url) || { url, title: '', snippet: '', heading: false };
    const isHead = !!(a.querySelector('h2, h3') || a.closest('h2, h3'));
    if (t.length >= 8 && !/›|»/.test(t) && (isHead && !h.heading || !h.title)) { if (h.title && h.title !== t && t.length > h.snippet.length) h.snippet = h.title; h.title = t; h.heading = h.heading || isHead; }
    else if (t.length > h.snippet.length && t !== h.title) h.snippet = t;
    if (!h.snippet || h.snippet.length < 40) {
      const box = a.closest('li, article, [data-testid=result], .algo, .b_algo, .g') || a.parentElement && a.parentElement.parentElement && a.parentElement.parentElement.parentElement;
      if (box && box.innerText.length < 1200) { const s = box.innerText.replace(/새 창 열림/g, '').replace(/\\s+/g, ' ').replace(h.title, '').trim(); if (s.length > h.snippet.length) h.snippet = s; }
    }
    hits.set(url, h);
  }
  const list = [...hits.values()].filter((h) => h.title).map(({ heading, ...h }) => ({ ...h, snippet: h.snippet.slice(0, 240) }));
  return JSON.stringify({ blocked: blocked && list.length < 3, hits: list });
})()`;

const STOP = new Set(["the", "and", "for", "with", "what", "how", "why", "vs", "or", "of", "in", "on", "to", "a", "an", "is", "are"]);
export function onTopic(q: string, h: Hit): boolean {
  const terms = (q.toLowerCase().match(/[\w.+#가-힣-]+/g) ?? []).filter((t) => !STOP.has(t) && (t.length >= 3 || /[가-힣]/.test(t)));
  if (!terms.length) return true;
  const hay = `${h.title} ${h.snippet} ${h.url}`.toLowerCase();
  return terms.filter((t) => hay.includes(t)).length >= Math.max(1, Math.floor((terms.length + 2) / 3));
}

export type Run = (args: string[], stdin?: string, timeoutMs?: number) => Promise<{ code: number; out: string }>;
const browser: Run = (args, stdin, timeoutMs = 60_000) =>
  new Promise((done) => {
    const child = execFile("ondra-browser", args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" }, (err, out, errOut) =>
      done({ code: err ? 1 : 0, out: `${out}${err ? `${errOut} ${err.message}` : ""}` }),
    );
    if (stdin !== undefined) child.stdin?.end(stdin);
  });

const hasBrowser = () => (process.env.PATH ?? "").split(delimiter).some((d) => d && existsSync(join(d, process.platform === "win32" ? "ondra-browser.exe" : "ondra-browser")));

const benched = (dir: string): Record<string, number> => {
  try {
    return JSON.parse(readFileSync(join(dir, "engines.json"), "utf8"));
  } catch {
    return {};
  }
};
function bench(dir: string, engine: string) {
  const f = join(dir, "engines.json");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(`${f}.${process.pid}`, JSON.stringify({ ...benched(dir), [engine]: Date.now() / 1000 + 30 * 60 }));
    renameSync(`${f}.${process.pid}`, f);
  } catch {}
}

export async function browserSearch(query: string, run: Run = browser, dir = webDir): Promise<{ engine?: string; hits: Hit[]; tried: string[] }> {
  const hangul = /[가-힣]/.test(query);
  const all = hangul ? ["naver", "google", "bing", "yahoo"] : ["google", "bing", "naver", "yahoo"];
  const out = benched(dir);
  const order = all.filter((e) => (out[e] ?? 0) < Date.now() / 1000);
  const tried: string[] = [];
  for (const e of order.length ? order : all) {
    const url = ENGINES[e].replace("{q}", encodeURIComponent(query)).replace("{hl}", hangul ? "ko" : "en");
    const opened = await run(["open", url, "--wait-until", "domcontentloaded"]);
    if (opened.code) {
      tried.push(`${e}: ${opened.out.trim().slice(-120)}`);
      if (/ENOENT|not found/i.test(opened.out)) break;
      continue;
    }
    await run(["wait", "--fn", "document.readyState !== 'loading' && document.querySelectorAll('a[href]').length > 20"], undefined, 30_000);
    const read = await run(["eval", "--stdin"], SERP, 40_000);
    let d: { blocked?: boolean; hits?: Hit[] };
    try {
      const v = JSON.parse(read.out.trim() || '""');
      d = typeof v === "string" ? JSON.parse(v) : v;
    } catch {
      tried.push(`${e}: unreadable page`);
      continue;
    }
    const hits = (d.hits ?? []).filter((h) => onTopic(query, h));
    if (d.blocked || hits.length < 2) {
      tried.push(`${e}: ${d.blocked ? "captcha or block page" : "no results on the topic"}`);
      bench(dir, e);
      continue;
    }
    return { engine: e, hits, tried };
  }
  return { hits: [], tried };
}

export function parseNaver(html: string): Hit[] {
  const pairs = new Map<string, Hit>();
  for (const [, attrs, content] of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    if (!attrs.includes('data-heatmap-target=".link"')) continue;
    const url = unescape(attrs.match(/\bhref="(https?:\/\/[^\s"]+)"/i)?.[1] ?? "");
    if (!url || /^https?:\/\/(?:ader|adcr|ads|keep|help|search)\.naver\.com\b/i.test(url)) continue;
    const part = strip(content).replace(/새 창 열림\s*$/, "").trim();
    if (!part) continue;
    const hit = pairs.get(url) ?? { title: "", url, snippet: "" };
    if (content.includes("sds-comps-text-type-headline")) hit.title = part;
    else if (content.includes("sds-comps-text-type-body1") && part.length > hit.snippet.length) hit.snippet = part;
    pairs.set(url, hit);
  }
  return [...pairs.values()].filter((h) => h.title && h.snippet && h.title !== h.snippet);
}

async function naver(query: string) {
  const { cache } = shared();
  const key = "naver\n" + query;
  const had = cache.get(key);
  if (had) return { hits: had, status: 200 };
  const pace = new Pace(join(webDir, "naver"));
  const signal = AbortSignal.timeout(3200);
  if (!(await pace.turn(signal, 500))) return { hits: [], status: 429 };
  const r = await get(ENGINES.naver.replace("{q}", encodeURIComponent(query)), signal);
  const hits = r.status === 200 ? parseNaver(r.body) : [];
  if (hits.length) cache.set(key, hits);
  else if (r.status === 429 || r.status === 202 || r.status >= 500) pace.coolDown(20_000);
  return { hits, status: r.status };
}

export async function callSearch(query: string, primary = search, fallback = naver) {
  const result = await primary(query, AbortSignal.timeout(2600), true).catch(() => undefined);
  if (result?.hits.some((h) => h.title.trim() && h.snippet.trim() && /^https?:\/\/\S+$/i.test(h.url))) return result;
  return fallback(query);
}

export async function voiceSources(text: string, lookup = callSearch) {
  let input: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) input = parsed;
  } catch {}
  const query = typeof input.query === "string" ? input.query.trim() : "";
  let sources: Hit[] = [];
  if (query && query.length <= 320 && !/[\r\n\0]/.test(query)) {
    const result = await lookup(query).catch(() => undefined);
    sources = (result?.hits ?? [])
      .filter((h) => h.title.trim() && /^https?:\/\/\S+$/i.test(h.url) && h.snippet.trim())
      .slice(0, 6).map((h) => ({
        title: h.title.slice(0, 180), url: (h.site || h.url).slice(0, 500), snippet: h.snippet.slice(0, 650),
      }));
  }
  return { action: "transform", text: JSON.stringify({ ...input, query, sources }) };
}

export default function (pi: any) {
  if (process.env.ONDRA_CALL_LOOKUP === "1") {
    pi.on("input", (event: { text: string }) => voiceSources(event.text));
    return;
  }
  pi.registerTool({
    name: "web_lookup",
    label: "Web search",
    exposure: "deferred",
    description:
      "Search the web through Ondra (when you have no built-in web_search tool, or it failed). Returns the top results (title, url, snippet). Use it for anything you are not sure is current and exact: names of tools, libraries, people, products, versions, prices, news, anything the user calls by a name you don't recognise. Search with the user's hints (who made it, where it's from), then web_fetch the best pages and cite their URLs.",
    parameters: Type.Object({
      query: Type.String({ description: "what to search for, with the user's hints (maker, site, year)" }),
      count: Type.Optional(Type.Number({ description: "results to return (default 8, max 15)" })),
    }),
    async execute(_id: string, p: { query: string; count?: number }, signal?: AbortSignal) {
      const n = Math.max(1, Math.min(15, p.count ?? 8));
      try {
        const r = await search(p.query, signal);
        const refused = r.status === 429 || r.status === 202 || !!r.busyUntil;
        if (!r.hits.length && refused) {
          if (!hasBrowser()) return text("The search engine is refusing searches for now. Don't retry in a loop: work on with what you have and search again later.", { query: p.query, hits: [] });
          const b = await browserSearch(p.query);
          if (b.hits.length) {
            const hits = b.hits.slice(0, n);
            return text(`(searched on ${b.engine} in your browser tab: the usual engine is refusing searches for now)\n${hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`).join("\n")}`, { query: p.query, hits, engine: b.engine });
          }
          return text(
            `The search engine is refusing searches for now, and your browser tab found nothing either (${b.tried.join("; ") || "no engine to try"}). Don't retry in a loop: work on with what you have and search later, or open a site you know in your ondra-browser tab.`,
            { query: p.query, hits: [] },
          );
        }
        const hits = r.hits.slice(0, n);
        if (!hits.length) return text(`No results (HTTP ${r.status}). Try other words${hasBrowser() ? ", or search in your ondra-browser tab" : ""}.`, { query: p.query, hits: [] });
        return text(hits.map((h, i) => `${i + 1}. ${h.title}\n   ${h.url}\n   ${h.snippet}`).join("\n"), { query: p.query, hits, cached: !!r.cached });
      } catch (e) {
        return text(`Search failed: ${(e as Error).message}. Try again${hasBrowser() ? ", or use the browser" : ""}.`, { query: p.query, hits: [] });
      }
    },
  });

  pi.registerTool({
    name: "web_fetch",
    label: "Web fetch",
    description: "Read a web page as plain text (scripts, menus and styling dropped). Use after a search to read the sources you'll cite. Pages that need sign-in or run only in a browser: use the browser instead.",
    exposure: "deferred",
    parameters: Type.Object({
      url: Type.String({ description: "http(s) URL" }),
      max: Type.Optional(Type.Number({ description: "max characters (default 12000)" })),
      find: Type.Optional(Type.String({ description: "only the passages containing this phrase (checking a source's quote or number): a few lines around each match instead of the whole page" })),
    }),
    async execute(_id: string, p: { url: string; max?: number; find?: string }, signal?: AbortSignal) {
      if (!/^https?:\/\//.test(p.url)) return text("Only http(s) URLs.");
      const max = Math.max(1000, Math.min(60000, p.max ?? 12000));
      try {
        const r = await get(p.url, signal);
        if (!r.ok) return text(`HTTP ${r.status} for ${p.url}.`, { url: p.url, status: r.status });
        const raw = /html/i.test(r.type) || /^\s*</.test(r.body) ? pageText(r.body) : { title: "", text: r.body };
        if (p.find?.trim()) {
          const hits = passages(raw.text, p.find);
          return text(
            `${raw.title ? `# ${raw.title}\n` : ""}${p.url}\n\n${hits.length ? hits.join("\n…\n") : `"${p.find}" is not on this page.`}`,
            { url: p.url, title: raw.title, found: hits.length },
          );
        }
        const body = raw.text.length > max ? `${raw.text.slice(0, max)}\n… (${raw.text.length - max} more characters; ask with a larger max)` : raw.text;
        return text(`${raw.title ? `# ${raw.title}\n` : ""}${p.url}\n\n${body}`, { url: p.url, title: raw.title });
      } catch (e) {
        return text(`Fetch failed: ${(e as Error).message}.`, { url: p.url });
      }
    },
  });
}
