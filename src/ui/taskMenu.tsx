import { createEffect, createSignal, For, onCleanup, onMount, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { kidsOf, taskById } from "../state/store";
import { goMain, openPanel, openTask, shownIn, splitPane, toast, view } from "../state/ui";
import { archiveTask, duplicateTask, finishTask, removeTask, resumeTask, startTask, stopTask, togglePin, transcriptMarkdown } from "../engine/tasks";
import { expand } from "../engine/rpc";
import { discarded } from "../state/progress";
import { openInEditor, revealPath, revealLabel } from "../lib/native";
import { editorOn, revealOn } from "../engine/far";
import { ignoredKey, noModifiers, onWindows } from "../lib/shortcuts";
import { anyPop, closePops } from "./ModelPicker";
import { Icon } from "./Icon";
import { t } from "../i18n";

export interface MenuItem {
  id: string;
  label: string;
  icon: string;
  kbd?: string;
  image?: JSX.Element;
  danger?: boolean;
  checked?: boolean;
  items?: MenuEntry[];
  run?: () => void;
}
export type MenuEntry = MenuItem | "sep";

let startRename: (id: string) => void = () => {};
export const onRename = (f: (id: string) => void) => (startRename = f);

const isOpen = (id: string) => {
  const v = view();
  return v.name === "task" && v.id === id;
};

export function taskMenuItems(id: string): MenuEntry[] {
  const x = taskById(id);
  if (!x) return [];
  const settled = x.status === "done" || x.status === "paused";
  const folder = expand(x.cwd);
  const places: MenuItem[] = [
    ...(shownIn({ name: "task", id }, "") ? [] : [{ id: "split", label: t("옆 창"), icon: "splitRight", kbd: onWindows() ? t("Alt 클릭") : t("⌥ 클릭"), run: () => void splitPane("right", { view: { name: "task", id } }) }]),
    ...(discarded(x) ? [] : [
      { id: "editor", label: x.host ? t("그 기기의 편집기") : t("편집기"), icon: "external", run: () => void (x.host ? editorOn(x.host, folder) : openInEditor(folder)) },
      { id: "finder", label: x.host ? t("그 기기에서 위치 보기") : revealLabel(), icon: "folder", run: () => void (x.host ? revealOn(x.host, folder) : revealPath(folder)) },
      { id: "terminal", label: t("터미널"), icon: "shell", run: () => (openTask(id), openPanel("terminal")) },
    ]),
  ];
  const groups: MenuItem[][] = [
    [
      { id: "rename", label: t("이름 바꾸기"), icon: "pencil", kbd: "F2", run: () => (openTask(id), startRename(id)) },
      { id: "pin", label: x.pinned ? t("고정 해제") : t("고정"), icon: "pin", run: () => togglePin(id) },
      {
        id: "archive",
        label: x.archived ? t("보관 해제") : t("보관"),
        icon: "archive",
        run: () => {
          const here = isOpen(id);
          archiveTask(id, !x.archived);
          if (here && !x.archived) goMain();
        },
      },
    ],
    [
      ...(x.status === "running" || x.status === "waiting" ? [{ id: "pause", label: t("일시정지|action"), icon: "pause", run: () => stopTask(id) }] : []),
      ...(x.status === "paused" ? [{ id: "resume", label: t("다시 시작"), icon: "play", run: () => resumeTask(id) }] : []),
      ...(x.status === "failed" ? [{ id: "resume", label: t("다시 시도"), icon: "refresh", run: () => resumeTask(id) }] : []),
      ...(x.status === "queued" ? [{ id: "start", label: t("지금 시작"), icon: "play", run: () => void startTask(id) }] : []),
      ...(x.status !== "done" ? [{ id: "done", label: t("완료로 표시"), icon: "flag", run: () => finishTask(id) }] : []),
      ...(settled ? [{ id: "rerun", label: t("다시 실행"), icon: "refresh", run: () => void Promise.resolve(duplicateTask(id)).then((n) => n && openTask(n)) }] : []),
      ...(places.length ? [{ id: "where", label: t("다른 곳에서 열기"), icon: "external", items: places }] : []),
      { id: "copy", label: t("Markdown으로 복사"), icon: "copy", run: () => (void navigator.clipboard.writeText(transcriptMarkdown(id)), toast(t("복사했어요"))) },
    ],
    [{ id: "delete", label: t("삭제"), icon: "trash", danger: true, run: () => confirmDeleteTask(id) }],
  ];
  const out: MenuEntry[] = [];
  for (const g of groups.filter((g) => g.length)) out.push(...(out.length ? ["sep" as const] : []), ...g);
  return out;
}

function SubMenu(props: { it: MenuItem; done: () => void }) {
  let box!: HTMLDivElement;
  let wait: ReturnType<typeof setTimeout> | undefined;
  const [open, setOpen] = createSignal(false);
  const [side, setSide] = createSignal({ left: false, up: 0 });
  const later = (v: boolean) => (clearTimeout(wait), (wait = setTimeout(() => setOpen(v), v ? 80 : 160)));
  onCleanup(() => clearTimeout(wait));
  const place = (el: HTMLDivElement) =>
    queueMicrotask(() => {
      const r = el.getBoundingClientRect();
      setSide({ left: r.right > innerWidth - 8, up: Math.max(0, r.bottom - innerHeight + 8) });
    });
  const key = (e: KeyboardEvent) => {
    const inside = !!(document.activeElement as HTMLElement | null)?.closest(".sub-menu");
    if (e.key === "ArrowRight" && !inside) (e.preventDefault(), setOpen(true), queueMicrotask(() => box.querySelector<HTMLElement>(".sub-menu button")?.focus()));
    else if (e.key === "ArrowLeft" && inside) (e.preventDefault(), setOpen(false), box.querySelector<HTMLElement>("button")?.focus());
  };
  return (
    <div ref={box} class="menu-more" onPointerEnter={() => later(true)} onPointerLeave={() => later(false)} onKeyDown={key}>
      <button role="menuitem" aria-haspopup="menu" aria-expanded={open()} classList={{ on: open() }} onClick={() => (clearTimeout(wait), setOpen(true))}>
        <Icon name={props.it.icon} size={16} />
        <span class="row-title">{props.it.label}</span>
        <Icon name="chevron" size={12} class="menu-turn" />
      </button>
      <Show when={open()}>
        <div ref={place} class="menu sub-menu" classList={{ left: side().left }} role="menu" aria-label={props.it.label} style={{ top: `${-4 - side().up}px` }}>
          <MenuList items={props.it.items!} done={props.done} />
        </div>
      </Show>
    </div>
  );
}

function MenuList(props: { items: MenuEntry[]; done: () => void }) {
  return (
    <For each={props.items}>
      {(it) =>
        it === "sep" ? (
          <div class="menu-sep" />
        ) : it.items ? (
          <SubMenu it={it} done={props.done} />
        ) : (
          <button
            role={it.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={it.checked}
            classList={{ danger: !!it.danger, check: it.checked !== undefined }}
            onClick={() => (props.done(), it.run?.())}
          >
            <Show when={it.checked !== undefined} fallback={it.image ?? <Icon name={it.icon} size={16} />}>
              <span class="menu-check"><Show when={it.checked}><Icon name="check" size={16} /></Show></span>
            </Show>
            <span class="row-title">{it.label}</span>
            <Show when={it.kbd}><span class="menu-kbd">{it.kbd}</span></Show>
          </button>
        )
      }
    </For>
  );
}

function arrowKeys(e: KeyboardEvent, root: HTMLElement) {
  const on = document.activeElement as HTMLButtonElement;
  const menu = on?.closest<HTMLElement>(".sub-menu") ?? root;
  const items = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")].filter((x) => (x.closest(".sub-menu") ?? root) === menu);
  if (!items.length) return;
  const i = items.indexOf(on);
  const go = (n: number) => (e.preventDefault(), items[(n + items.length) % items.length].focus());
  if (e.key === "ArrowDown") go(i + 1);
  else if (e.key === "ArrowUp") go(i < 0 ? items.length - 1 : i - 1);
  else if (e.key === "Home") go(0);
  else if (e.key === "End") go(items.length - 1);
}

const [ctx, setCtx] = createSignal<{ items: () => MenuEntry[]; x: number; y: number; key: string; keyboard?: boolean; row?: { top: number; bottom: number; right: number } } | null>(null);
export const ctxFor = () => ctx()?.key;

export function openMenuAt(key: string, items: () => MenuEntry[], at: MouseEvent | DOMRect, keyboard = false) {
  closePops();
  if (!(at instanceof MouseEvent)) return void setCtx({ key, items, x: at.left, y: at.bottom + 4, keyboard, row: { top: at.top, bottom: at.bottom, right: at.right } });
  const el = at.currentTarget instanceof Element ? at.currentTarget : null;
  const r = el?.getBoundingClientRect();
  setCtx({ key, items, x: at.clientX, y: at.clientY, keyboard, row: r && r.height <= 48 ? { top: r.top, bottom: r.bottom, right: r.right } : undefined });
}
export function openTaskMenu(id: string, at: MouseEvent | DOMRect, keyboard = false) {
  openMenuAt(`task:${id}`, () => taskMenuItems(id), at, keyboard);
}
export const taskContextMenu = (id: string) => (e: MouseEvent) => {
  e.preventDefault();
  e.stopPropagation();
  openTaskMenu(id, e);
};

export function ContextMenuHost() {
  return (
    <Show when={ctx()} keyed>
      {(m) => {
        let el!: HTMLDivElement;
        const [pos, setPos] = createSignal({ left: m.x, top: m.y });
        const close = () => setCtx(null);
        const esc = (e: KeyboardEvent) => {
          if (ignoredKey(e)) return;
          if (e.key === "Escape" && noModifiers(e)) (e.preventDefault(), e.stopPropagation(), close());
          else if (el.contains(document.activeElement) || m.keyboard) arrowKeys(e, el);
        };
        const away = (e: Event) => !el.contains(e.target as Node) && close();
        onMount(() => {
          const r = el.getBoundingClientRect();
          const below = m.row ? m.row.bottom + 2 : m.y;
          const above = (m.row ? m.row.top - 2 : m.y) - r.height;
          const fitsBelow = below + r.height <= innerHeight - 8;
          const fitsAbove = above >= 8;
          const beside = m.row && !fitsBelow && !fitsAbove && m.row.right + 4 + r.width <= innerWidth - 8;
          const top = beside ? m.row!.top - 4 : fitsBelow || !fitsAbove ? below : above;
          const left = beside ? m.row!.right + 4 : m.x + 2;
          setPos({ left: Math.max(8, Math.min(left, innerWidth - r.width - 8)), top: Math.max(8, Math.min(top, innerHeight - r.height - 8)) });
          if (m.keyboard) el.querySelector<HTMLButtonElement>("button")?.focus();
          setTimeout(() => window.addEventListener("pointerdown", away, true));
          window.addEventListener("blur", close);
          window.addEventListener("keydown", esc, true);
          window.addEventListener("resize", close);
        });
        onCleanup(() => {
          window.removeEventListener("pointerdown", away, true);
          window.removeEventListener("blur", close);
          window.removeEventListener("keydown", esc, true);
          window.removeEventListener("resize", close);
        });
        createEffect(() => anyPop() && close());
        createEffect(() => !m.items().length && close());
        return (
          <Portal>
            <div ref={el} class="menu ctx-menu" role="menu" style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px` }} onContextMenu={(e) => e.preventDefault()}>
              <MenuList items={m.items()} done={close} />
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}

interface Ask {
  title: string;
  body?: JSX.Element | (() => JSX.Element);
  action: string;
  danger?: boolean;
  run: () => void;
}
const [ask, setAsk] = createSignal<Ask | null>(null);
export const confirmAsk = (a: Ask) => (closePops(), setCtx(null), setAsk(a));

function confirmDeleteTask(id: string) {
  const x = taskById(id);
  if (!x) return;
  const kids = kidsOf(id).length;
  confirmAsk({
    title: t("이 작업을 삭제할까요?"),
    body: [x.title, kids ? t("서브에이전트 {n}개 포함", { n: kids }) : "", x.worktree?.state === "open" ? t("브랜치는 남아요") : ""].filter(Boolean).join(" · "),
    action: t("삭제"),
    danger: true,
    run: () => {
      const here = isOpen(id) || (() => { const v = view(); return v.name === "task" && taskById(v.id)?.parentId === id; })();
      removeTask(id);
      if (here) goMain();
    },
  });
}

export function ConfirmHost() {
  return (
    <Show when={ask()} keyed>
      {(a) => {
        let cancel!: HTMLButtonElement;
        const body = () => (typeof a.body === "function" ? (a.body as () => JSX.Element)() : a.body);
        const close = () => setAsk(null);
        const go = () => (close(), a.run());
        const key = (e: KeyboardEvent) => {
          if (ignoredKey(e)) return;
          if (e.key === "Escape") (e.preventDefault(), e.stopPropagation(), close());
          else if (e.key === "Enter" && noModifiers(e) && document.activeElement?.tagName !== "BUTTON") (e.preventDefault(), e.stopPropagation(), go());
        };
        onMount(() => {
          window.addEventListener("keydown", key, true);
          cancel.focus();
        });
        onCleanup(() => window.removeEventListener("keydown", key, true));
        return (
          <Portal>
            <div class="backdrop confirm-backdrop" onClick={close}>
              <div class="confirm" role="alertdialog" aria-modal="true" aria-label={a.title} onClick={(e) => e.stopPropagation()}>
                <h3 class="confirm-title">{a.title}</h3>
                <Show when={body()}><p class="confirm-body">{body()}</p></Show>
                <div class="confirm-foot">
                  <button ref={cancel} class="btn sm" onClick={close}>{t("취소")}</button>
                  <button class="btn sm" classList={{ danger: !!a.danger, primary: !a.danger }} onClick={go}>{a.action}</button>
                </div>
              </div>
            </div>
          </Portal>
        );
      }}
    </Show>
  );
}

export function TaskMenuPanel(props: { id: string; done: () => void; style?: JSX.CSSProperties }) {
  let el!: HTMLDivElement;
  return (
    <div ref={el} class="menu" role="menu" style={props.style} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => arrowKeys(e, el)}>
      <MenuList items={taskMenuItems(props.id)} done={props.done} />
    </div>
  );
}
