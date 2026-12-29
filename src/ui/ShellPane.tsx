import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { Shell, Task } from "../state/types";
import { activeTab, agentShells, panelAim, setAgentShells } from "../state/ui";
import { compact, now, short } from "./bits";
import { Fold } from "./Fold";
import { Icon } from "./Icon";
import { holdShell, type ShellPlace } from "./shells";
import { t } from "../i18n";

const AIM_MS = 700;

function Screen(props: { tab: number; place: ShellPlace }) {
  let host!: HTMLDivElement;
  onMount(() => {
    const live = holdShell(host, props.tab, props.place);
    createEffect(on(panelAim, (a) => a.kind === "terminal" && Date.now() - a.at < AIM_MS && live.focus()));
    onCleanup(live.release);
  });
  return <div class="term-screen" ref={host} />;
}

function Ran(props: { s: Shell }) {
  const [open, setOpen] = createSignal(!props.s.endedAt);
  let pre: HTMLPreElement | undefined;
  createEffect(on(() => props.s.tail, () => queueMicrotask(() => pre && (pre.scrollTop = pre.scrollHeight))));
  return (
    <div class="ran" classList={{ bad: props.s.ok === false }}>
      <button class="ran-head" aria-expanded={open()} onClick={() => setOpen(!open())}>
        <Show when={props.s.endedAt} fallback={<span class="tk-run" />}>
          <Icon name={props.s.ok === false ? "x" : "check"} size={13} />
        </Show>
        <code title={props.s.command}>{props.s.command}</code>
        <span class="ran-time">{props.s.endedAt ? short(props.s.endedAt - props.s.startedAt) : compact(now() - props.s.startedAt)}</span>
      </button>
      <Fold open={open()}>
        <pre class="ran-out selectable" ref={pre}>{props.s.tail.replace(/^\n+/, "").trimEnd() || (props.s.endedAt ? t("출력 없음") : t("출력 대기 중"))}</pre>
      </Fold>
    </div>
  );
}

export function ShellPane(props: { t?: Task; place: ShellPlace }) {
  const all = () => [...(props.t?.shells ?? [])].reverse().sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt));
  const going = () => all().filter((s) => !s.endedAt);
  const key = () => `${activeTab()}\n${props.place.space}\n${props.place.host ?? ""}\n${props.place.dir}`;
  onCleanup(() => setAgentShells(false));
  return (
    <div class="term-pane">
      <Show when={key()} keyed>
        <Screen tab={activeTab()} place={props.place} />
      </Show>
      <Show when={all().length}>
        <section class="rans" classList={{ open: agentShells() }}>
          <button class="rans-head" aria-expanded={agentShells()} onClick={() => setAgentShells(!agentShells())}>
            <Show when={going().length} fallback={<Icon name="shell" size={14} />}><span class="tk-run" /></Show>
            <span class="rans-what">{going().length ? going()[0].command : t("에이전트가 실행한 명령")}</span>
            <span class="rans-n">{all().length}</span>
            <Icon name="chevron" size={12} class="rans-chev" />
          </button>
          <Fold open={agentShells()}>
            <div class="rans-list"><For each={all()}>{(s) => <Ran s={s} />}</For></div>
          </Fold>
        </section>
      </Show>
    </div>
  );
}
