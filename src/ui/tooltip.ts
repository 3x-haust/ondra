type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

const WAIT = 600;
const SLOW = 1100;
const WARM = 300;
const GAP = 6;
const EDGE = 8;

type Side = "below" | "above" | "right";

export function placeTip(at: Rect, tip: { width: number; height: number }, view: { width: number; height: number }, side: Side = "below"): { left: number; top: number; above: boolean } {
  if (side === "right" && at.right + GAP + tip.width <= view.width - EDGE) {
    const mid = at.top + at.height / 2 - tip.height / 2;
    return { left: Math.round(at.right + GAP), top: Math.round(Math.min(Math.max(EDGE, mid), view.height - EDGE - tip.height)), above: false };
  }
  const room = at.top - GAP - tip.height >= EDGE;
  const above = room && (side === "above" || at.bottom + GAP + tip.height > view.height - EDGE);
  const top = above ? at.top - GAP - tip.height : at.bottom + GAP;
  const left = Math.min(Math.max(EDGE, at.left + at.width / 2 - tip.width / 2), Math.max(EDGE, view.width - EDGE - tip.width));
  return { left: Math.round(left), top: Math.round(top), above };
}

const KEYS = /^(.*?)\s*\(?((?:[⌃⌥⇧⌘]+[^\s()]{1,6})|(?:(?:Ctrl|Alt|Shift|Win)\+[^\s()]+)|esc|[⏎↵←→])\)?$/i;

export function splitKeys(text: string): { label: string; keys: string } {
  const m = text.includes("\n") ? null : KEYS.exec(text);
  if (!m || !m[1].trim()) return { label: text, keys: "" };
  return { label: m[1].trim(), keys: m[2].replace("⏎", "↵").replace(/^esc$/i, "Esc") };
}

const sideOf = (el: Element): Side => (el.closest(".sb-rail") ? "right" : el.closest(".composer, .ctray, .status-line, .dock") ? "above" : "below");

const flat = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export function repeats(shown: string, tip: string): boolean {
  const seen = flat(shown);
  return !!seen && tip.split(/\s·\s|\n/).every((x) => seen.includes(flat(x)));
}

const clipped = (el: Element) => [el, ...el.querySelectorAll("*")].some((x) => x instanceof HTMLElement && x.scrollWidth > x.clientWidth + 1 && getComputedStyle(x).textOverflow === "ellipsis");

function tipOf(target: EventTarget | null): { el: Element; text: string } | undefined {
  if (!(target instanceof Element)) return undefined;
  const el = target.closest("[title], [data-tip-title]");
  if (el) {
    const text = (el.getAttribute("title") ?? el.getAttribute("data-tip-title") ?? "").trim();
    if (text) return { el, text };
  }
  for (let g: Element | null = target; g && g instanceof SVGElement; g = g.parentElement) {
    const t = [...g.children].find((c) => c.tagName.toLowerCase() === "title");
    if (t?.textContent?.trim()) return { el: g, text: t.textContent.trim() };
  }
  return undefined;
}

let installed = false;

export function installTooltips() {
  if (installed || typeof document === "undefined") return;
  installed = true;
  const box = document.createElement("div");
  box.className = "app-tip";
  box.setAttribute("role", "tooltip");
  box.hidden = true;
  document.body.append(box);

  let cur: Element | undefined;
  let timer = 0;
  let hiddenAt = 0;
  let pressed: Element | undefined;

  const restore = () => {
    if (cur && cur.hasAttribute("data-tip-title")) {
      if (!cur.hasAttribute("title")) cur.setAttribute("title", cur.getAttribute("data-tip-title")!);
      cur.removeAttribute("data-tip-title");
    }
  };
  const hide = () => {
    clearTimeout(timer);
    if (!box.hidden) hiddenAt = performance.now();
    box.hidden = true;
    restore();
    cur = undefined;
  };
  const show = (el: Element, text: string) => {
    if (!el.isConnected) return;
    const { label, keys } = splitKeys(text);
    box.replaceChildren(Object.assign(document.createElement("span"), { textContent: label }));
    if (keys) box.append(Object.assign(document.createElement("kbd"), { textContent: keys }));
    box.hidden = false;
    box.style.left = "0px";
    box.style.top = "0px";
    const r = el.getBoundingClientRect();
    const p = placeTip(r, box.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, sideOf(el));
    box.style.left = `${p.left}px`;
    box.style.top = `${p.top}px`;
    box.classList.toggle("above", p.above);
  };

  document.addEventListener(
    "pointerover",
    (e) => {
      if (e.pointerType === "touch") return;
      const t = tipOf(e.target);
      if (t?.el === cur || (t && t.el === pressed)) return;
      pressed = undefined;
      const words = t?.el instanceof HTMLElement ? t.el.innerText.trim() : "";
      const warm = !words && (!box.hidden || performance.now() - hiddenAt < WARM);
      hide();
      if (!t) return;
      cur = t.el;
      if (t.el.hasAttribute("title")) {
        t.el.setAttribute("data-tip-title", t.el.getAttribute("title")!);
        t.el.removeAttribute("title");
      }
      if (words && repeats(words, splitKeys(t.text).label) && !clipped(t.el)) return;
      if (warm) show(t.el, t.text);
      else timer = window.setTimeout(() => cur === t.el && show(t.el, t.text), words ? SLOW : WAIT);
    },
    true,
  );
  document.addEventListener(
    "pointerout",
    (e) => {
      if (cur && !(e.relatedTarget instanceof Node && cur.contains(e.relatedTarget))) hide();
    },
    true,
  );
  document.addEventListener("pointerdown", (e) => (pressed = tipOf(e.target)?.el), true);
  for (const ev of ["pointerdown", "keydown", "wheel"]) document.addEventListener(ev, hide, true);
  window.addEventListener("scroll", hide, true);
  window.addEventListener("blur", hide);
}
