import { createEffect, createSignal, For, on, onCleanup, onMount } from "solid-js";
import { Decoration, drawSelection, EditorView, GutterMarker, gutterLineClass, highlightSpecialChars, keymap, lineNumbers, WidgetType, type DecorationSet } from "@codemirror/view";
import { Compartment, EditorState, RangeSet, RangeSetBuilder, StateEffect, StateField, Text, type Extension } from "@codemirror/state";
import { LanguageDescription, syntaxHighlighting } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { defaultKeymap } from "@codemirror/commands";
import { Chunk } from "@codemirror/merge";
import { colors, theme } from "./codeTheme";
import { hiddenPart, stepChange, unchangedRegions, type Region } from "./diffModel";
import { weave } from "./weave";
import { lang, t } from "../i18n";

export interface DiffApi {
  next: () => void;
  prev: () => void;
  focus: () => void;
}

const diffTheme = EditorView.theme({
  ".cm-gutters": { backgroundColor: "var(--code-surface) !important" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px", minWidth: "4ch" },
  ".cm-cursorLayer": { display: "none" },
  ".cg-hidden": { height: "32px", padding: "0 6px", color: "var(--ink-4)", fontFamily: "var(--font)", fontSize: "var(--fs-xs)", lineHeight: "32px", cursor: "pointer", userSelect: "none" },
  ".cg-hidden:hover": { color: "var(--ink)" },
  ".cg-w-new": { backgroundColor: "var(--diff-add-strong)", textDecoration: "underline", textDecorationColor: "var(--ok-ink)", textDecorationThickness: "1px", textUnderlineOffset: "4px", borderRadius: "3px" },
  ".cm-line.cg-w-line": { backgroundColor: "var(--diff-add)" },
  ".cm-line.cg-w-top": { borderTopLeftRadius: "6px", borderTopRightRadius: "6px" },
  ".cm-line.cg-w-end": { borderBottomLeftRadius: "6px", borderBottomRightRadius: "6px" },
  ".cm-line.cg-w-over": { paddingTop: "16px" },
  "&.cg-wrap .cm-line.cg-w-over": { paddingTop: "0", lineHeight: "40px" },
  ".cg-w-old": { position: "relative", display: "inline-block", width: "0", height: "1em", verticalAlign: "baseline", userSelect: "none", cursor: "default" },
  ".cg-w-old > span": { position: "absolute", left: "0", bottom: "calc(100% + 2px)", lineHeight: "16px", whiteSpace: "pre", fontSize: "12px", color: "var(--bad-ink)", textDecoration: "line-through", textDecorationColor: "color-mix(in srgb, var(--bad-ink) 60%, transparent)" },
  ".cg-w-gone s": { textDecorationColor: "color-mix(in srgb, var(--bad-ink) 60%, transparent)" },
  ".cg-w-gone": { padding: "0 6px", color: "var(--bad-ink)", whiteSpace: "pre", overflow: "hidden", userSelect: "none", cursor: "default" },
  ".cm-gutterElement.cg-g-over": { paddingTop: "16px !important" },
  "&.cg-wrap .cm-gutterElement.cg-g-over": { paddingTop: "8px !important" },
  "&.cg-w-all .cm-content": { textDecoration: "line-through", textDecorationColor: "var(--bad-ink)", opacity: "0.6" },
  ".cg-w-gone > button": { padding: "0", border: "none", background: "transparent", color: "var(--ink-4)", font: "inherit", fontFamily: "var(--font)", fontSize: "var(--fs-xs)", cursor: "pointer" },
  ".cg-w-gone > button:hover": { color: "var(--ink)" },
});

class Hidden extends WidgetType {
  constructor(readonly i: number, readonly count: number, readonly open: (i: number) => void) {
    super();
  }
  eq(o: Hidden) {
    return o.i === this.i && o.count === this.count;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cg-hidden";
    el.textContent = t("⋯ {n}줄", { n: this.count });
    el.addEventListener("mousedown", (e) => (e.preventDefault(), this.open(this.i)));
    return el;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 32;
  }
}
const setHidden = StateEffect.define<DecorationSet>();
const hiddenField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (d, tr) => tr.effects.reduce((x, e) => (e.is(setHidden) ? e.value : x), d),
  provide: (f) => EditorView.decorations.from(f),
});

class ClassMarker extends GutterMarker {
  constructor(readonly elementClass: string) {
    super();
  }
}
const overClass = new ClassMarker("cg-g-over");

class Was extends WidgetType {
  constructor(readonly old: string) {
    super();
  }
  eq(o: Was) {
    return o.old === this.old;
  }
  toDOM() {
    const el = document.createElement("span");
    el.className = "cg-w-old";
    el.appendChild(document.createElement("span")).textContent = this.old;
    el.addEventListener("mousedown", (e) => e.preventDefault());
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
const FEW = 3;
class Gone extends WidgetType {
  constructor(readonly lines: string[]) {
    super();
  }
  eq(o: Gone) {
    return o.lines.join("\n") === this.lines.join("\n");
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "cg-w-gone";
    el.addEventListener("mousedown", (e) => e.preventDefault());
    const add = (l: string) => {
      const row = el.appendChild(document.createElement("div"));
      const lead = /^\s*/.exec(l)![0];
      row.append(lead || (l ? "" : " "));
      row.appendChild(document.createElement("s")).textContent = l.slice(lead.length);
    };
    const rest = this.lines.length > FEW ? this.lines.slice(FEW - 1) : [];
    this.lines.slice(0, this.lines.length - rest.length).forEach(add);
    if (rest.length) {
      const more = el.appendChild(document.createElement("button"));
      more.textContent = t("지운 줄 {n}개 더 보기", { n: rest.length });
      more.addEventListener("mousedown", (e) => e.preventDefault());
      more.addEventListener("click", () => (more.remove(), rest.forEach(add), view.requestMeasure()));
    }
    return el;
  }
  ignoreEvent() {
    return true;
  }
}
function wovenMarks(a: Text, b: Text, ranges: Lines[]): { marks: DecorationSet; over: RangeSet<GutterMarker> } {
  const over: [number, number][] = [];
  const out: ReturnType<Decoration["range"]>[] = [];
  const slice = (d: Text, from: number, to: number) => Array.from({ length: to - from }, (_, i) => d.line(from + i).text);
  for (const c of ranges) {
    const w = weave(slice(a, c.fromA, c.toA), slice(b, c.fromB, c.toB));
    w.lines.forEach((l, i) => {
      const line = b.line(c.fromB + i);
      if (l === "new") return void out.push(Decoration.line({ class: `cg-w-line${w.lines[i - 1] === "new" ? "" : " cg-w-top"}${w.lines[i + 1] === "new" ? "" : " cg-w-end"}` }).range(line.from));
      if (l.some((e) => e.old)) {
        over.push([c.fromB + i, c.fromB + i + 1]);
        out.push(Decoration.line({ class: "cg-w-over" }).range(line.from));
      }
      for (const e of l) {
        if (e.old) out.push(Decoration.widget({ widget: new Was(e.old), side: -1 }).range(line.from + e.from));
        if (e.to > e.from) out.push(Decoration.mark({ class: "cg-w-new" }).range(line.from + e.from, line.from + e.to));
      }
    });
    for (const g of w.gone) {
      const at = c.fromB + g.before;
      const last = at > b.lines;
      out.push(Decoration.widget({ widget: new Gone(g.lines), block: true, side: last ? 1 : -1 }).range(last ? b.length : b.line(at).from));
    }
  }
  return { marks: Decoration.set(out, true), over: onLines(b, over, overClass) };
}

interface Lines {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}
function lineRanges(chunks: readonly Chunk[], a: Text, b: Text): Lines[] {
  const first = (d: Text, p: number) => (p > d.length ? d.lines + 1 : d.lineAt(p).number);
  return chunks.map((c) => ({
    fromA: first(a, c.fromA),
    toA: c.toA > c.fromA ? a.lineAt(c.endA).number + 1 : first(a, c.fromA),
    fromB: first(b, c.fromB),
    toB: c.toB > c.fromB ? b.lineAt(c.endB).number + 1 : first(b, c.fromB),
  }));
}
function onLines(doc: Text, ranges: [number, number][], marker: GutterMarker): RangeSet<GutterMarker> {
  const b = new RangeSetBuilder<GutterMarker>();
  for (const [from, to] of ranges) for (let l = from; l < to && l <= doc.lines; l++) b.add(doc.line(l).from, doc.line(l).from, marker);
  return b.finish();
}
const docOf = (s: string) => Text.of(s.split("\n"));

interface RulerMark {
  top: number;
  height: number;
}

export function DiffEditor(props: {
  path: string;
  a: string;
  b: string;
  wrap: boolean;
  collapse: boolean;
  start?: "first" | "last";
  onCount?: (cur: number, total: number) => void;
  onEdge?: (dir: 1 | -1) => void;
  onEscape?: () => void;
  ref?: (api: DiffApi) => void;
}) {
  let host!: HTMLDivElement;
  let single: EditorView | undefined;
  let own: readonly Chunk[] = [];
  let before: Text | undefined;
  let regions: Region[] = [];
  let cur = -1;
  let moving = false;
  let shown = "";
  const grammar = new Compartment();
  const [marks, setMarks] = createSignal<RulerMark[]>([]);
  const [thumb, setThumb] = createSignal({ top: 0, height: 1 });

  const report = () => props.onCount?.(cur, own.length);

  function go(i: number) {
    const v = single;
    const c = own[i];
    if (!v || !c) return;
    cur = i;
    const pos = Math.min(c.fromB, v.state.doc.length);
    moving = true;
    v.dispatch({ selection: { anchor: pos } });
    moving = false;
    const s = v.scrollDOM;
    const block = v.lineBlockAt(pos);
    const box = s.getBoundingClientRect();
    s.scrollTop += v.documentTop + block.top + block.height / 2 - box.top - s.clientHeight / 2;
    report();
  }
  function step(dir: 1 | -1) {
    const v = single;
    if (!v) return;
    const starts = own.map((c) => v.state.doc.lineAt(Math.min(c.fromB, v.state.doc.length)).number);
    const line = v.state.doc.lineAt(v.state.selection.main.head).number;
    const i = stepChange(starts, line, dir, cur >= 0 ? cur : undefined);
    if (i === null) props.onEdge?.(dir);
    else go(i);
  }

  function paint() {
    if (!single || !before) return;
    const doc = single.state.doc;
    if (!regions.length && props.collapse) regions = unchangedRegions(lineRanges(own, before, doc), before.lines, doc.lines);
    const open = (i: number) => {
      regions = regions.map((x, j) => (j === i ? { ...x, top: x.len - x.bottom } : x));
      paint();
    };
    const out = new RangeSetBuilder<Decoration>();
    regions.forEach((x, i) => {
      const h = hiddenPart(x);
      if (!h) return;
      const first = x.b + h.from;
      const last = first + h.count - 1;
      if (first < 1 || last > doc.lines) return;
      out.add(doc.line(first).from, doc.line(last).to, Decoration.replace({ widget: new Hidden(i, h.count, open), block: true }));
    });
    single.dispatch({ effects: setHidden.of(out.finish()) });
  }

  const shared = (): Extension[] => [
    highlightSpecialChars(),
    drawSelection(),
    EditorState.readOnly.of(true),
    search({ top: true }),
    highlightSelectionMatches({ minSelectionLength: 2 }),
    keymap.of([...searchKeymap, { key: "Escape", run: () => (props.onEscape?.(), !!props.onEscape) }, ...defaultKeymap]),
    grammar.of([]),
    hiddenField,
    theme,
    diffTheme,
    syntaxHighlighting(colors),
    props.wrap ? EditorView.lineWrapping : [],
    EditorView.updateListener.of((u) => {
      if (u.selectionSet && !moving && cur >= 0) {
        cur = -1;
        report();
      }
      if (u.heightChanged || u.geometryChanged || u.viewportChanged) queueRuler();
    }),
  ];

  function build() {
    const same = shown === props.path;
    const old = same ? single : undefined;
    const top = old?.scrollDOM.scrollTop ?? 0;
    const head = old?.state.selection.main.head;
    const was = same ? cur : -1;
    const had = host.contains(document.activeElement);
    single?.destroy();
    cur = -1;
    regions = [];
    const b = docOf(props.b || props.a);
    before = props.a && props.b ? docOf(props.a) : undefined;
    own = before ? Chunk.build(before, b, { scanLimit: 2000, timeout: 400 }) : [];
    const r = before ? lineRanges(own, before, b) : [];
    const w = wovenMarks(before ?? b, b, r);
    const v = (single = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: b,
        extensions: [
          shared(),
          EditorView.decorations.of(w.marks),
          gutterLineClass.of(w.over),
          EditorView.editorAttributes.of({ class: `${props.wrap ? "cg-wrap" : ""} ${props.a && !props.b ? "cg-w-all" : ""}` }),
          lineNumbers(),
        ],
      }),
    }));
    if (props.collapse) paint();
    v.scrollDOM.addEventListener("scroll", queueRuler, { passive: true });
    const found = LanguageDescription.matchFilename(languages, props.path.split("/").pop() ?? "");
    void found?.load().then((support) => single === v && v.dispatch({ effects: grammar.reconfigure(support) }));
    shown = props.path;
    if (had) v.focus();
    if (same) {
      if (head !== undefined) {
        moving = true;
        v.dispatch({ selection: { anchor: Math.min(head, v.state.doc.length) } });
        moving = false;
      }
      cur = was < own.length ? was : -1;
      requestAnimationFrame(() => (v.scrollDOM.scrollTop = top));
      report();
    } else if (own.length) go(props.start === "last" ? own.length - 1 : 0);
    else report();
    queueRuler();
  }

  let rulerFrame = 0;
  function queueRuler() {
    if (!rulerFrame) rulerFrame = requestAnimationFrame(measureRuler);
  }
  function measureRuler() {
    rulerFrame = 0;
    if (!single) return;
    const v = single;
    const s = v.scrollDOM;
    const total = Math.max(s.scrollHeight, 1);
    setThumb({ top: s.scrollTop / total, height: Math.min(1, s.clientHeight / total) });
    const off = v.documentTop - s.getBoundingClientRect().top + s.scrollTop;
    const end = v.state.doc.length;
    setMarks(
      own.map((c) => {
        const t0 = v.lineBlockAt(Math.min(c.fromB, end)).top;
        const t1 = v.lineBlockAt(Math.min(Math.max(c.fromB, c.toB - 1), end)).bottom;
        return { top: (off + t0) / total, height: Math.max(t1 - t0, 0) / total };
      }),
    );
  }
  let rulerEl!: HTMLDivElement;
  function rulerDown(e: PointerEvent) {
    const s = single?.scrollDOM;
    if (!s || e.button !== 0) return;
    e.preventDefault();
    const r = rulerEl.getBoundingClientRect();
    const th = thumb();
    const y = (e.clientY - r.top) / r.height;
    const grab = y >= th.top && y <= th.top + th.height ? y - th.top : th.height / 2;
    const to = (cy: number) => (s.scrollTop = ((cy - r.top) / r.height - grab) * s.scrollHeight);
    to(e.clientY);
    const move = (m: PointerEvent) => to(m.clientY);
    const up = () => (window.removeEventListener("pointermove", move), window.removeEventListener("pointerup", up));
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  createEffect(on(() => [props.path, props.a, props.b, props.wrap, lang()], build));
  createEffect(
    on(
      () => props.collapse,
      (c) => {
        regions = [];
        if (c) paint();
        else single?.dispatch({ effects: setHidden.of(Decoration.none) });
        queueRuler();
      },
      { defer: true },
    ),
  );
  onMount(() => {
    const ro = new ResizeObserver(queueRuler);
    ro.observe(host);
    onCleanup(() => ro.disconnect());
  });
  props.ref?.({ next: () => step(1), prev: () => step(-1), focus: () => single?.focus() });
  onCleanup(() => {
    cancelAnimationFrame(rulerFrame);
    single?.destroy();
  });
  return (
    <div class="cg-de">
      <div class="cg-cm" ref={host} />
      <div class="cg-ruler" classList={{ all: thumb().height >= 0.999 }} ref={rulerEl} onPointerDown={rulerDown} aria-hidden="true">
        <For each={marks()}>{(m) => <span class="cg-rm" style={{ top: `${m.top * 100}%`, height: `max(2px, ${m.height * 100}%)` }} />}</For>
        <span class="cg-thumb" style={{ top: `${thumb().top * 100}%`, height: `${thumb().height * 100}%` }} />
      </div>
    </div>
  );
}
