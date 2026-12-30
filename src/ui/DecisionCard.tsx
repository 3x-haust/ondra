import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { createStore } from "solid-js/store";
import { lineHead, projectById, state, taskById } from "../state/store";
import type { Block, Decision, Task } from "../state/types";
import { inBrowserShare } from "../lib/native";
import { ignoredKey, noModifiers, shortcutOverlay, viewKey } from "../lib/shortcuts";
import { openBrowser, openPanel, openTask, paneEl, type View } from "../state/ui";
import { usePaneFocused, useView } from "../state/panes";
import { decide } from "../engine/tasks";
import { askApp } from "../state/shelf";
import { initial, missing, takesSecret, type FormValues } from "../engine/form";
import { Fold } from "./Fold";
import { FormFields } from "./FormFields";
import { BlockView } from "./Blocks";
import { Icon } from "./Icon";
import { bareLabel, dropAsked, whyOf } from "./decisionText";
import { ProjectBadge } from "./ProjectBadge";
import { t as tr } from "../i18n";

export { answerOf } from "../state/answered";

export function AnsweredCard(props: { q: string; a: string }) {
  return (
    <div class="decision-done">
      <Icon name="message" size={14} />
      <span class="decision-done-q">{props.q}</span>
      <Icon name="arrow" size={12} class="decision-done-to" />
      <span class="decision-done-a">{props.a}</span>
    </div>
  );
}

const ownDrafts = new Map<string, string>();
const [tucked, setTucked] = createSignal<ReadonlySet<string>>(new Set());

const inOwnProject = (x: { project?: string }, v: View) => {
  return v.name === "main" && !!x.project && v.project === x.project;
};

export function DecisionCard(props: { d: Decision; showTask?: boolean; crumb?: boolean; dock?: boolean; keys?: boolean; ownBelow?: boolean }) {
  const t = () => taskById(props.d.taskId);
  const context = (): Block[] => {
    if (props.d.context.length) return props.d.context;
    const list = t()?.entries ?? [];
    const from = list.map((e) => e.kind).lastIndexOf("user") + 1;
    const out: Block[] = [];
    for (const e of list.slice(from)) {
      if (e.kind === "block" && !["plan", "now", "ask", "done"].includes(String((e.block as { type?: string }).type))) out.push(e.block);
      if (e.kind === "text" && e.text.trim()) out.push({ type: "text", text: e.text.trim() } as Block);
    }
    return dropAsked(out.slice(-4));
  };
  const loginUrl = () => {
    if (!/로그인|login|sign.?in|인증/i.test(`${props.d.question} ${props.d.options.map((o) => o.label).join(" ")}`)) return undefined;
    const x = t();
    if (!x) return undefined;
    for (let i = x.entries.length - 1; i >= 0; i--) {
      const e = x.entries[i];
      if (e.kind !== "tool" || e.tool.kind !== "browser") continue;
      const m = `${e.tool.detail ?? ""} ${e.tool.target}`.match(/https?:\/\/[^\s"'<>]+/);
      if (m) return m[0];
    }
    return x.entries.some((e) => e.kind === "tool" && e.tool.kind === "browser") ? "" : undefined;
  };
  const openLogin = () => {
    const x = t();
    if (x?.host) {
      openTask(x.id);
      return openPanel("browser");
    }
    const u = loginUrl();
    openBrowser(u || undefined);
  };
  const [typed, setTyped_] = createSignal(ownDrafts.get(props.d.id) ?? "");
  const setTyped = (v: string) => {
    setTyped_(v);
    if (v) ownDrafts.set(props.d.id, v);
    else ownDrafts.delete(props.d.id);
  };
  const own_ = () => !props.d.ui && !props.ownBelow && !takesSecret(props.d);
  const n = () => props.d.options.length;
  const count = () => n() + (own_() ? 1 : 0);
  const [hi, setHi] = createSignal(-1);
  const [writing, setWriting] = createSignal(!!typed());
  const [open, setOpen] = createSignal(false);
  const long = () => !!props.dock && form().length > 2 && !props.d.taskId.startsWith("main:");
  const shut = () => long() && !open();
  const small = () => !!props.dock && tucked().has(props.d.id);
  const headClick = (e: MouseEvent) => {
    const at = e.target as HTMLElement;
    if (props.dock && at.closest(".decision-head, .decision-crumb") && !at.closest("button, a") && !getSelection()?.toString()) tuck();
  };
  const tuck = () => setTucked((was) => {
    const next = new Set(was);
    if (!next.delete(props.d.id)) next.add(props.d.id);
    return next;
  });
  let own: HTMLInputElement | undefined;
  let list: HTMLDivElement | undefined;
  let sent = false;
  const form = () => props.d.form ?? [];
  const [values, setValues] = createStore<FormValues>(Object.fromEntries(form().map((f) => [f.id, initial(f)])));
  const [lacking, setLacking] = createSignal<string>();
  const send = async (answer: string) => {
    if (sent) return;
    const chosen = form().length > 0 && props.d.options.some((o) => o.id === answer);
    const gap = chosen ? missing(form(), values) : undefined;
    setLacking(gap);
    if (gap) return void card?.querySelector<HTMLElement>(".dform-field.missing input, .dform-field.missing textarea, .dform-field.missing button")?.focus();
    sent = true;
    const u = loginUrl();
    const host = t()?.host;
    if (u !== undefined) await (host ? askApp(host, "browserShare", [props.d.taskId, u || null], 5_000) : inBrowserShare(t()?.space ?? state.space, u || undefined)).catch(() => {});
    const id = props.d.id;
    void decide(id, answer, chosen ? { ...values } : undefined);
    ownDrafts.delete(id);
  };
  const point = (i: number) => {
    if (i >= n()) return choose(i);
    setHi(i);
    card.querySelectorAll<HTMLButtonElement>(".decision-opt:not(.decision-own), .decision-chip:not(.own)")[i]?.focus();
  };
  const choose = (i: number) => {
    if (i < n()) return void send(props.d.options[i].id);
    setHi(i);
    setWriting(true);
    queueMicrotask(() => own?.focus());
  };
  const sendTyped = () => {
    const v = typed().trim();
    if (v) void send(v);
  };
  const composing = () => [...(paneEl() ?? document).querySelectorAll<HTMLTextAreaElement>(".composer textarea")].some((x) => x.value.trim());
  const here = useView();
  const focused = usePaneFocused();
  const anywhere = (e: KeyboardEvent) => {
    if (props.keys === false || small() || form().length || !focused() || !viewKey(e) || !noModifiers(e) || !/^[1-9]$/.test(e.key) || Number(e.key) > count()) return;
    const el = document.activeElement;
    if (el && list?.contains(el)) return;
    if (composing()) return;
    e.preventDefault();
    point(Number(e.key) - 1);
  };
  window.addEventListener("keydown", anywhere);
  onCleanup(() => window.removeEventListener("keydown", anywhere));
  const keys = (e: KeyboardEvent) => {
    if (!viewKey(e) || !noModifiers(e)) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const down = e.key === "ArrowDown";
      const i = hi() < 0 ? (down ? 0 : count() - 1) : (hi() + (down ? 1 : -1) + count()) % count();
      if (i === n()) (setHi(i), own?.focus());
      else point(i);
    } else if (e.key === "Enter" && hi() >= 0) {
      e.preventDefault();
      choose(hi());
    } else if (!form().length && /^[1-9]$/.test(e.key) && Number(e.key) <= count()) {
      e.preventDefault();
      point(Number(e.key) - 1);
    }
  };
  const ownKeys = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      const allowed = !ignoredKey(e) && noModifiers(e) && !shortcutOverlay();
      e.preventDefault();
      if (allowed) sendTyped();
      return;
    }
    if (ignoredKey(e) || !noModifiers(e) || shortcutOverlay()) return;
    if (e.key === "Escape" && props.dock) {
      e.preventDefault();
      e.stopPropagation();
      setWriting(false);
      return;
    }
    if (e.key === "ArrowUp" && list) {
      e.preventDefault();
      setHi(n() - 1);
      list.focus();
    }
  };
  const why = createMemo(() => (props.dock ? whyOf(context()) : ""));
  const more = () => !!props.dock && (long() || context().some((b) => (b as { type?: string }).type !== "text") || context().length > 1 || why().length > 90);
  const roomy = () => props.d.options.some((o) => o.note) || props.d.options.some((o) => o.label.length > 24);
  let card!: HTMLDivElement;
  const Form = () => (
    <Show when={form().length}>
      <FormFields form={form()} values={values} set={setValues} missing={lacking()} idBase={props.d.id} />
    </Show>
  );
  const toggle = () => void setOpen(!open());
  const crumb = () => (props.showTask !== false && props.crumb !== false ? t() : undefined);
  const Crumb = (p: { x: Task }) => (
    <button class="decision-src" onClick={() => openTask(p.x.id)} title={lineHead(p.x).title}>
      <Show when={!inOwnProject(p.x, here())}>
        <Show when={p.x.project ? projectById(p.x.project!) : undefined} fallback={<span>{tr("프로젝트 없음")}</span>}>
          {(pr) => (
            <>
              <ProjectBadge name={pr().name} />
              <span>{pr().name}</span>
            </>
          )}
        </Show>
        <span class="decision-src-sep">/</span>
      </Show>
      <span class="decision-src-title">{lineHead(p.x).title}</span>
    </button>
  );
  const Login = () => (
    <Show when={loginUrl() !== undefined}>
      <button class="decision-login" onClick={openLogin}>
        <Icon name="globe" size={14} />
        <span>{tr("브라우저에서 로그인")}</span>
        <Show when={loginUrl()}>{(u) => <span class="muted">{u().replace(/^https?:\/\/(www\.)?/, "").split("?")[0]}</span>}</Show>
      </button>
    </Show>
  );
  const Rec = () => <span class="decision-rec">{tr("추천")}</span>;
  const Meta = () => (
    <>
      <Show when={props.d.round && props.d.round.total > 1}>
        <span class="decision-step">{props.d.round!.n}/{props.d.round!.total}</span>
      </Show>
      <Show when={props.d.clarity}>
        {(c) => (
          <span
            class="decision-clarity"
            classList={{ low: c().score >= 0.8 }}
            title={(c().parts ?? []).map((p) => `${p.label} ${Math.round(p.score * 100)}%`).join(" · ") || undefined}
          >
            {tr("모호함 {n}%", { n: Math.round((1 - c().score) * 100) })}
          </span>
        )}
      </Show>
    </>
  );
  const OwnInput = () => (
    <>
      <input
        ref={own}
        class="decision-input"
        placeholder={tr("다른 답")}
        aria-label={tr("다른 답")}
        value={typed()}
        onFocus={() => setHi(n())}
        onInput={(e) => setTyped(e.currentTarget.value)}
        onKeyDown={ownKeys}
      />
      <Show when={typed().trim()}>
        <button type="submit" class="decision-go" aria-label={tr("응답")} title={`${tr("응답")} ↵`}>
          <Icon name="send" size={12} stroke={2.25} />
        </button>
      </Show>
    </>
  );
  return (
    <div class="decision" ref={card} classList={{ stalled: props.d.kind === "stalled", dock: !!props.dock, open: open(), small: small(), form: form().length > 0 }} onClick={headClick}>
      <Show
        when={props.dock}
        fallback={
          <>
            <div class="decision-q">
              <Icon name={props.d.kind === "stalled" ? "pause" : "message"} size={14} />
              <span>{props.d.question}</span>
              <Meta />
            </div>
            <Login />
            <Show when={crumb()}>{(x) => <Crumb x={x()} />}</Show>
          </>
        }
      >
        <Show when={crumb()}>{(x) => <Fold open={!small()} class="decision-crumb"><Crumb x={x()} /></Fold>}</Show>
        <button class="icon-btn sm decision-tuck" aria-expanded={!small()} title={small() ? tr("펼치기") : tr("접기")} aria-label={small() ? tr("펼치기") : tr("접기")} onClick={tuck}>
          <Icon name="chevron" size={14} />
        </button>
        <div class="decision-head">
          <span class="decision-q-text">{props.d.question}</span>
          <Meta />
        </div>
        <Fold open={!small()}>
          <div class="decision-body">
        <Show when={why() && !open()}><p class="decision-why">{why()}</p></Show>
        <Show when={more() && !shut()}>
          <button class="decision-more" aria-expanded={open()} onClick={toggle}>
            {open() ? tr("접기") : tr("자세히 보기")}
            <Icon name="chevron" size={12} />
          </button>
        </Show>
      <Show when={more()}>
        <div class="decision-fold" inert={!open()}>
          <div class="decision-fold-in">
            <Show when={context().length}>
              <div class="decision-ctx"><For each={context()}>{(b) => <BlockView block={b} />}</For></div>
            </Show>
          </div>
        </div>
      </Show>
      <Show when={!shut()}><Form /></Show>
      <Show when={shut()}>
        <div class="decision-chips"><button class="decision-chip open" onClick={toggle}>{tr("답하기")}</button></div>
      </Show>
          <Show when={!shut()}>
          <div class="decision-chips" classList={{ rows: roomy(), split: !roomy() && !writing() }} role="group" aria-label={props.d.question}>
            <Show
              when={!writing()}
              fallback={
                <form
                  class="decision-own-line"
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendTyped();
                  }}
                >
                  <OwnInput />
                  <button type="button" class="decision-back" aria-label={tr("취소")} title={`${tr("취소")} esc`} onClick={() => setWriting(false)}>
                    <Icon name="x" size={12} />
                  </button>
                </form>
              }
            >
              <Login />
              <For each={props.d.options}>
                {(o, i) => (
                  <button class="decision-chip" classList={{ primary: !!o.primary }} onClick={() => choose(i())}>
                    <Show when={props.keys !== false && !form().length}><span class="decision-n">{i() + 1}</span></Show>
                    <span class="decision-text">
                      <span class="decision-top">
                        <span class="decision-label">{bareLabel(o.label)}</span>
                        <Show when={o.primary && roomy() && !form().length && !props.d.ui}><Rec /></Show>
                      </span>
                      <Show when={o.note}><span class="decision-note">{o.note}</span></Show>
                    </span>
                  </button>
                )}
              </For>
              <Show when={own_()}>
                <button class="decision-chip own" onClick={() => choose(n())}>
                  <Show when={props.keys !== false && !form().length}><span class="decision-n">{n() + 1}</span></Show>
                  <span class="decision-label">{tr("다른 답")}</span>
                </button>
              </Show>
            </Show>
          </div>
          </Show>
          </div>
        </Fold>
      </Show>
      <Show when={!props.dock}>
        <Show when={(props.showTask !== false || props.d.context.length) && context().length}>
          <div class="decision-ctx"><For each={context()}>{(b) => <BlockView block={b} />}</For></div>
        </Show>
        <Form />
        <div class="decision-list" role="group" aria-label={props.d.question} tabIndex={0} onKeyDown={keys} onMouseLeave={() => hi() < n() && setHi(-1)} ref={list}>
          <For each={props.d.options}>
            {(o, i) => (
              <button class="decision-opt" classList={{ on: hi() === i(), primary: !!o.primary }} onFocus={() => setHi(i())} onClick={() => choose(i())}>
                <Show when={!form().length}><span class="decision-n">{i() + 1}</span></Show>
                <span class="decision-text">
                  <span class="decision-top">
                    <span class="decision-label">{bareLabel(o.label)}</span>
                    <Show when={o.primary && !form().length && !props.d.ui}><Rec /></Show>
                  </span>
                  <Show when={o.note}><span class="decision-note">{o.note}</span></Show>
                </span>
              </button>
            )}
          </For>
          <Show when={own_()}>
            <form
              class="decision-opt decision-own"
              classList={{ on: hi() === n() }}
              onClick={(e) => e.target === e.currentTarget && own?.focus()}
              onSubmit={(e) => {
                e.preventDefault();
                sendTyped();
              }}
            >
              <Show when={!form().length}><span class="decision-n">{n() + 1}</span></Show>
              <OwnInput />
            </form>
          </Show>
        </div>
      </Show>
    </div>
  );
}
