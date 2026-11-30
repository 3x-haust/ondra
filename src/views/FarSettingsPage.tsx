// A settings tab with a connected device picked (Settings' 기기): that device's own settings for the
// tab, as it writes them (views/farPages.ts, asked over engine/remote.ts settingsPage), changed from
// here on that device (settingsChange): each line's switch, pick or text, its ⋯ buttons, a group's
// 추가. The answer is the tab as that device has it now; asked again when the window comes back to the
// front, unless something is being typed.
import { createSignal, For, Match, onCleanup, Show, Switch } from "solid-js";
import { createStore, produce, reconcile } from "solid-js/store";
import { askHost, hostName } from "../engine/hosts";
import { lang, t } from "../i18n";
import { toast, type SettingsTab } from "../state/ui";
import { Icon } from "../ui/Icon";
import { confirmAsk, ctxFor, openMenuAt, type MenuEntry } from "../ui/taskMenu";
import type { FarAction, FarChange, FarField, FarForm, FarPage, FarRow } from "./farPages";
import { GroupTitle, PageHead, Switch_ } from "./Settings";

/** why there is no answer: an older Ondra there doesn't know the question */
const older = (e: unknown) => (e instanceof Error ? e.message : String(e)).startsWith("unknown:");
const ICON: Record<string, string> = { delete: "trash", drop: "trash", run: "play", reset: "refresh", scan: "refresh", import: "download" };

/** a tab of the picked device's settings, its head included */
export function FarSettingsPage(props: { host: string; tab: SettingsTab }) {
  return <FarTab host={props.host} tab={props.tab} head />;
}
/** the groups of a tab of that device's only (일반 puts its own rows around them) */
export function FarGroups(props: { host: string; tab: string }) {
  return <FarTab host={props.host} tab={props.tab} />;
}

function FarTab(props: { host: string; tab: string; head?: boolean }) {
  const name = () => hostName(props.host);
  const [st, setSt] = createStore<{ page?: FarPage; error?: unknown }>({});
  // what is open to type in: a line's button ("<row>\n<action>"), a group's 추가 ("+<form>"), a page button ("\n<action>")
  const [open, setOpen] = createSignal<string | null>(null);
  const [draft, setDraft] = createStore<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);
  // a line's text being typed: not taken away by an answer
  let typing = false;

  /** the page as that device sent it: lines kept by id, so what is drawn stays */
  const put = (p: FarPage) => {
    setSt("error", undefined);
    setSt("page", reconcile(p, { key: "id", merge: true }));
    if (p.said) toast(p.said);
  };
  // 도구 starts a short-lived engine there the first time: more than the usual wait
  const load = () => askHost<FarPage>(props.host, "settingsPage", [props.tab, lang()], 120_000).then(put, (e) => setSt("error", e));
  void load();
  const again = () => !open() && !typing && void load();
  window.addEventListener("focus", again);
  onCleanup(() => window.removeEventListener("focus", again));

  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    toast(older(e) ? t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name: name() }) : msg && msg !== "bad request" ? `${t("{name}의 설정을 바꾸지 못했어요", { name: name() })} · ${msg}` : t("{name}의 설정을 바꾸지 못했어요", { name: name() }), "bad");
  };
  /** a change made there; the tab as it is now comes back (the old one again when it didn't go) */
  const change = async (c: FarChange) => {
    setBusy(true);
    try {
      put(await askHost<FarPage>(props.host, "settingsChange", [props.tab, c, lang()], 120_000));
      return true;
    } catch (e) {
      fail(e);
      void load();
      return false;
    } finally {
      setBusy(false);
    }
  };
  /** a line's switch, pick or slider: shown at once, then sent */
  const set = (r: FarRow, v: string | boolean | number) => {
    setSt("page", produce((p) => {
      const c = p?.groups.flatMap((g) => g.rows).find((x) => x.id === r.id)?.control;
      if (c?.kind === "switch") c.on = v as boolean;
      else if (c) c.value = v as never;
    }));
    void change({ row: r.id!, set: v });
  };

  /** a button: asked first when it loses something, or opened to type in first */
  const press = async (row: string, a: FarAction, title: string) => {
    if (a.input) {
      setDraft(reconcile({ [a.input.id]: a.input.value ?? "" }));
      setOpen(`${row}\n${a.id}`);
      if (a.input.load) {
        try {
          setDraft(a.input.id, await askHost<string>(props.host, "settingsChange", [props.tab, { row, read: a.id }, lang()], 120_000));
        } catch (e) {
          fail(e);
          setOpen(null);
        }
      }
      return;
    }
    if (a.danger) return confirmAsk({ title: `${title} · ${a.label}`, action: a.label, danger: true, run: () => void change({ row, do: a.id }) });
    await change({ row, do: a.id });
  };
  const menu = (r: FarRow) => (): MenuEntry[] => {
    const list = r.actions ?? [];
    const safe = list.filter((a) => !a.danger).map((a) => ({ id: a.id, label: a.label, icon: ICON[a.id] ?? (a.id.startsWith("to:") ? "arrow" : "pencil"), run: () => void press(r.id!, a, r.title) }));
    const danger = list.filter((a) => a.danger).map((a) => ({ id: a.id, label: a.label, icon: ICON[a.id] ?? "trash", danger: true, run: () => void press(r.id!, a, r.title) }));
    return [...safe, ...(safe.length && danger.length ? ["sep" as const] : []), ...danger];
  };
  const submit = async (row: string, a: FarAction) => {
    if (await change({ row, do: a.id, input: draft[a.input!.id] })) setOpen(null);
  };
  const add = async (f: FarForm) => {
    if (await change({ add: f.id, values: { ...draft } })) setOpen(null);
  };
  const startAdd = (f: FarForm) => {
    setDraft(reconcile(Object.fromEntries(f.fields.map((x) => [x.id, x.value ?? ""]))));
    setOpen(`+${f.id}`);
  };
  // an older Ondra there sends lines without ids: seen here, changed there
  const seenOnly = () => {
    const p = st.page;
    return !!p && !p.note && !p.actions && p.groups.some((g) => g.rows.length) && !p.groups.some((g) => g.add || g.rows.some((r) => r.id));
  };
  /** the action a key of `open` names, on its line or the page */
  const openAction = (row: string, a: FarAction) => open() === `${row}\n${a.id}`;

  return (
    <>
      <Show when={props.head}>
        <PageHead tab={props.tab as SettingsTab}>
          <For each={st.page?.actions}>
            {(a) => (
              <button class="btn sm" disabled={busy()} onClick={() => void press("", a, a.label)}>
                <Show when={ICON[a.id]}>{(i) => <Icon name={i()} size={14} />}</Show>
                {a.label}
              </button>
            )}
          </For>
        </PageHead>
      </Show>
      <Show when={st.page?.actions?.find((a) => openAction("", a))}>
        {(a) => <Editor field={a().input!} draft={draft} setDraft={setDraft} busy={busy()} ok={a().label} onOk={() => void submit("", a())} onCancel={() => setOpen(null)} />}
      </Show>
      <Show when={st.page?.note}><p class="set-quiet ag-far-note">{st.page!.note}</p></Show>
      <Show when={props.head && seenOnly()}><p class="set-quiet ag-far-note">{t("{name}의 설정이에요. 그 기기에서 바꿀 수 있어요", { name: name() })}</p></Show>
      <Show
        when={!st.error}
        fallback={<div class="set-group"><div class="empty-line">{older(st.error) ? t("{name}의 Ondra를 업데이트하면 볼 수 있어요", { name: name() }) : String((st.error as Error)?.message ?? st.error)}</div></div>}
      >
        <Show when={st.page} fallback={<div class="set-group"><div class="empty-line">{t("불러오는 중…")}</div></div>}>
          {(p) => (
            <>
              <Show when={p().empty}><div class="set-group"><div class="empty-line">{p().empty}</div></div></Show>
              <For each={p().groups}>
                {(g) => (
                  <>
                    <Show when={g.title}>{(title) => <GroupTitle title={title()} />}</Show>
                    <div class="set-group">
                      <For each={g.rows}>
                        {(r) => (
                          <>
                            <div class="set-row far-row" classList={{ two: !!r.sub, off: r.off, col: r.control?.kind === "text" && r.control.long }} data-set={r.title}>
                              <div class="set-label">
                                <b>{r.title}</b>
                                <Show when={r.sub}><span class="set-sub selectable">{r.sub}</span></Show>
                              </div>
                              <div class="set-value">
                                <Show when={r.value}><span class="set-quiet">{r.value}</span></Show>
                                <Control row={r} set={(v) => set(r, v)} text={(v) => void change({ row: r.id!, set: v })} typing={(on) => (typing = on)} />
                                <Show when={r.id && r.actions?.length}>
                                  <button
                                    class="icon-btn sm prov-more"
                                    classList={{ ctx: ctxFor() === `far:${r.id}` }}
                                    title={t("더 보기")}
                                    aria-label={t("{name} 더 보기", { name: r.title })}
                                    onClick={(e) => openMenuAt(`far:${r.id}`, menu(r), e.currentTarget.getBoundingClientRect())}
                                  >
                                    <Icon name="more" size={16} />
                                  </button>
                                </Show>
                              </div>
                            </div>
                            <Show when={r.actions?.find((a) => openAction(r.id ?? "", a))}>
                              {(a) => <Editor field={a().input!} draft={draft} setDraft={setDraft} busy={busy()} ok={t("저장")} onOk={() => void submit(r.id!, a())} onCancel={() => setOpen(null)} />}
                            </Show>
                          </>
                        )}
                      </For>
                      <Show when={g.add}>
                        {(f) => (
                          <Show
                            when={open() === `+${f().id}`}
                            fallback={
                              <button class="prov-add" onClick={() => startAdd(f())}>
                                <Icon name="plus" size={15} />
                                {f().label}
                              </button>
                            }
                          >
                            <div class="set-row col far-form">
                              <For each={f().fields}>{(x) => <Field field={x} value={draft[x.id] ?? ""} set={(v) => setDraft(x.id, v)} />}</For>
                              <div class="far-edit-foot">
                                <button class="btn ghost sm" onClick={() => setOpen(null)}>{t("취소")}</button>
                                <button class="btn primary sm" disabled={busy()} onClick={() => void add(f())}>{f().label}</button>
                              </div>
                            </div>
                          </Show>
                        )}
                      </Show>
                    </div>
                  </>
                )}
              </For>
            </>
          )}
        </Show>
      </Show>
    </>
  );
}

/** a line's own control, as that device described it */
function Control(props: { row: FarRow; set: (v: string | boolean | number) => void; text: (v: string) => void; typing: (on: boolean) => void }) {
  const c = () => props.row.control;
  return (
    <Switch>
      <Match when={c()?.kind === "switch" && c()} keyed>{(x) => x.kind === "switch" && <Switch_ label={props.row.title} on={x.on} set={(v) => props.set(v)} />}</Match>
      <Match when={c()?.kind === "pick" && c()} keyed>
        {(x) =>
          x.kind === "pick" && (
            <select class="select" aria-label={props.row.title} value={x.value} onChange={(e) => props.set(e.currentTarget.value)}>
              <For each={x.options}>{(o) => <option value={o.id}>{o.label}</option>}</For>
            </select>
          )
        }
      </Match>
      <Match when={c()?.kind === "range" && c()} keyed>
        {(x) =>
          x.kind === "range" && (
            <div class="set-volume">
              <input type="range" min={x.min} max={x.max} step={x.step} aria-label={props.row.title} value={x.value} onChange={(e) => props.set(Number(e.currentTarget.value))} />
              <span class="set-volume-n">{x.value}</span>
            </div>
          )
        }
      </Match>
      <Match when={c()?.kind === "text" && c()} keyed>
        {(x) =>
          x.kind === "text" &&
          (x.long ? (
            <textarea
              class="textarea plain far-long"
              rows={4}
              aria-label={props.row.title}
              placeholder={x.placeholder}
              value={x.value}
              onFocus={() => props.typing(true)}
              onBlur={() => props.typing(false)}
              onChange={(e) => e.currentTarget.value !== x.value && props.text(e.currentTarget.value)}
            />
          ) : (
            <input
              class="input far-text"
              aria-label={props.row.title}
              placeholder={x.placeholder}
              value={x.value}
              onFocus={() => props.typing(true)}
              onBlur={() => props.typing(false)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              onChange={(e) => e.currentTarget.value.trim() && e.currentTarget.value !== x.value && props.text(e.currentTarget.value)}
            />
          ))
        }
      </Match>
    </Switch>
  );
}

/** what a button takes first, under its line */
function Editor(props: { field: FarField; draft: Record<string, string>; setDraft: (k: string, v: string) => void; busy: boolean; ok: string; onOk: () => void; onCancel: () => void }) {
  return (
    <div class="set-row col far-form">
      <Field field={props.field} value={props.draft[props.field.id] ?? ""} set={(v) => props.setDraft(props.field.id, v)} onEnter={props.onOk} />
      <div class="far-edit-foot">
        <button class="btn ghost sm" onClick={props.onCancel}>{t("취소")}</button>
        <button class="btn primary sm" disabled={props.busy} onClick={props.onOk}>{props.ok}</button>
      </div>
    </div>
  );
}

function Field(props: { field: FarField; value: string; set: (v: string) => void; onEnter?: () => void }) {
  const f = () => props.field;
  return (
    <label class="far-field">
      <span>{f().label}</span>
      <Switch
        fallback={
          <input
            class="input"
            type={f().kind === "secret" ? "password" : "text"}
            autocomplete="off"
            spellcheck={false}
            placeholder={f().placeholder}
            value={props.value}
            onInput={(e) => props.set(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Enter" && props.onEnter?.()}
          />
        }
      >
        <Match when={f().kind === "pick"}>
          <select class="select" value={props.value} onChange={(e) => props.set(e.currentTarget.value)}>
            <For each={f().options}>{(o) => <option value={o.id}>{o.label}</option>}</For>
          </select>
        </Match>
        <Match when={f().kind === "long"}>
          <textarea class="textarea plain far-long" rows={6} spellcheck={false} placeholder={f().placeholder} value={props.value} onInput={(e) => props.set(e.currentTarget.value)} />
        </Match>
      </Switch>
    </label>
  );
}
