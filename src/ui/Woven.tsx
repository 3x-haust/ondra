import { createMemo, createResource, For, type JSX, Show } from "solid-js";
import { t } from "../i18n";
import type { Line } from "./diffModel";
import { langOf, tokenize, type Tok } from "./highlight";
import { Icon } from "./Icon";
import { weave, type Edit } from "./weave";

interface Row {
  l: Line;
  k: number;
  kind: "ctx" | "new" | "edit" | "gone";
  edits: Edit[];
  was?: Line;
}

export function wovenRows(lines: Line[]): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < lines.length; ) {
    if (lines[i].kind === "ctx") {
      out.push({ l: lines[i], k: i++, kind: "ctx", edits: [] });
      continue;
    }
    const dels: number[] = [];
    const adds: number[] = [];
    for (; i < lines.length && lines[i].kind !== "ctx"; i++) (lines[i].kind === "del" ? dels : adds).push(i);
    const w = weave(dels.map((k) => lines[k].text), adds.map((k) => lines[k].text));
    let d = 0;
    for (let j = 0; j <= adds.length; j++) {
      for (const g of w.gone) if (g.before === j) for (const _ of g.lines) out.push({ l: lines[dels[d]], k: dels[d++], kind: "gone", edits: [] });
      if (j === adds.length) break;
      const edits = w.lines[j];
      const row = { l: lines[adds[j]], k: adds[j] };
      out.push(edits === "new" ? { ...row, kind: "new", edits: [] } : { ...row, kind: "edit", edits, was: lines[dels[d++]] });
    }
  }
  return out;
}

const indent = (text: string) => {
  const lead = /^[ \t]*/.exec(text)?.[0] ?? "";
  return Math.min(40, [...lead].reduce((n, c) => n + (c === "\t" ? 2 : 1), 0));
};
const LONG = 24;

export function CodeText(props: { text: string; toks?: Tok[]; edits?: Edit[] }) {
  const parts = () => {
    const toks = props.toks ?? [{ text: props.text }];
    const cut = (from: number, to: number) => {
      let at = 0;
      return toks.flatMap((x) => {
        const a = Math.max(from, at) - at;
        const b = Math.min(to, at + x.text.length) - at;
        at += x.text.length;
        return b > a ? [{ ...x, text: x.text.slice(a, b) }] : [];
      });
    };
    const out: { toks: Tok[]; edit?: Edit }[] = [];
    let at = 0;
    for (const e of props.edits ?? []) out.push({ toks: cut(at, e.from) }, { toks: cut(e.from, e.to), edit: e }), (at = e.to);
    return [...out, { toks: cut(at, props.text.length) }];
  };
  const tok = (x: Tok) => (x.c ? <span class="tk" style={{ color: x.c, "--d": x.d ?? x.c }}>{x.text}</span> : x.text);
  const now = (p: { toks: Tok[] }) => <Show when={p.toks.length}><span class="wv-new">{p.toks.map(tok)}</span></Show>;
  return (
    <span class="dv-code" style={{ "--ind": `${indent(props.text)}ch` }}>
      <For each={parts()}>
        {(p) => (
          <Show when={p.edit} fallback={p.toks.map(tok)}>
            {(e) => (
              <Show when={e().old && e().old.length <= LONG && p.toks.length} fallback={<><Show when={e().old}><s class="wv-was">{e().old}</s></Show>{now(p)}</>}>
                <span class="wv-at"><s class="wv-was">{e().old}</s></span>{now(p)}
              </Show>
            )}
          </Show>
        )}
      </For>
      <Show when={!props.text}>{" "}</Show>
    </span>
  );
}

export function useToks(hunks: () => Line[][] | false, path: () => string) {
  const [toks] = createResource(
    () => {
      const h = hunks();
      return h && ([h, path()] as const);
    },
    async ([h, p]) => {
      const all = await tokenize(h.flatMap((x) => x.map((l) => l.text)).join("\n"), langOf(p));
      if (!all) return null;
      let k = 0;
      return h.map((x) => x.map(() => all[k++]));
    },
  );
  return toks;
}

export function Woven(props: { lines: Line[]; toks?: (Tok[] | undefined)[]; fresh?: boolean; annot?: (l: Line) => JSX.Element | undefined; pick?: (l: Line) => void }) {
  const rows = createMemo(() => wovenRows(props.lines));
  return (
    <For each={rows()}>
      {(r) => (
        <>
          <div class={`dv-row ${props.fresh ? "ctx" : r.kind}`}>
            <span class="dv-num">
              {r.kind === "gone" ? "" : r.l.new}
              <Show when={props.pick}>{(pick) => <button class="dv-say" title={t("이 줄에 코멘트")} aria-label={t("이 줄에 코멘트")} onClick={() => pick()(r.l)}><Icon name="plus" size={12} /></button>}</Show>
            </span>
            <Show when={r.kind !== "gone"} fallback={<span class="dv-code" style={{ "--ind": `${indent(r.l.text)}ch` }}>{/^\s*/.exec(r.l.text)![0]}<s class="wv-was">{r.l.text.trimStart()}</s></span>}>
              <CodeText text={r.l.text} toks={props.toks?.[r.k]} edits={r.edits} />
            </Show>
          </div>
          <Show when={r.was}>{(l) => props.annot?.(l())}</Show>
          {props.annot?.(r.l)}
        </>
      )}
    </For>
  );
}
