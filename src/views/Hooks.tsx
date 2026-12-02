// Settings › 훅: shell commands that run on agent events (hooks).
// Saved as JSON in the app's data folder; extensions/hooks.ts reads it in every job.
import { createSignal, For, onMount, Show } from "solid-js";
import { kept } from "../state/viewState";
import { hooksLoad } from "../lib/native";
import { ownSpaces } from "../state/store";
import { toast } from "../state/ui";
import { Fold } from "../ui/Fold";
import { EmptyState, PageHead } from "./Settings";
import { farData, FarLoaded } from "./farData";
import { createSpacePick, SpacePick } from "./SpacePick";
import { hooksFor } from "./hooksFor";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";

export { EVENTS, forTools, saveHooks, newHook, commandPatch, type Hook, type HookEvent } from "../engine/hooksData";
import { EVENTS, forTools, saveHooks, newHook, commandPatch, type Hook, type HookEvent } from "../engine/hooksData";

/** what the hooks page reads and writes: this device's hooks, or a connected device's (FarHooks) */
export interface HookSource {
  /** the workspaces hooks may be for, as that device names them */
  spaces: () => { id: string; label: string }[];
  /** none until read */
  list: () => Hook[] | undefined;
  save: (next: Hook[]) => void;
}

function localHooks(): HookSource {
  const [list, setList] = createSignal<Hook[]>();
  onMount(async () => {
    try {
      const v = JSON.parse(await hooksLoad());
      setList(Array.isArray(v) ? v : []);
    } catch {
      setList([]);
    }
  });
  return {
    spaces: () => ownSpaces().map((s) => ({ id: s.id, label: t(s.label) })),
    list,
    save: (next) => {
      setList(next);
      saveHooks(next).catch((e) => toast(t("저장하지 못했어요 · {e}", { e: String(e) }), "bad"));
    },
  };
}

/** Settings › 훅 of a connected device: its hooks on this same page, written there whole */
export function FarHooks(props: { host: string }) {
  const far = farData<{ list: Hook[]; spaces: { id: string; label: string }[] }>(props.host, "hooks");
  const src: HookSource = {
    spaces: () => far.data()?.spaces ?? [],
    list: () => far.data()?.list,
    save: (next) => {
      far.show((v) => ({ ...v, list: next }));
      void far.write(next);
    },
  };
  return (
    <FarLoaded host={props.host} tab="hooks" ready={!!far.data()} older={far.older()}>
      <HooksPage src={src} />
    </FarLoaded>
  );
}

export function HooksTab() {
  return <HooksPage src={localHooks()} />;
}

function HooksPage(props: { src: HookSource }) {
  const src = props.src;
  const list = () => src.list() ?? [];
  const loaded = () => !!src.list();
  const [space, setSpace] = createSpacePick();
  // that device's: the one picked while it has it, else its first
  const [farSpace, setFarSpace] = createSignal<string>();
  const spaceNow = () => (src.spaces().some((s) => s.id === (farSpace() ?? space())) ? (farSpace() ?? space()) : (src.spaces()[0]?.id ?? space()));
  const pick = (id: string) => (setFarSpace(id), setSpace(id));
  const shown = () => hooksFor(list(), spaceNow(), src.spaces().map((s) => s.id));
  // "훅에 넘기는 값" stays open once opened
  const [more, setMore] = kept("settings.hooks.more", false);
  const save = (next: Hook[]) => src.save(next);
  const patch = (id: string, p: Partial<Hook>) => save(list().map((h) => (h.id === id ? { ...h, ...p } : h)));
  const setCommand = (h: Hook, command: string) => patch(h.id, commandPatch(h, command));
  const add = () => {
    save([...list(), newHook(spaceNow())]);
    requestAnimationFrame(() => [...document.querySelectorAll<HTMLTextAreaElement>(".hk-cmd")].pop()?.focus());
  };

  return (
    <>
      <PageHead tab="hooks">
        <SpacePick space={spaceNow()} onPick={pick} spaces={src.spaces()} />
        <Show when={shown().length}>
          <button class="btn sm" onClick={add}><Icon name="plus" size={14} />{t("추가")}</button>
        </Show>
      </PageHead>
      <div class="set-group">
        <For each={shown()} fallback={
          <Show when={loaded()} fallback={<div class="empty-line">{t("불러오는 중…")}</div>}>
            <EmptyState icon="bolt" title={t("훅 없음")} desc={t("도구를 쓰기 전후나 작업이 끝날 때 내 명령을 돌려요. 예: 수정 뒤 포맷터 실행")}>
              <button class="btn sm" onClick={add}><Icon name="plus" size={14} />{t("훅 만들기")}</button>
            </EmptyState>
          </Show>
        }>
          {(h) => (
            <div class="hk-row" classList={{ off: !h.enabled && !!h.command.trim() }}>
              <div class="hk-line">
                <label class="hk-field">
                  <span>{t("시점")}</span>
                  <select class="select" value={h.event} onChange={(e) => patch(h.id, { event: e.currentTarget.value as HookEvent })}>
                    <For each={EVENTS}>{(ev) => <option value={ev.id}>{t(ev.label)}</option>}</For>
                  </select>
                </label>
                <label class="hk-field">
                  <span>{t("워크스페이스|one")}</span>
                  <select class="select" value={h.space ?? ""} onChange={(e) => patch(h.id, { space: e.currentTarget.value || undefined })}>
                    <option value="">{t("전체")}</option>
                    <For each={src.spaces()}>{(sp) => <option value={sp.id}>{sp.label}</option>}</For>
                  </select>
                </label>
                <Show when={forTools(h.event)}>
                  <label class="hk-field">
                    <span>{t("도구|one")}</span>
                    <input
                      class="input hk-matcher"
                      placeholder={t("모든 도구")}
                      title={t("여러 개는 edit|write")}
                      value={h.matcher}
                      onChange={(e) => patch(h.id, { matcher: e.currentTarget.value.trim() })}
                    />
                  </label>
                </Show>
              </div>
              <div class="hk-acts">
                <button
                  class="switch"
                  classList={{ on: h.enabled }}
                  role="switch"
                  aria-checked={h.enabled}
                  disabled={!h.command.trim()}
                  title={h.enabled ? t("켜짐") : t("꺼짐")}
                  aria-label={h.enabled ? t("훅 켜짐") : t("훅 꺼짐")}
                  onClick={() => patch(h.id, { enabled: !h.enabled })}
                ><i /></button>
                <button class="icon-btn" title={t("삭제")} aria-label={t("삭제")} onClick={() => save(list().filter((x) => x.id !== h.id))}><Icon name="trash" size={14} /></button>
              </div>
              <textarea
                class="hk-cmd"
                rows={2}
                spellcheck={false}
                placeholder={t("실행할 명령")}
                value={h.command}
                onChange={(e) => setCommand(h, e.currentTarget.value)}
                aria-label={t("실행할 명령")}
              />
            </div>
          )}
        </For>
      </div>
      <button class="hk-more" classList={{ on: more() }} onClick={() => setMore(!more())}>
        <Icon name="chevron" size={12} />
        {t("훅에 넘기는 값")}
      </button>
      <Fold open={more()}>
        <dl class="hk-doc">
          <dt>{t("입력")}</dt>
          <dd><code>event</code> <code>cwd</code> <code>tool</code> <code>input</code> <code>output</code> <code>prompt</code></dd>
          <dt>{t("환경 변수")}</dt>
          <dd><code>ONDRA_HOOK_EVENT</code> <code>ONDRA_TOOL_NAME</code></dd>
          <dt>{t("차단")}</dt>
          <dd>{t("도구를 쓰기 전 훅이 0이 아닌 코드로 끝나면 그 도구를 막아요")}</dd>
          <dt>{t("제한 시간")}</dt>
          <dd>{t("60초")}</dd>
        </dl>
      </Fold>
    </>
  );
}
