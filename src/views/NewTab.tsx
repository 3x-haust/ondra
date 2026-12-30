import { matchFiles, pageOf } from "../lib/findPlace";
import { createEffect, createMemo, createResource, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { Task } from "../state/types";
import { artifacts, kindOf, loadArtifacts } from "../state/artifacts";
import { openPanel, panelAim, previewFile, turnPanelTab, type PanelTab } from "../state/ui";
import { shortcutHint, type ShortcutId } from "../lib/shortcuts";
import { listFiles } from "../engine/far";
import { ago } from "../ui/bits";
import { Icon } from "../ui/Icon";
import { hasApp } from "../state/shelf";
import { openInside } from "../ui/links";
import type { ShellPlace } from "../ui/shells";
import { t } from "../i18n";
import { MoreButton } from "../ui/kit";

export interface Tool {
  kind: PanelTab;
  label: string;
  icon: string;
  keys?: ShortcutId;
  job?: boolean;
}
const FIRST: PanelTab[] = ["terminal", "side", "browser", "files", "changes", "artifacts"];
const FIRST_IN_MAIN: PanelTab[] = ["terminal", "side", "browser", "device"];

const nameOf = (path: string) => path.split("/").pop() ?? path;
const dirOf = (path: string) => path.split("/").slice(0, -1).join("/");

export function NewTab(props: { t?: Task; place: ShellPlace; tools: Tool[] }) {
  let input!: HTMLInputElement;
  const [text, setText] = createSignal("");
  const [at, setAt] = createSignal(0);
  const [asked, setAsked] = createSignal(false);
  const searchable = () => !!props.t || !props.place.host || hasApp(props.place.host);
  const [files] = createResource(
    () => (asked() && searchable() ? `${props.place.host ?? ""}\n${props.place.dir}` : false),
    () => listFiles(props.place.host, props.place.dir).catch(() => [] as string[]),
  );
  const page = () => pageOf(text());
  type Hit = { icon: string; name: string; sub?: string; run: () => void };
  const hits = createMemo((): Hit[] => {
    const url = page();
    return [
      ...(url ? [{ icon: "globe", name: text().trim(), run: () => openInside(url) }] : []),
      ...matchFiles(files.latest ?? [], text()).map((f) => ({
        icon: "file",
        name: nameOf(f),
        sub: dirOf(f),
        run: () => (props.t ? openPanel("files", f) : previewFile(`${props.place.dir}/${f}`)),
      })),
    ];
  });
  createEffect(on(text, () => setAt(0)));
  createEffect(on(panelAim, (a) => {
    if (a.kind !== "new" || Date.now() - a.at > 700) return;
    const f = requestAnimationFrame(() => input?.focus({ preventScroll: true }));
    onCleanup(() => cancelAnimationFrame(f));
  }));
  createEffect(on(() => props.t?.id, (id) => id && void loadArtifacts(id)));
  const usable = () => props.tools.filter((x) => (x.kind === "terminal" ? !!props.t || !props.place.host || hasApp(props.place.host) : !x.job || props.t));
  const first = () => (props.t ? FIRST : FIRST_IN_MAIN).flatMap((k) => usable().find((x) => x.kind === k) ?? []);
  const rest = () => usable().filter((x) => x.kind !== "preview" && !first().includes(x));
  const made = () => [...(props.t ? (artifacts[props.t.id] ?? []) : [])].sort((a, b) => b.modified - a.modified).slice(0, 5);
  const menu = () => rest().map((x) => ({ id: x.kind, label: t(x.label), icon: x.icon, kbd: x.keys && shortcutHint(x.keys), run: () => turnPanelTab(x.kind) }));
  return (
    <div class="nt">
      <div class="nt-in">
        <label class="nt-find">
          <Icon name="search" size={16} />
          <input
            ref={input}
            value={text()}
            spellcheck={false}
            placeholder={searchable() ? t("파일 찾기 또는 주소 입력") : t("주소 입력")}
            aria-label={searchable() ? t("파일 찾기 또는 주소 입력") : t("주소 입력")}
            onFocus={() => setAsked(true)}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.isComposing) return;
              const n = hits().length;
              if (e.key === "Enter") (e.preventDefault(), hits()[at()]?.run());
              else if (e.key === "ArrowDown" && n) (e.preventDefault(), setAt((at() + 1) % n));
              else if (e.key === "ArrowUp" && n) (e.preventDefault(), setAt((at() - 1 + n) % n));
              else if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), text() ? setText("") : input.blur());
            }}
          />
        </label>
        <Show
          when={!text().trim()}
          fallback={
            <div class="nt-list" role="listbox" aria-label={t("찾은 것")}>
              <For each={hits()} fallback={<p class="nt-none">{files.loading ? t("찾는 중…") : t("찾는 파일이 없어요")}</p>}>
                {(h, i) => (
                  <button class="nt-row" role="option" aria-selected={at() === i()} classList={{ on: at() === i() }} onPointerMove={() => setAt(i())} onClick={h.run}>
                    <Icon name={h.icon} size={16} />
                    <span class="nt-name">{h.name}</span>
                    <Show when={h.sub}><span class="nt-sub">{h.sub}</span></Show>
                  </button>
                )}
              </For>
            </div>
          }
        >
          <section>
            <h2>
              <span>{t("열기")}</span>
              <Show when={rest().length}>
                <MoreButton id="panel:tools" items={menu} />
              </Show>
            </h2>
            <div class="nt-cards">
              <For each={first()}>
                {(x) => (
                  <button class="nt-card" data-shortcut={x.kind} onClick={() => turnPanelTab(x.kind)}>
                    <Icon name={x.icon} size={18} />
                    <span>{t(x.label)}</span>
                  </button>
                )}
              </For>
            </div>
          </section>
          <Show when={made().length}>
            <section>
              <h2><span>{t("최근 만든 것")}</span></h2>
              <div class="nt-list">
                <For each={made()}>
                  {(a) => (
                    <button class="nt-row" onClick={() => previewFile(a.path)}>
                      <Icon name={kindOf(a.name) === "image" ? "image" : kindOf(a.name) === "page" ? "globe" : "file"} size={16} />
                      <span class="nt-name">{a.name}</span>
                      <span class="nt-sub">{ago(a.modified)}</span>
                    </button>
                  )}
                </For>
              </div>
            </section>
          </Show>
        </Show>
      </div>
    </div>
  );
}
