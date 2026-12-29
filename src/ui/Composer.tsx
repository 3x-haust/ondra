import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { logInfo } from "../lib/log";
import { COMMANDS, pick, track } from "../lib/telemetry";
import { clipboardFiles, fileSrc, fsRead, inTauri, pickFiles, savePaste } from "../lib/native";
import { setState, state } from "../state/store";
import { draftFromAfar, draftOf, hasDraft, setDraft } from "../state/drafts";
import { focusId, previewFile, toast } from "../state/ui";
import { usePane } from "../state/panes";
import { placePop, usePop } from "./ModelPicker";
import { withQuotes } from "./quote";
import { openImage } from "./Lightbox";
import { carryTokens, dropToken, eraseToken, listLine, putToken, tokenAt, tokensIn } from "./imageTokens";
import { tilde } from "../engine/rpc";
import { Icon } from "./Icon";
import { ignoredKey, noModifiers } from "../lib/shortcuts";
import { midTrim } from "./bits";
import { isPastedText, longPaste } from "./paste";
import { t } from "../i18n";
import { cancelDictation, DictateLive, dictating, VoiceButton } from "./VoiceButton";
import { insertWords } from "./dictation";
import { commandMarks } from "./commandMarks";

const MIRRORED = ["font-family", "font-size", "font-weight", "font-style", "font-stretch", "line-height", "font-feature-settings", "font-variation-settings", "letter-spacing", "word-spacing", "text-indent", "text-transform", "tab-size", "padding-top", "padding-right", "padding-bottom", "padding-left"];

const ran = (name: string) => {
  const known = name.startsWith("skill:") ? "skill" : name;
  logInfo("command", `/${known}`);
  track("command_used", { name: pick(COMMANDS, known, "other") });
};

const drops: { pane?: string; add: (paths: string[]) => void }[] = [];
const dropTarget = () => [...drops].reverse().find((d) => !d.pane || d.pane === focusId()) ?? drops[drops.length - 1];
const [dragging, setDragging] = createSignal(false);
let listening = false;
async function listenDrops() {
  if (listening || !inTauri) return;
  listening = true;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  await getCurrentWebview().onDragDropEvent((e) => {
    const p = e.payload;
    if (p.type === "enter" || p.type === "over") setDragging(!!dropTarget());
    else if (p.type === "leave") setDragging(false);
    else if (p.type === "drop") {
      setDragging(false);
      if (p.paths.length) dropTarget()?.add(p.paths);
    }
  });
}

const base = (p: string) => p.split("/").filter(Boolean).pop() ?? p;
export const withFiles = (text: string, files: string[], nums?: (path: string) => number | undefined) => {
  const t = text.trim();
  if (!files.length) return t;
  const list = `첨부한 파일:\n${files.map((p) => listLine(p, nums?.(p))).join("\n")}`;
  return t ? `${t}\n\n${list}` : list;
};

export const composers = new Set<{ root: HTMLElement; quote: (text: string) => void }>();

const pastedText = new Map<string, string>();
let held: Map<number, string> | undefined;
const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

export const isImage = (p: string) => /\.(png|jpe?g|gif|webp|heic|bmp|svg)$/i.test(p);

export interface PlusItem {
  section?: string;
  icon: string;
  label: string;
  desc?: string;
  keys?: string;
  run: (api: { insert: (text: string) => void }) => void;
}

export interface Command {
  name: string;
  desc: string;
  icon?: string;
  keys?: string;
  run: (arg: string, also?: string[], files?: string[]) => void;
  files?: boolean;
  skill?: boolean;
}

type Pick = { kind: "cmd"; items: Command[]; q: string; at: number } | { kind: "file"; items: string[]; q: string; at: number };

export { hasDraft };
const [filled, setFilled] = createSignal<{ key: string; text: string; pick: [number, number] } | null>(null);
export function fillDraft(key: string, text: string, pick: [number, number] = [text.length, text.length]) {
  setDraft(key, { text, files: [] });
  setFilled({ key, text, pick });
}

let lately = false;

export function Composer(props: {
  placeholder: string;
  onSend: (text: string, picked?: string[]) => void;
  onQueue?: (text: string, picked?: string[]) => void;
  id?: string;
  left?: JSX.Element;
  right?: JSX.Element;
  under?: JSX.Element;
  autofocus?: boolean;
  disabled?: boolean;
  onTyping?: () => void;
  big?: boolean;
  running?: boolean;
  onStop?: () => void;
  stopKind?: "pause" | "stop";
  top?: JSX.Element;
  shelf?: JSX.Element;
  commands?: Command[];
  files?: () => Promise<string[]>;
  upload?: (files: string[]) => Promise<string[]>;
  status?: JSX.Element;
  plus?: PlusItem[];
  draftKey?: string;
  popDown?: boolean;
}) {
  const [text, setText] = createSignal("");
  const marks = createMemo(() => commandMarks(text(), props.commands ?? []));
  const pieces = () => {
    const v = text();
    const out: { s: string; kind?: "cmd" | "skill" }[] = [];
    let at = 0;
    for (const [a, b, kind] of marks()) out.push({ s: v.slice(at, a) }, { s: v.slice(a, b), kind }), (at = b);
    out.push({ s: `${v.slice(at)} ` });
    return out;
  };
  let mirror: HTMLDivElement | undefined;
  const fitMirror = () => {
    if (!mirror || !el) return;
    const cs = getComputedStyle(el);
    for (const k of MIRRORED) mirror.style.setProperty(k, cs.getPropertyValue(k));
    Object.assign(mirror.style, {
      top: `${el.offsetTop + el.clientTop}px`,
      left: `${el.offsetLeft + el.clientLeft}px`,
      width: `${el.clientWidth}px`,
      height: `${el.clientHeight}px`,
    });
    mirror.scrollTop = el.scrollTop;
  };
  createEffect(() => marks().length && (text(), requestAnimationFrame(fitMirror)));
  const [plusOpen, setPlusOpen] = usePop();
  const plusItems = (): PlusItem[] => [
    {
      icon: "clip",
      label: t("파일 및 폴더"),
      run: async () => {
        const picked = await pickFiles(t("첨부할 파일"));
        if (picked.length) add(picked);
      },
    },
    ...(props.plus ?? []),
  ];
  const [files, setFiles] = createSignal<string[]>([]);
  const [nums, setNums] = createSignal(new Map<string, number>());
  let el!: HTMLTextAreaElement;
  const voice = {};
  createEffect(
    on(
      () => props.draftKey,
      (key) => {
        cancelDictation(voice);
        const d = (key !== undefined && draftOf(key)) || { text: "", files: [] };
        setText(d.text);
        setFiles(d.files);
        setNums(new Map(d.nums ?? d.files.filter(isImage).map((f, i) => [f, i + 1] as [string, number])));
        if (el) {
          el.value = d.text;
          queueMicrotask(grow);
        }
        setPick(null);
      },
    ),
  );
  createEffect(() => {
    const f = filled();
    if (!f || f.key !== props.draftKey || !el) return;
    setFilled(null);
    setText(f.text);
    el.value = f.text;
    queueMicrotask(() => (grow(), el.focus(), el.setSelectionRange(...f.pick)));
  });
  createEffect(() => {
    const t = text();
    const f = files();
    const key = untrack(() => props.draftKey);
    if (key === undefined) return;
    setDraft(key, { text: t, files: f, nums: [...nums()] });
  });
  createEffect(
    on(
      () => (props.draftKey === undefined ? undefined : draftFromAfar(props.draftKey)),
      (words) => {
        if (words === undefined || !el || document.activeElement === el || words === untrack(text)) return;
        setText(words);
        el.value = words;
        queueMicrotask(grow);
      },
      { defer: true },
    ),
  );

  const unpaste = async (path: string) => {
    const words = pastedText.get(path) ?? (await fsRead(path).then((r) => r.text).catch(() => ""));
    if (!words) return;
    remove(path);
    const at = el.selectionStart ?? el.value.length;
    const next = `${el.value.slice(0, at)}${words}${el.value.slice(el.selectionEnd ?? at)}`;
    el.value = next;
    setText(next);
    el.focus();
    el.setSelectionRange(at + words.length, at + words.length);
    grow();
  };
  const add = (paths: string[]) => {
    const fresh = paths.filter((p, i) => !files().includes(p) && paths.indexOf(p) === i);
    setFiles((f) => [...f, ...fresh]);
    const pics = fresh.filter(isImage);
    if (pics.length && el) {
      const m = new Map(nums());
      let n = Math.max(0, ...m.values());
      let v = el.value;
      let at = el.selectionStart ?? v.length;
      let end = el.selectionEnd ?? at;
      for (const p of pics) {
        m.set(p, ++n);
        const put = putToken(v, at, end, n);
        v = put.text;
        at = end = put.caret;
      }
      setNums(m);
      el.value = v;
      setText(v);
      el.setSelectionRange(at, at);
      queueMicrotask(grow);
    }
    el?.focus();
  };
  const hold = () => {
    const words = el.value.slice(el.selectionStart, el.selectionEnd);
    const pics = new Map([...nums()].filter(([, n]) => tokensIn(words).has(n)).map(([p, n]) => [n, p] as [number, string]));
    held = pics.size ? pics : undefined;
  };
  const remove = (path: string) => {
    setFiles((l) => l.filter((x) => x !== path));
    const n = nums().get(path);
    if (n === undefined) return;
    setNums((m) => {
      const next = new Map(m);
      next.delete(path);
      return next;
    });
    if (!el) return;
    const next = dropToken(el.value, n);
    if (next === el.value) return;
    el.value = next;
    setText(next);
    grow();
  };
  const pane = usePane();
  onMount(() => {
    const me = { pane: pane?.id, add };
    drops.push(me);
    onCleanup(() => drops.splice(drops.indexOf(me), 1));
    void listenDrops();
  });

  const grow = () => {
    if (!el) return;
    if (!el.value) return void (el.style.height = "");
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  };
  onMount(() => {
    let w = 0;
    const ro = new ResizeObserver(([e]) => {
      const now = Math.round(e.contentRect.width);
      if (now !== w) (w = now), grow();
      fitMirror();
    });
    queueMicrotask(() => el && ro.observe(el));
    onCleanup(() => ro.disconnect());
  });
  const [pick, setPick] = createSignal<Pick | null>(null);
  const [sel, setSel] = createSignal(0);
  createEffect(on(sel, () => queueMicrotask(() => el?.closest("form")?.querySelector(".cpick-row.on")?.scrollIntoView({ block: "nearest" }))));
  let fileList: string[] | null = null;
  const refresh = async () => {
    const v = el.value;
    const caret = el.selectionStart ?? v.length;
    const cmd = /(^|\s)\/(\S*)$/.exec(v.slice(0, caret));
    if (cmd && props.commands?.length) {
      const q = cmd[2].toLowerCase();
      const at = caret - cmd[2].length - 1;
      const bare = (c: Command) => c.name.toLowerCase().replace(/^skill:/, "");
      const rank = (c: Command) =>
        c.name.toLowerCase().startsWith(q) || bare(c).startsWith(q) ? 0 : bare(c).split(/[-_:.]/).some((w) => w.startsWith(q)) ? 1 : q.length >= 3 && c.desc.toLowerCase().includes(q) ? 2 : 9;
      const items = props.commands
        .filter((c) => (at === 0 || c.skill) && rank(c) < 9)
        .sort((a, b) => rank(a) - rank(b))
        .slice(0, 40);
      setPick(items.length ? { kind: "cmd", items, q, at } : null);
      setSel(0);
      return;
    }
    const at = /(^|\s)@([^\s@]*)$/.exec(v.slice(0, caret));
    if (at && props.files) {
      fileList ??= await props.files().catch(() => []);
      const q = at[2].toLowerCase();
      const score = (f: string) => {
        const l = f.toLowerCase();
        const b = base(l);
        return b.startsWith(q) ? 0 : b.includes(q) ? 1 : l.includes(q) ? 2 : 9;
      };
      const items = fileList
        .filter((f) => score(f) < 9)
        .sort((a, b) => score(a) - score(b) || a.length - b.length)
        .slice(0, 8);
      setPick(items.length ? { kind: "file", items, q, at: caret - at[2].length - 1 } : null);
      setSel(0);
      return;
    }
    setPick(null);
  };
  createEffect(
    on(
      () => props.commands?.length ?? 0,
      () => {
        if (el && document.activeElement === el && /(^|\s)\/\S*$/.test(el.value.slice(0, el.selectionStart ?? el.value.length))) void refresh();
      },
      { defer: true },
    ),
  );

  const choose = (i: number) => {
    const p = pick();
    if (!p) return;
    if (p.kind === "cmd") {
      const c = p.items[i];
      if (c.skill || p.at > 0) return complete(i);
      const arg = el.value.replace(/^\/\S*\s*/, "");
      keep(`/${c.name}${arg.trim() ? ` ${arg.trim()}` : ""}`);
      setText("");
      el.value = "";
      setPick(null);
      queueMicrotask(grow);
      ran(c.name);
      c.run(arg);
      return;
    }
    const f = p.items[i];
    const v = el.value;
    const caret = el.selectionStart ?? v.length;
    const next = `${v.slice(0, p.at)}@${f} ${v.slice(caret)}`;
    setText(next);
    el.value = next;
    const pos = p.at + f.length + 2;
    el.setSelectionRange(pos, pos);
    setPick(null);
    grow();
  };

  const complete = (i: number) => {
    const p = pick();
    if (!p || p.kind !== "cmd") return;
    const v = el.value;
    const caret = el.selectionStart ?? v.length;
    const word = `/${p.items[i].name} `;
    const rest = v.slice(caret).replace(/^\S*\s?/, "");
    const next = `${v.slice(0, p.at)}${word}${rest}`;
    setText(next);
    el.value = next;
    const pos = p.at + word.length;
    el.setSelectionRange(pos, pos);
    setPick(null);
    grow();
  };
  const [quotes, setQuotes] = createSignal<string[]>([]);
  const quote = (t: string) => {
    const q = t.trim();
    if (!q) return;
    setQuotes((l) => (l.includes(q) ? l : [...l, q]));
    setEngaged(true);
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  };
  onMount(() => {
    const mo = new MutationObserver((list) => {
      for (const m of list)
        for (const n of m.addedNodes) {
          if (!(n instanceof HTMLElement)) continue;
          const pops = n.matches(".pop, .plus-menu") ? [n] : [...n.querySelectorAll<HTMLElement>(".pop, .plus-menu")];
          pops.forEach(placePop);
        }
    });
    mo.observe(wrap, { childList: true, subtree: true });
    onCleanup(() => mo.disconnect());
  });
  onMount(() => {
    const me = { root: wrap, quote };
    composers.add(me);
    onCleanup(() => composers.delete(me));
  });
  const dictated = (words: string) => {
    const at = insertWords(el.value, el.selectionStart ?? el.value.length, el.selectionEnd ?? el.value.length, words);
    setText(at.value);
    el.value = at.value;
    el.focus();
    el.setSelectionRange(at.caret, at.caret);
    grow();
    props.onTyping?.();
  };
  const insert = (t: string) => {
    const v = el.value;
    const next = v && !v.endsWith(" ") && !t.startsWith("/") ? `${v} ${t}` : t.startsWith("/") ? `${t}${v ? ` ${v}` : ""}` : `${v}${t}`;
    setText(next);
    el.value = next;
    el.focus();
    el.setSelectionRange(next.length, next.length);
    grow();
  };

  const sent = () => state.sent?.[state.space] ?? [];
  const [back, setBack] = createSignal<number | null>(null);
  createEffect(on(() => state.space, () => setBack(null), { defer: true }));
  const keep = (t: string) => {
    const v = t.trim();
    setBack(null);
    if (v) setState("sent", (all) => ({ ...(all ?? {}), [state.space]: [...(all?.[state.space] ?? []).filter((x) => x !== v).slice(-199), v] }));
  };
  const recall = (i: number | null) => {
    setBack(i);
    const v = i === null ? "" : sent()[i];
    setText(v);
    el.value = v;
    el.setSelectionRange(v.length, v.length);
    grow();
  };

  const [sending, setSending] = createSignal(false);
  const ready = () => (!!text().trim() || files().length > 0 || quotes().length > 0) && !props.disabled && !sending();
  const send = (queue = false) => {
    if (!ready()) return;
    const skills = props.commands?.filter((c) => c.skill) ?? [];
    const named = [...text().matchAll(/(^|\s)\/(skill:\S+)/g)].map((x) => skills.find((c) => c.name === x[2])).filter((c): c is Command => !!c);
    if (named.length && !files().length) {
      const rest = text().replace(/(^|\s)\/skill:\S+/g, (_m, sp: string) => sp).replace(/\s{2,}/g, " ").trim();
      keep(text());
      setText("");
      el.value = "";
      queueMicrotask(grow);
      ran(named[0].name);
      named[0].run(rest, [...new Set(named.slice(1).map((c) => c.name.replace(/^skill:/, "")))]);
      return;
    }
    const m = /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(text().trim());
    const cmd = m && props.commands?.find((c) => c.name === m[1]);
    if (cmd) {
      const f = cmd.files ? files() : [];
      keep(text());
      setText("");
      el.value = "";
      if (f.length) (setFiles([]), setNums(new Map()));
      queueMicrotask(grow);
      ran(cmd.name);
      cmd.run(m![2] ?? "", [], f);
      return;
    }
    const f = files();
    const n0 = nums();
    const v = withQuotes(quotes(), text());
    const text0 = text();
    keep(text());
    setQuotes([]);
    setEngaged(false);
    setText("");
    setFiles([]);
    setNums(new Map());
    el.value = "";
    const key = props.draftKey;
    if (key !== undefined) setDraft(key, "");
    const hand = (paths: string[]) => (queue && props.onQueue ? props.onQueue : props.onSend)(withFiles(v, paths, (p) => n0.get(f[paths.indexOf(p)])), props.upload ? undefined : f);
    queueMicrotask(grow);
    if (!f.length || !props.upload) return hand(f);
    const typed = text0;
    setSending(true);
    const slow = setTimeout(() => toast(t("첨부한 파일을 그 기기에 보내는 중…")), 800);
    props
      .upload(f)
      .then(hand, (e) => {
        toast(e instanceof Error ? e.message : String(e), "bad");
        if (!el.value) {
          setText(typed);
          el.value = typed;
          grow();
        }
        setFiles((l) => [...f, ...l.filter((x) => !f.includes(x))]);
        setNums((m) => new Map([...n0, ...m]));
      })
      .finally(() => (clearTimeout(slow), setSending(false)));
  };

  const [engaged, setEngaged] = createSignal(lately);
  createEffect(() => (lately = engaged()));
  let pressing = false;
  let closeAfterPress = false;
  let pressTimer: number | undefined;
  const close = () => (pressing ? (closeAfterPress = true) : setEngaged(false));
  const up = () => {
    if (!pressing) return;
    pressing = false;
    clearTimeout(pressTimer);
    if (!closeAfterPress) return;
    closeAfterPress = false;
    setTimeout(() => setEngaged(false), 0);
  };
  const down = (e: PointerEvent) => {
    pressing = true;
    clearTimeout(pressTimer);
    pressTimer = window.setTimeout(up, 700);
    const t = e.target as Element | null;
    if (!wrap.contains(t) && !t?.closest?.('[role="dialog"], .sidebar')) close();
  };
  const ends = ["pointerup", "pointercancel", "mouseup", "click", "dragstart"] as const;
  const left = (e: Event) => e.target === window && up();
  document.addEventListener("pointerdown", down, true);
  for (const k of ends) window.addEventListener(k, up, true);
  window.addEventListener("blur", left);
  onCleanup(() => {
    clearTimeout(pressTimer);
    document.removeEventListener("pointerdown", down, true);
    for (const k of ends) window.removeEventListener(k, up, true);
    window.removeEventListener("blur", left);
  });
  const want = () => !!props.big || engaged() || dictating(voice) || !!text() || files().length > 0 || quotes().length > 0 || plusOpen() || !!pick();
  const inStrips = (n: EventTarget | null) => n instanceof Element && !!n.closest(".strips");
  const [open, setOpenState] = createSignal(want());
  createEffect(
    on(want, (v) => {
      if (v === open()) return;
      const box = wrap.querySelector<HTMLElement>(".composer");
      if (!box || matchMedia("(prefers-reduced-motion: reduce)").matches) return setOpenState(v);
      const text = box.querySelector<HTMLElement>("textarea");
      const docked = !!wrap.closest(".dock");
      const shape = () => {
        const h = box.offsetHeight;
        return { h, radius: Math.min(parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0, h / 2), pad: parseFloat(getComputedStyle(box).paddingTop) || 0, bottom: box.getBoundingClientRect().bottom };
      };
      const from = shape();
      for (const x of [box, text]) x?.getAnimations().forEach((a) => a instanceof CSSTransition || a.cancel());
      wrap.classList.toggle("slim", !v);
      setOpenState(v);
      const to = shape();
      if (from.h === to.h && from.radius === to.radius) return;
      const frame = (s: typeof from, start: boolean) => ({
        height: `${s.h}px`,
        borderRadius: `${s.radius}px`,
        marginBottom: `${start && docked ? to.bottom - from.bottom : 0}px`,
        paddingTop: `${v ? to.pad : to.pad + Math.max(0, s.h - to.h)}px`,
      });
      box.style.overflow = "hidden";
      if (v) box.style.justifyContent = "flex-end";
      const a = box.animate([frame(from, true), frame(to, false)], { duration: 220, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
      const done = () => (box.style.overflow = box.style.justifyContent = "");
      a.onfinish = done;
      a.oncancel = done;
      text?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    }, { defer: true }),
  );
  let wrap!: HTMLDivElement;

  return (
    <div
      class="composer-wrap"
      ref={wrap}
      data-pops={props.popDown ? "down" : undefined}
      classList={{ slim: !open() }}
      onPointerDown={(e) => !inStrips(e.target) && setEngaged(true)}
      onMouseDown={(e) => !inStrips(e.target) && setEngaged(true)}
      onFocusIn={(e) => !inStrips(e.target) && setEngaged(true)}
      onFocusOut={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!pressing && to && !wrap.contains(to)) close();
      }}
    >
      <Show when={props.top}>
        <div class="strips">{props.top}</div>
      </Show>
      <Show when={props.shelf}>
        <div class="composer-shelf">{props.shelf}</div>
      </Show>
      <form
        class="composer"
        classList={{ big: props.big, drop: dragging() && dropTarget()?.add === add }}
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) {
            e.preventDefault();
            el.focus();
          }
        }}
      >
        <Show when={pick()}>
          {(p) => (
            <div class="cpick" role="listbox" onMouseDown={(e) => e.preventDefault()}>
              <div class="cpick-head">{p().kind === "cmd" ? t("명령") : t("파일")}</div>
              <For each={p().items as (Command | string)[]}>
                {(it, i) => (
                  <button type="button" class="cpick-row" classList={{ on: sel() === i() }} onMouseEnter={() => setSel(i())} onClick={() => choose(i())}>
                    <Show
                      when={typeof it !== "string" && it}
                      fallback={
                        <>
                          <Icon name="file" size={14} />
                          <span class="cpick-name">{base(it as string)}</span>
                          <span class="cpick-desc" title={it as string}>{midTrim((it as string).split("/").slice(0, -1).join("/"), 48)}</span>
                        </>
                      }
                    >
                      {(c) => (
                        <>
                          <Icon name={c().icon ?? "dot"} size={14} />
                          <span class="cpick-name">/{c().name}</span>
                          <span class="cpick-desc">{c().desc}</span>
                          <Show when={c().keys}><kbd class="cpick-kbd">{c().keys}</kbd></Show>
                        </>
                      )}
                    </Show>
                  </button>
                )}
              </For>
            </div>
          )}
        </Show>
        <Show when={files().length || quotes().length}>
          <div class="attach-row">
            <For each={quotes()}>
              {(q) => (
                <span class="cquote" title={q}>
                  <Icon name="quote" size={13} />
                  <span class="cquote-text">{q}</span>
                  <button type="button" class="cquote-x" aria-label={t("인용 빼기")} title={t("인용 빼기")} onClick={() => setQuotes((l) => l.filter((x) => x !== q))}>
                    <Icon name="x" size={11} />
                  </button>
                </span>
              )}
            </For>
            <For each={files()}>
              {(f) => (
                <Show
                  when={isImage(f)}
                  fallback={
                    <Show
                      when={isPastedText(f)}
                      fallback={
                        <span class="attach" title={tilde(f)}>
                          <Icon name="file" size={13} />
                          <span class="attach-name">{base(f)}</span>
                          <button type="button" aria-label={t("제거")} title={t("제거")} onClick={() => remove(f)}>
                            <Icon name="x" size={12} />
                          </button>
                        </span>
                      }
                    >
                      <span class="paste-card">
                        <span class="paste-card-icon"><Icon name="file" size={18} /></span>
                        <span class="paste-card-body">
                          <button type="button" class="paste-card-line" title={t("열기")} onClick={() => previewFile(f)}>
                            {firstLine(pastedText.get(f) ?? "") || t("붙여넣은 글")}
                          </button>
                          <button type="button" class="paste-card-back" onClick={() => void unpaste(f)}>
                            {t("텍스트 필드에 표시")}
                            <Icon name="chevron" size={12} />
                          </button>
                        </span>
                        <button type="button" class="paste-card-x" aria-label={t("제거")} title={t("제거")} onClick={() => remove(f)}>
                          <Icon name="x" size={11} />
                        </button>
                      </span>
                    </Show>
                  }
                >
                  <span class="attach-img" title={tilde(f)}>
                    <img src={fileSrc(f)} alt={base(f)} onClick={() => openImage(f, files().filter(isImage))} />
                    <Show when={nums().get(f)}>{(n) => <span class="attach-no">#{n()}</span>}</Show>
                    <button type="button" aria-label={t("제거")} title={t("제거")} onClick={() => remove(f)}>
                      <Icon name="x" size={12} />
                    </button>
                  </span>
                </Show>
              )}
            </For>
          </div>
        </Show>
        <Show when={marks().length}>
          <div class="cmirror" ref={mirror} aria-hidden="true">
            <For each={pieces()}>{(p) => (p.kind ? <span class="cmd-mark" classList={{ skill: p.kind === "skill" }}>{p.s}</span> : p.s)}</For>
          </div>
        </Show>
        <textarea
          id={props.id}
          classList={{ "has-cmd": marks().length > 0 }}
          onScroll={() => mirror && (mirror.scrollTop = el.scrollTop)}
          ref={(r) => {
            el = r;
            if (props.autofocus) setTimeout(() => (!pane || pane.focused()) && r.focus(), 30);
          }}
          rows={1}
          value={text()}
          placeholder={props.placeholder}
          data-shortcut={props.id === "main-input" || props.id === "task-input" ? "focusInput" : undefined}
          aria-label={t("메시지")}
          onCut={hold}
          onCopy={hold}
          onInput={(e) => {
            setText(e.currentTarget.value);
            const named = tokensIn(e.currentTarget.value);
            if ((e as InputEvent).inputType !== "deleteByDrag") for (const [path, n] of nums()) if (!named.has(n)) remove(path);
            grow();
            void refresh();
            props.onTyping?.();
          }}
          onBlur={() => setTimeout(() => setPick(null), 120)}
          onClick={() => {
            if (el.selectionStart !== el.selectionEnd) return;
            const n = tokenAt(el.value, el.selectionStart);
            const pic = n === null ? undefined : [...nums()].find(([, x]) => x === n)?.[0];
            if (pic) openImage(pic, files().filter(isImage));
          }}
          onPaste={async (e) => {
            const plain = e.clipboardData?.getData("text/plain") ?? "";
            if (held && !e.clipboardData?.types.includes("Files") && tokensIn(plain).size) {
              const { text: words, back } = carryTokens(plain, held, nums());
              if (back.length || words !== plain) {
                e.preventDefault();
                if (back.length) {
                  setFiles((f) => [...f, ...back.map(([p]) => p).filter((p) => !f.includes(p))]);
                  setNums((m) => new Map([...m, ...back]));
                }
                const at = el.selectionStart ?? el.value.length;
                const next = `${el.value.slice(0, at)}${words}${el.value.slice(el.selectionEnd ?? at)}`;
                el.value = next;
                setText(next);
                el.setSelectionRange(at + words.length, at + words.length);
                grow();
                return;
              }
            }
            const names = plain.split("\n").map((l) => l.trim()).filter(Boolean);
            const fileish = names.length > 0 && names.length <= 20 && names.every((n) => /^[^/\\:*?"<>|]+\.[A-Za-z0-9]{1,6}$/.test(n) || n.startsWith("/"));
            if (fileish || e.clipboardData?.types.includes("Files")) {
              e.preventDefault();
              const at = el.selectionStart ?? el.value.length;
              const end = el.selectionEnd ?? at;
              const paths = await clipboardFiles().catch(() => [] as string[]);
              if (paths.length) return add(paths);
              const blobs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
              for (const f of blobs) {
                const path = await savePaste([...new Uint8Array(await f.arrayBuffer())], f.type.split("/")[1] ?? "png");
                if (path) add([path]);
              }
              if (blobs.length || !plain) return;
              const next = `${el.value.slice(0, at)}${plain}${el.value.slice(end)}`;
              el.value = next;
              setText(next);
              el.setSelectionRange(at + plain.length, at + plain.length);
              grow();
              return;
            }
            const imgs = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
            if (!imgs.length && longPaste(plain) && inTauri) {
              e.preventDefault();
              const path = await savePaste([...new TextEncoder().encode(plain)], "txt");
              if (path) {
                pastedText.set(path, plain);
                return add([path]);
              }
              const at = el.selectionStart ?? el.value.length;
              const next = `${el.value.slice(0, at)}${plain}${el.value.slice(el.selectionEnd ?? at)}`;
              el.value = next;
              setText(next);
              grow();
              return;
            }
            if (!imgs.length) return;
            e.preventDefault();
            for (const f of imgs) {
              const path = await savePaste([...new Uint8Array(await f.arrayBuffer())], f.type.split("/")[1] ?? "png");
              if (path) add([path]);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && !e.isComposing && props.onQueue && !pick()) {
              e.preventDefault();
              send(true);
              return;
            }
            if (ignoredKey(e) || e.metaKey || e.ctrlKey || e.altKey) return;
            if ((e.key === "Backspace" || e.key === "Delete") && !e.isComposing) {
              const cut = eraseToken(el.value, el.selectionStart, el.selectionEnd, e.key === "Backspace");
              const pic = cut && [...nums()].find(([, x]) => x === cut.n)?.[0];
              if (cut && pic) {
                e.preventDefault();
                el.value = cut.text;
                setText(cut.text);
                el.setSelectionRange(cut.caret, cut.caret);
                remove(pic);
                grow();
                void refresh();
                return;
              }
            }
            if (e.key === "Escape" && !pick() && noModifiers(e)) {
              e.preventDefault();
              e.stopPropagation();
              setEngaged(false);
              el.blur();
              return;
            }
            const p = pick();
            if (p && !e.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const n = p.items.length;
                setSel((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
                return;
              }
              if (e.key === "Tab" && p.kind === "cmd") {
                e.preventDefault();
                complete(sel());
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                choose(sel());
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setPick(null);
                return;
              }
            }
            if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.isComposing && !e.shiftKey && !e.altKey && !e.metaKey) {
              const i = back();
              const browsing = i !== null && text() === sent()[i];
              if (e.key === "ArrowUp" && sent().length && (!text() || browsing)) {
                e.preventDefault();
                recall(i === null ? sent().length - 1 : Math.max(0, i - 1));
                return;
              }
              if (e.key === "ArrowDown" && browsing) {
                e.preventDefault();
                recall(i < sent().length - 1 ? i + 1 : null);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <DictateLive owner={voice} />
        <div class="composer-bar">
          <div class="plus-wrap">
            <button
              type="button"
              class="cbtn"
              classList={{ on: plusOpen() }}
              aria-label={t("첨부 및 기타")}
              onClick={(e) => {
                e.stopPropagation();
                setPlusOpen(!plusOpen());
              }}
            >
              <Icon name="plus" size={16} />
            </button>
            <Show when={plusOpen()}>
              <div
                class="plus-menu"
                role="menu"
                onClick={(e) => e.stopPropagation()}
              >
                <For each={plusItems()}>
                  {(it, i) => (
                    <>
                      <Show when={it.section && it.section !== plusItems()[i() - 1]?.section}>
                        <div class="plus-sec">{it.section}</div>
                      </Show>
                      <button
                        type="button"
                        class="plus-row"
                        role="menuitem"
                        onClick={() => {
                          setPlusOpen(false);
                          it.run({ insert });
                        }}
                      >
                        <Icon name={it.icon} size={16} />
                        <span class="plus-label">{it.label}</span>
                        <Show when={it.desc}><span class="plus-desc" title={it.desc}>{it.desc}</span></Show>
                        <Show when={it.keys}><kbd class="cpick-kbd">{it.keys}</kbd></Show>
                      </button>
                    </>
                  )}
                </For>
              </div>
            </Show>
          </div>
          <div class="composer-meta">{props.left}</div>
          <div class="composer-right">{props.right}</div>
          <Show when={inTauri}>
            <VoiceButton owner={voice} onText={dictated} />
          </Show>
          <Show when={props.running && props.onStop}>
            <Show
              when={props.stopKind === "stop"}
              fallback={
                <button class="send stop pause" type="button" onClick={() => props.onStop?.()} aria-label={t("작업 일시정지")} title={t("일시정지")}>
                  <span class="pause-glyph"><b /><b /></span>
                </button>
              }
            >
              <button class="send stop" type="button" onClick={() => props.onStop?.()} aria-label={t("응답 중지")} title={t("중지")}>
                <i />
              </button>
            </Show>
          </Show>
          <Show when={!props.running || !props.onStop || text().trim()}>
            <button class="send" classList={{ late: !!props.running && !!props.onStop }} type="submit" disabled={!ready()} aria-label={t("보내기")} title={t("보내기 (↵)")}>
              <Icon name="send" size={14} stroke={2.25} />
            </button>
          </Show>
        </div>
        <Show when={dragging() && dropTarget()?.add === add}>
          <div class="drop-hint">{t("놓아서 첨부")}</div>
        </Show>
      </form>
      <Show when={props.under || props.status}>
        <div class="ctray" classList={{ open: open() }} aria-hidden={!open()}>
          <div class="ctray-in">
            <Show when={props.under}><div class="composer-under">{props.under}</div></Show>
            <Show when={props.status}><div class="composer-status">{props.status}</div></Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
