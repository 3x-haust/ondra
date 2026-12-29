import { createEffect, createMemo, For, on, Show } from "solid-js";
import { t } from "../i18n";
import { toast } from "../state/ui";
import { Icon } from "./Icon";

const MARK = /^(\s*)([✓✔√]|[✗✘×✖]|❯|>|\$|➜)(?=\s)/;
const tone = (m: string) => (/[✓✔√]/.test(m) ? "ok" : /[✗✘×✖]/.test(m) ? "bad" : "dim");
const fails = (line: string) => /^\s*(FAIL|Error:|error\b|ERR!|AssertionError|##\[error\])/.test(line);

export function Term(props: { text: string; end?: string; bad?: boolean; empty: string; class?: string }) {
  let box!: HTMLPreElement;
  const lines = createMemo(() => (props.text.trim() ? props.text.replace(/\s+$/, "").replace(/^\n+/, "").split("\n") : []));
  createEffect(on(lines, () => queueMicrotask(() => box && (box.scrollTop = box.scrollHeight))));
  const copy = () => void navigator.clipboard.writeText(props.text).then(() => toast(t("복사했어요")));
  return (
    <div class={`term ${props.class ?? ""}`}>
      <Show when={lines().length} fallback={<p class="term-empty">{props.empty}</p>}>
        <pre ref={box}>
          <For each={lines()}>
            {(l) => {
              const m = MARK.exec(l);
              return <div class={fails(l) ? "bad" : undefined}>{m ? <>{m[1]}<i data-tone={tone(m[2])}>{m[2]}</i>{l.slice(m[0].length)}</> : l || " "}</div>;
            }}
          </For>
        </pre>
        <button class="icon-btn sm term-copy" title={t("복사")} aria-label={t("복사")} onClick={copy}><Icon name="copy" size={14} /></button>
      </Show>
      <Show when={props.end}><p class="term-end" classList={{ bad: !!props.bad }}>{props.end}</p></Show>
    </div>
  );
}
