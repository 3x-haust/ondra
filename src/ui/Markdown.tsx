import { Marked, type Tokens } from "marked";
import { rangeTilde } from "./markdownTilde";
import { cjkStrong } from "./markdownCjk";
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { fileSrc, inTauri } from "../lib/native";
import { srcOf, useHost } from "../engine/far";
import { linkTip } from "../lib/links";
import { linkMenu, openLink } from "./links";
import { previewFile } from "../state/ui";
import { openBoard, openDrawing, openImage } from "./Lightbox";
import { BoardView } from "./board/view";
import { composerFor } from "./QuoteBar";
import { safeSvg } from "./svgSafe";
import { langOf, tokenize, toHtml } from "./highlight";
import { t } from "../i18n";
import { drawMath, mathExtensions } from "./markdownMath";
import { footing } from "./markdownFooting";
import { drawMermaidIn, mermaidBlock } from "./markdownMermaid";
import { linkCards } from "./linkCard";
import { nextRender } from "./renderPace";

const GITHUB_IMG = /^https:\/\/(github\.com\/user-attachments\/|user-images\.githubusercontent\.com\/|private-user-images\.githubusercontent\.com\/|avatars\.githubusercontent\.com\/|raw\.githubusercontent\.com\/)/;

const make = (github: boolean) => new Marked({
  gfm: true,
  breaks: true,
  tokenizer: { del: rangeTilde, emStrong: cjkStrong },
  extensions: [...mathExtensions, footing],
  renderer: {
    html() {
      return "";
    },
    code({ text, lang, raw }: Tokens.Code) {
      if ((lang ?? "").trim().toLowerCase() === "board")
        return `<div class="md-board" data-n="${boardN++}"><pre hidden>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre></div>`;
      if ((lang ?? "").trim().toLowerCase() === "mermaid") return mermaidBlock(text, /(```|~~~)\s*$/.test(raw.trimEnd()) && raw.trimEnd().length > 3, t("그림 그리는 중"));
      if ((lang ?? "").trim().toLowerCase() !== "svg") return codeBlock(text, lang);
      const svg = safeSvg(text);
      if (svg) return `<figure class="md-svg" title="${t("크게 보기")}">${svg}</figure>`;
      return /<\/svg>/i.test(text) ? codeBlock(text, lang) : `<p class="md-svg-wait">${t("그림 그리는 중")}</p>`;
    },
    link({ href, text }: Tokens.Link) {
      const safe = /^https?:\/\//.test(href) || href.startsWith("/") ? href : "";
      if (!safe) return text;
      const n = /^\[?(\d{1,3})\]?$/.exec(text.trim());
      if (n && safe.startsWith("http")) return `<a class="md-cite" data-href="${encodeURI(safe)}">${n[1]}</a>`;
      const tip = inTauri && safe.startsWith("http") ? "" : linkTip(plain(safe), text);
      return `<a data-href="${encodeURI(safe)}"${tip ? ` title="${tip.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"` : ""}>${text}</a>`;
    },
    image({ href: raw, text }: Tokens.Image) {
      const href = plain(raw);
      const local = href.startsWith("/") && /\.(png|jpe?g|gif|webp|svg)$/i.test(href);
      if (github && GITHUB_IMG.test(href)) return `<img class="md-img md-remote" data-href="${encodeURI(href)}" src="${encodeURI(href)}" alt="${text.replace(/"/g, "")}" loading="lazy">`;
      return local ? `<img class="md-img" data-path="${encodeURI(href)}" src="${fileSrc(href)}" alt="${text.replace(/"/g, "")}">` : text;
    },
  },
});
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function codeBlock(text: string, lang: string | undefined) {
  const name = (lang ?? "").trim().split(/\s+/)[0] ?? "";
  const cls = name ? ` class="language-${esc(name)}"` : "";
  return `<div class="md-code"><div class="md-code-head"><span class="md-code-lang">${esc(name)}</span><button type="button" class="md-copy">${esc(t("복사"))}</button></div><pre><code${cls}>${esc(text)}</code></pre></div>`;
}
let boardN = 0;
const parked: { v: BoardView; timer: number }[] = [];
function park(v: BoardView) {
  parked.push({ v, timer: window.setTimeout(() => { const i = parked.findIndex((p) => p.v === v); if (i >= 0) parked.splice(i, 1); v.dispose(); }, 1500) });
}
function unpark(src: string): BoardView | undefined {
  const same = (a: string, b: string) => { const n = Math.min(a.length, b.length, 120); return n >= 8 && a.slice(0, n) === b.slice(0, n); };
  const i = parked.findIndex((p) => same(p.v.source, src));
  if (i < 0) return undefined;
  const [p] = parked.splice(i, 1);
  clearTimeout(p.timer);
  return p.v;
}
const md = make(false);
const mdGithub = make(true);

const spacedPaths = (t: string) => t.replace(/\]\((\/[^)\n<>]*\s[^)\n<>]*)\)/g, "](<$1>)");
const plain = (href: string) => { try { return decodeURI(href); } catch { return href; } };

export function Markdown(props: { text: string; class?: string; github?: boolean }) {
  const host = useHost();
  const onClick = (e: MouseEvent) => {
    const copy = (e.target as HTMLElement).closest("button.md-copy") as HTMLButtonElement | null;
    if (copy) {
      const code = copy.closest(".md-code")?.querySelector("pre > code")?.textContent ?? "";
      void navigator.clipboard.writeText(code.replace(/\n$/, "")).then(() => {
        copy.textContent = t("복사했어요");
        copy.classList.add("done");
        window.setTimeout(() => copy.isConnected && ((copy.textContent = t("복사")), copy.classList.remove("done")), 1500);
      });
      return;
    }
    const drawing = (e.target as HTMLElement).closest("figure.md-svg");
    if (drawing) return openDrawing(drawing.innerHTML);
    const remote = (e.target as HTMLElement).closest("img.md-remote") as HTMLImageElement | null;
    if (remote) return void openLink(decodeURI(remote.dataset.href ?? ""), { event: e });
    const img = (e.target as HTMLElement).closest("img[data-path]") as HTMLImageElement | null;
    if (img) return openImage(decodeURI(img.dataset.path ?? ""), [...(el?.querySelectorAll<HTMLImageElement>("img[data-path]") ?? [])].map((x) => decodeURI(x.dataset.path ?? "")), host());
    const a = (e.target as HTMLElement).closest("a[data-href]") as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault();
    const href = decodeURI(a.dataset.href ?? "");
    if (href.startsWith("/")) previewFile(href);
    else openLink(href, { event: e });
  };
  const onMenu = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a[data-href], img.md-remote") as HTMLElement | null;
    if (a) linkMenu(decodeURI(a.dataset.href ?? ""))(e);
  };
  let el!: HTMLDivElement;
  const boards = new Map<number, BoardView>();
  onCleanup(() => boards.forEach((b) => park(b)));
  const [text, setText] = createSignal(props.text);
  let readyAt = 0;
  let began = 0;
  let pending: number | undefined;
  createEffect(on(() => props.text, (v) => {
    clearTimeout(pending);
    const wait = readyAt - performance.now();
    if (wait <= 0) setText(v);
    else pending = window.setTimeout(() => setText(props.text), wait);
  }, { defer: true }));
  onCleanup(() => clearTimeout(pending));
  onMount(() => linkCards(el));
  const html = () => {
    boardN = 0;
    began = performance.now();
    return (props.github ? mdGithub : md).parse(spacedPaths(text()), { async: false }) as string;
  };
  createEffect(() => {
    void text();
    queueMicrotask(() => {
      if (el) (drawMath(el), drawMermaidIn(el));
      for (const img of el?.querySelectorAll<HTMLImageElement>("img.md-remote") ?? []) {
        const swap = () => {
          const a = document.createElement("a");
          a.dataset.href = img.dataset.href ?? "";
          a.textContent = img.alt || t("사진");
          img.replaceWith(a);
        };
        if (img.complete && !img.naturalWidth) swap();
        else img.addEventListener("error", swap, { once: true });
      }
      const here = new Set<number>();
      for (const spot of el?.querySelectorAll<HTMLElement>("div.md-board") ?? []) {
        const n = Number(spot.dataset.n);
        here.add(n);
        const src = spot.querySelector("pre")?.textContent ?? "";
        let v = boards.get(n);
        if (!v) {
          v = unpark(src);
          if (!v) {
            const made: BoardView = new BoardView({
              onExpand: (src) => openBoard(src, (text) => composerFor(made.root)?.quote(text)),
              onAsk: (text) => composerFor(made.root)?.quote(text),
            });
            v = made;
          }
          boards.set(n, v);
        }
        spot.replaceWith(v.root);
        v.update(src);
      }
      for (const [n, v] of boards) if (!here.has(n)) (park(v), boards.delete(n));
      for (const code of el?.querySelectorAll<HTMLElement>("pre > code[class*='language-']") ?? []) {
        const lang = langOf(/language-([\w+-]+)/.exec(code.className)?.[1] ?? "");
        const src = code.textContent ?? "";
        void tokenize(src.replace(/\n$/, ""), lang).then((t) => {
          if (t && code.isConnected && code.textContent === src) {
            code.innerHTML = toHtml(t);
            code.classList.add("tk-on");
          }
        });
      }
      const now = performance.now();
      readyAt = nextRender(now, now - began);
    });
  });
  createEffect(() => {
    void text();
    const h = host();
    if (!h || !el) return;
    for (const img of el.querySelectorAll<HTMLImageElement>("img.md-img[data-path]")) {
      const s = srcOf(decodeURI(img.dataset.path ?? ""), h);
      if (!s) img.removeAttribute("src");
      else if (img.getAttribute("src") !== s) img.src = s;
    }
  });
  return <div ref={el} class={`md ${props.class ?? ""}`} onClick={onClick} onContextMenu={onMenu} innerHTML={html()} />;
}
