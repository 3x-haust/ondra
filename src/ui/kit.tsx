import { For, Show, type JSX } from "solid-js";
import { t } from "../i18n";
import { Icon } from "./Icon";
import { ctxFor, openMenuAt, type MenuEntry } from "./taskMenu";

export function Seg<T extends string | number | boolean>(props: {
  value: T | undefined;
  options: readonly (readonly [T, string])[];
  pick: (v: T) => void;
  sm?: boolean;
  tabs?: boolean;
  label?: string;
  class?: string;
}) {
  return (
    <div class={`seg ${props.class ?? ""}`} classList={{ sm: props.sm }} role={props.tabs ? "tablist" : "radiogroup"} aria-label={props.label}>
      <For each={props.options}>
        {([id, label]) => (
          <button
            type="button"
            role={props.tabs ? "tab" : "radio"}
            aria-selected={props.tabs ? props.value === id : undefined}
            aria-checked={props.tabs ? undefined : props.value === id}
            classList={{ on: props.value === id }}
            onClick={() => props.pick(id)}
          >
            {label}
          </button>
        )}
      </For>
    </div>
  );
}

export function MoreButton(props: { id: string; items: () => MenuEntry[]; label?: string; lg?: boolean; class?: string }) {
  return (
    <button
      class={`icon-btn ${props.class ?? ""}`}
      classList={{ sm: !props.lg, ctx: ctxFor() === props.id }}
      title={t("더 보기")}
      aria-label={props.label ?? t("더 보기")}
      aria-haspopup="menu"
      onClick={(e) => (e.stopPropagation(), openMenuAt(props.id, props.items, e.currentTarget.getBoundingClientRect(), e.detail === 0))}
    >
      <Icon name="more" size={16} />
    </button>
  );
}

export const Empty = (props: { children?: JSX.Element }) => <div class="pane-empty">{props.children}</div>;

export function Failed(props: { title: string; error?: string; retry?: () => void }) {
  return (
    <div class="pane-empty prv-err">
      <span>{props.title}</span>
      <Show when={props.error}>{(e) => <code title={e()}>{e().trim().split("\n").pop()}</code>}</Show>
      <Show when={props.retry}>{(f) => <button class="btn sm" onClick={() => f()()}>{t("다시 시도")}</button>}</Show>
    </div>
  );
}

export const GroupNote = (props: { children: JSX.Element }) => (
  <div class="set-group">
    <div class="empty-line">{props.children}</div>
  </div>
);
