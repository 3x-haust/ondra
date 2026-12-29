import { createEffect, createMemo, createSignal, createUniqueId, For, onCleanup, Show } from "solid-js";
import { callAccounts, loadCallChoices, type CallModel, type CallModelPage } from "../engine/callModel";
import { t } from "../i18n";
import { loadEmail } from "../state/limits";
import { setView } from "../state/ui";
import { accountName } from "./AccountPicker";
import { Icon } from "./Icon";
import { placePop, prettyModel, usePop } from "./ModelPicker";

const searchable = (s: string) => s.toLowerCase().replace(/[\s._-]+/g, "");
const label = (m: CallModel) => m.name || prettyModel(m.model);
const limit = (m?: CallModel) => [m?.image === false && t("음성만"), m?.tools === false && t("도구 없음")].filter(Boolean).join(" · ");

export function CallModelPicker(props: { agent: string; page: CallModelPage; set: (id: string) => void; remote?: boolean; busy?: boolean }) {
  const [open, setOpen] = usePop();
  const [loading, setLoading] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal("");
  const id = createUniqueId();
  let trigger!: HTMLButtonElement;
  let menu!: HTMLDivElement;
  let input!: HTMLInputElement;
  const selected = () => props.page.model;
  const follows = () => props.page.pick === "auto";
  const title = () => selected() ? label(selected()!) : t("모델 선택");
  const detail = () => {
    const m = selected();
    if (!m) return follows() ? t("연결된 모델 없음") : t("다시 선택해 주세요");
    return [follows() ? t("{name}의 모델 그대로", { name: props.agent }) : props.page.names[m.account], m.api && t("API 사용"), limit(m)].filter(Boolean).join(" · ");
  };
  const rows = createMemo(() => {
    const q = searchable(query());
    const list = props.page.choices.filter((m) => !q || [label(m), m.model, props.page.names[m.account]].some((s) => searchable(s).includes(q)));
    return [
      ...((props.page.choices.length || !follows()) && (!q || searchable(t("{name}의 모델 그대로", { name: props.agent })).includes(q)) ? [{ id: "auto", account: "", name: t("{name}의 모델 그대로", { name: props.agent }), sub: props.page.agent ? label(props.page.agent) : t("연결된 모델 없음"), group: "" }] : []),
      ...list.map((m, i) => ({
        id: m.id, account: props.page.names[m.account], name: label(m), sub: limit(m),
        group: list[i - 1]?.account === m.account ? "" : [props.page.names[m.account], m.api && t("API 사용")].filter(Boolean).join(" · "),
      })),
    ];
  });
  const index = () => Math.max(0, rows().findIndex((r) => r.id === cursor()));
  const show = () => {
    setQuery("");
    setCursor(props.page.pick);
    setOpen(true);
    if (!props.remote) {
      const accounts = callAccounts();
      for (const a of accounts) {
        if (!a.connection && accounts.some((b) => b.id !== a.id && accountName(a, true) === accountName(b, true))) void loadEmail(a.id).catch(() => {});
      }
      setLoading(true);
      void loadCallChoices().finally(() => setLoading(false));
    }
  };
  const choose = (key: string) => {
    if (key !== props.page.pick) props.set(key);
    setOpen(false);
    trigger.focus({ preventScroll: true });
  };
  const navigate = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    const list = rows();
    if (!list.length) return;
    if (e.key === "Enter") {
      e.preventDefault();
      choose(list[index()].id);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      setCursor(list[(index() + (e.key === "ArrowUp" ? -1 : 1) + list.length) % list.length].id);
    }
  };
  createEffect(() => {
    if (!open()) return;
    const field = input;
    const place = () => placePop(menu);
    const body = trigger.closest(".settings-body");
    window.addEventListener("resize", place);
    body?.addEventListener("scroll", place);
    queueMicrotask(() => { if (field.isConnected) field.focus({ preventScroll: true }); });
    onCleanup(() => {
      window.removeEventListener("resize", place);
      body?.removeEventListener("scroll", place);
      if (document.activeElement === field || document.activeElement === document.body) trigger.focus({ preventScroll: true });
    });
  });
  createEffect(() => {
    if (!open()) return;
    const active = rows().length ? id + "-" + index() : "";
    queueMicrotask(() => {
      if (!open()) return;
      placePop(menu);
      const el = document.getElementById(active);
      if (!el) return;
      const parent = el.parentElement!;
      if (!index()) parent.scrollTop = 0;
      else if (el.offsetTop < parent.scrollTop) parent.scrollTop = el.offsetTop;
      else if (el.offsetTop + el.clientHeight > parent.scrollTop + parent.clientHeight) parent.scrollTop = el.offsetTop + el.clientHeight - parent.clientHeight;
    });
  });
  return <div class="set-row agent-call-row call-model-row" data-set={t("통화 모델")}>
    <Icon name="brain" />
    <label class="call-name" for={id + "-trigger"}>{t("통화 모델")}</label>
    <span class="call-meta" classList={{ warn: !selected() }} title={detail()}>{detail()}</span>
    <div class="picker call-picker" onClick={(e) => e.stopPropagation()} onFocusOut={(e) => {
      if (open() && e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }}>
      <button type="button" class="call-select" id={id + "-trigger"} ref={trigger} aria-haspopup="listbox" aria-expanded={open()} aria-controls={open() ? id : undefined}
        aria-label={[t("통화 모델"), title(), detail()].join(" · ")} title={[title(), detail()].join(" · ")} disabled={props.busy}
        onClick={() => open() ? setOpen(false) : show()} onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); show(); } }}>
        <span>{title()}</span><Icon name="down" size={14} />
      </button>
      <Show when={open()}>
        <div class="pop model-pop call-model-pop" ref={menu}>
          <div class="model-find">
            <Icon name="search" size={14} />
            <input role="combobox" aria-label={t("모델 찾기")} aria-expanded="true" aria-autocomplete="list" aria-controls={id}
              aria-activedescendant={rows().length ? id + "-" + index() : undefined} ref={input} placeholder={t("모델 찾기")}
              value={query()} onInput={(e) => { setQuery(e.currentTarget.value); setCursor(""); }} onKeyDown={navigate} />
          </div>
          <div class="pop-scroll" role="listbox" id={id} aria-label={t("통화 모델")}>
            <For each={rows()}>{(row, i) => <>
              <Show when={row.group}><div class="pop-label" aria-hidden="true" title={row.group}>{row.group}</div></Show>
              <button type="button" tabIndex={-1} role="option" aria-selected={props.page.pick === row.id} id={id + "-" + i()} class="pop-item"
                classList={{ on: props.page.pick === row.id, current: index() === i() }}
                aria-label={[row.name, row.account, row.sub].filter(Boolean).join(" · ")} title={[row.name, row.account, row.sub].filter(Boolean).join(" · ")}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(row.id)}>
                <span class="pop-item-main">{row.name}</span>
                <Show when={row.sub}><span class="pop-item-sub">{row.sub}</span></Show>
                <Show when={props.page.pick === row.id}><Icon name="check" size={14} /></Show>
              </button>
            </>}</For>
            <Show when={loading() || !rows().length}>
              <div class="pop-empty" role="status">{loading() ? t("모델 불러오는 중…") : props.page.choices.length ? t("검색 결과가 없어요") : t("연결된 모델 없음")}</div>
            </Show>
          </div>
          <div class="call-model-foot">
            <span>{t("통화에만 적용돼요. 구독 사용량이나 API 요금이 발생할 수 있어요.")}</span>
            <Show when={!props.remote}>
              <button type="button" class="btn sm ghost" onClick={() => { setOpen(false); setView({ name: "settings", tab: "accounts" }); }}>{props.page.choices.length ? t("계정 관리") : t("계정 연결하기")}<Icon name="arrow" size={12} /></button>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  </div>;
}
