import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { kept } from "../state/viewState";
import { setState, state } from "../state/store";
import { tokens } from "../ui/bits";
import { FoldRow, GroupTitle, PageHead, Switch_ } from "./Settings";
import { createStore } from "solid-js/store";
import { askHost } from "../engine/hosts";
import { farFail, older } from "./farData";
import { FarSettingsPage } from "./FarSettingsPage";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";
import { loadWorkerTools, type EngineContext } from "./contextData";
import { canSwitchOff, enabledToolTokens, enabledTools, firstSentence, isKorean, isOff, skillSource, skillTokens, toolLine, toolMore, toolSource } from "../engine/agentTools";
import { GroupNote } from "../ui/kit";

export { firstSentence, isKorean, skillSource, skillTokens, toolLine, toolMore, toolSource } from "../engine/agentTools";

const hasHangul = (s: string) => /[가-힣]/.test(s);

export interface Row {
  key: string;
  name: string;
  line: string;
  ko: boolean;
  source: string;
  size: number;
  off?: boolean;
  found?: boolean;
  optional?: boolean;
  mcp?: boolean;
  tool?: boolean;
  full: string;
}
export interface Group {
  title: string;
  hint?: string;
  rows: Row[];
}

export function groupsOf(c: EngineContext): Group[] {
  const groups = new Map<string, Group>();
  const add = (g: string, row: Row, hint?: string) => {
    if (!groups.has(g)) groups.set(g, { title: g, hint, rows: [] });
    groups.get(g)!.rows.push(row);
  };
  const order = ["기본 도구", "Ondra 확장", "다른 확장"];
  for (const x of [...c.tools].sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))) {
    const s = toolSource(x);
    const found = !x.active && (x.exposure === "deferred" || x.exposure === "codemode");
    const optional = !x.active && !found;
    if (optional && !(state.settings.extraTools ?? []).includes(x.name)) continue;
    add(s.group, { key: `t:${x.name}`, name: x.name, line: toolLine(x), ko: isKorean(x), source: s.label, size: x.schemaTokens, off: optional, found, optional, mcp: !optional && canSwitchOff(x.name), tool: true, full: toolMore(x) });
  }
  for (const s of c.skills)
    add("스킬", { key: `s:${s.path}`, name: s.name, line: firstSentence(s.description), ko: hasHangul(s.description), source: skillSource(s.path), size: skillTokens(s), off: !s.modelInvocable, full: s.description });
  return [...groups.values()].sort((a, b) => {
    const ia = order.indexOf(a.title), ib = order.indexOf(b.title);
    const ra = a.title === "스킬" ? 9 : a.title.startsWith("MCP") ? 5 : ia < 0 ? 6 : ia;
    const rb = b.title === "스킬" ? 9 : b.title.startsWith("MCP") ? 5 : ib < 0 ? 6 : ib;
    return ra - rb;
  });
}

export const toolOn = (r: Row) => {
  const extra = state.settings.extraTools ?? [];
  return r.optional ? extra.includes(r.name) : r.mcp ? !isOff(r.name, extra) : true;
};

export const turnTool = (r: Pick<Row, "name" | "mcp">, on: boolean) => {
  const entry = r.mcp ? `-${r.name}` : r.name;
  const add = r.mcp ? !on : on;
  setState("settings", "extraTools", (l) => (add ? [...new Set([...(l ?? []), entry])] : (l ?? []).filter((n) => n !== entry)));
};

export interface ToolSource {
  data: () => { groups: Group[]; n: number; tok: number } | undefined;
  loading: () => boolean;
  error: () => unknown;
  refresh: () => void;
  on: (r: Row) => boolean;
  turn: (r: Row, on: boolean) => void;
}

function localTools(): ToolSource {
  const [force, setForce] = createSignal(0);
  const [ctx] = createResource(() => ({ n: force() }), ({ n }) => loadWorkerTools(n > 0));
  const data = createMemo(() => {
    const c = ctx();
    return c ? { groups: groupsOf(c), n: enabledTools(c).length, tok: enabledToolTokens(c) } : undefined;
  });
  return { data, loading: () => ctx.loading, error: () => ctx.error, refresh: () => setForce((n) => n + 1), on: toolOn, turn: turnTool };
}

export function ToolsTab() {
  return <ToolsPage src={localTools()} />;
}

export interface FarToolsRead { groups: (Group & { rows: (Row & { on: boolean })[] })[]; n: number; tok: number }

export function FarTools(props: { host: string }) {
  const [st, setSt] = createStore<{ v?: FarToolsRead; loading: boolean; error?: unknown }>({ loading: true });
  const load = (force = false) => {
    setSt("loading", true);
    askHost<FarToolsRead>(props.host, "settingsWrite", ["agent-tools", { op: "load", force }], 180_000).then(
      (v) => setSt({ v, loading: false, error: undefined }),
      (e) => setSt({ loading: false, error: e }),
    );
  };
  load();
  const src: ToolSource = {
    data: () => st.v,
    loading: () => st.loading,
    error: () => (st.v ? undefined : st.error),
    refresh: () => load(true),
    on: (r) => !!(r as Row & { on?: boolean }).on,
    turn: (r, on) => {
      setSt("v", "groups", () => true, "rows", (x) => x.key === r.key, "on", on);
      void askHost(props.host, "settingsWrite", ["agent-tools", { op: "turn", name: r.name, mcp: !!r.mcp, on }], 60_000).catch((e) => (farFail(props.host, e), load()));
    },
  };
  return (
    <Show when={!(st.error && older(st.error))} fallback={<FarSettingsPage host={props.host} tab="agent-tools" />}>
      <ToolsPage src={src} />
    </Show>
  );
}

function ToolsPage(props: { src: ToolSource }) {
  const src = props.src;
  const data = () => src.data();
  const [q, setQ] = createSignal("");
  const [open, setOpen] = kept<string | null>("settings.tools.open", null);
  const groups = createMemo(() => {
    const c = data();
    if (!c) return [];
    const k = q().trim().toLowerCase();
    return c.groups
      .map((g) => ({ ...g, rows: g.rows.filter((r) => !k || `${r.name} ${r.line} ${r.full} ${r.source}`.toLowerCase().includes(k)) }))
      .filter((g) => g.rows.length);
  });
  const switchable = (r: Row) => !!r.tool && (!!r.optional || !!r.mcp);
  const part = (own: boolean) => groups().map((g) => ({ ...g, rows: g.rows.filter((r) => switchable(r) === own) })).filter((g) => g.rows.length);
  const mine = createMemo(() => part(true));
  const fixed = createMemo(() => part(false));
  const [all, setAll] = kept("settings.tools.all", false);
  const shortName = (r: Row) => (r.mcp ? r.name.replace(/^mcp__.+?__/, "") : r.name);
  const toggle = (key: string) => {
    if (window.getSelection()?.toString()) return;
    setOpen(open() === key ? null : key);
  };
  return (
    <>
      <PageHead tab="agent-tools">
        <button class="btn sm" disabled={src.loading()} onClick={() => src.refresh()}>
          <Icon name="refresh" size={14} />{t("새로고침")}
        </button>
      </PageHead>
      <label class="tl-search">
        <Icon name="search" size={14} />
        <input placeholder={t("검색")} aria-label={t("도구 검색")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </label>
      <Show when={!src.error()} fallback={<GroupNote>{t("불러오지 못했어요")} · {String((src.error() as Error)?.message ?? src.error())}</GroupNote>}>
        <Show when={data()} fallback={<div class="set-group"><div class="empty-line tl-wait">{t("불러오는 중…")}</div></div>}>
          <Show when={!groups().length}><GroupNote>{t("결과 없음")}</GroupNote></Show>
          <For each={mine()}>
            {(g) => (
              <>
                <GroupTitle title={t(g.title)} />
                <div class="set-group">
                  <For each={g.rows}>
                    {(r) => (
                      <div class="set-row tl-turn" title={[r.name, r.found ? t("필요 시") : t("{k} 토큰", { n: r.size, k: tokens(r.size) })].join("\n")}>
                        <span class="set-label"><b class="tl-name">{shortName(r)}</b></span>
                        <Switch_ label={r.name} on={src.on(r)} set={(on) => src.turn(r, on)} />
                      </div>
                    )}
                  </For>
                </div>
              </>
            )}
          </For>
          <Show when={fixed().length}>
            <div class="set-group">
              <FoldRow title={t("항상 켜진 도구")} value={String(fixed().reduce((n, g) => n + g.rows.length, 0))} open={all() || !!q().trim() || !mine().length} set={setAll}>
                <For each={fixed()}>
                  {(g, i) => (
                    <>
                      <div class="tl-part"><span>{t(g.title)}</span><Show when={i() === 0}><span>{t("토큰")}</span></Show></div>
                      <For each={g.rows}>
                        {(r) => (
                          <div class="tl-row" classList={{ off: !src.on(r), open: open() === r.key, still: r.tool }}>
                            <div class="tl-head" onClick={() => !r.tool && toggle(r.key)}>
                              <Show when={!r.tool} fallback={<span class="tl-open"><span class="tl-name">{r.name}</span></span>}>
                                <button class="tl-open" aria-expanded={open() === r.key} onClick={(e) => (e.stopPropagation(), setOpen(open() === r.key ? null : r.key))}>
                                  <span class="tl-name">{r.name}</span>
                                </button>
                              </Show>
                              <div class="tl-desc">
                                <div class="tl-fold tl-more"><p class="selectable">{r.full}</p></div>
                              </div>
                              <span class="tl-size" title={r.found ? undefined : t("{k} 토큰", { n: r.size, k: tokens(r.size) })}>{r.found ? t("필요 시") : tokens(r.size)}</span>
                            </div>
                          </div>
                        )}
                      </For>
                    </>
                  )}
                </For>
              </FoldRow>
            </div>
          </Show>
        </Show>
      </Show>
    </>
  );
}
