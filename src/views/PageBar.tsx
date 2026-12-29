import { type JSX, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { paneCount } from "../state/ui";
import { tabsEnd } from "../state/panes";
import { SidebarToggle } from "./Sidebar";

export function PageBar(props: { place: string; class?: string; ref?: (el: HTMLElement) => void; children: JSX.Element }) {
  const bar = () => (
    <header class={`head ${props.class ?? ""}`} data-tauri-drag-region ref={(el) => props.ref?.(el)}>
      <SidebarToggle />
      {props.children}
    </header>
  );
  return (
    <Show when={paneCount() < 2 && tabsEnd()} fallback={bar()}>
      {(end) => <Portal mount={end()}><div class={`page-bar ${props.place}`}>{bar()}</div></Portal>}
    </Show>
  );
}
