// Settings › 도구: everything an agent can use, read from a short-lived engine
// started with what every job gets (built-in tools, Ondra's extensions, skills, MCP).
import { createMemo, createResource, createSignal, For, Show } from "solid-js";
import { kept } from "../state/viewState";
import { setState, state } from "../state/store";
import { tokens } from "../ui/bits";
import { PageHead } from "./Settings";
import { createStore } from "solid-js/store";
import { askHost } from "../engine/hosts";
import { farFail, older } from "./farData";
import { FarSettingsPage } from "./FarSettingsPage";
import { Icon } from "../ui/Icon";
import { t } from "../i18n";
import { loadWorkerTools, type EngineContext } from "./contextData";
import { canSwitchOff, enabledToolTokens, enabledTools, firstSentence, isKorean, isOff, skillSource, skillTokens, toolLine, toolMore, toolSource } from "../engine/agentTools";

// the lines and counts live in engine/agentTools (the context sheet reads them too)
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
  /** a tool jobs don't get by default: a switch in Settings adds it (state.settings.extraTools) */
  optional?: boolean;
  /** an MCP tool every job gets: a switch in Settings leaves it out ("-name" in extraTools) */
  mcp?: boolean;
  /** a tool (a switch when optional or MCP, else a lock); skills have neither */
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
    // deferred tools sit behind use: never declared, called by name when needed
    const found = !x.active && (x.exposure === "deferred" || x.exposure === "codemode");
    const optional = !x.active && !found;
    // a tool jobs don't get unless switched on, and not switched on: not listed (only on, so it can go off)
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

/** whether jobs get it: an optional tool when switched on, an MCP tool unless switched off, the rest always */
export const toolOn = (r: Row) => {
  const extra = state.settings.extraTools ?? [];
  return r.optional ? extra.includes(r.name) : r.mcp ? !isOff(r.name, extra) : true;
};

/** switch a tool on or off for jobs: an optional tool is listed by name when on; an MCP tool by "-name" when off */
export const turnTool = (r: Pick<Row, "name" | "mcp">, on: boolean) => {
  const entry = r.mcp ? `-${r.name}` : r.name;
  const add = r.mcp ? !on : on;
  setState("settings", "extraTools", (l) => (add ? [...new Set([...(l ?? []), entry])] : (l ?? []).filter((n) => n !== entry)));
};

/** what the page reads and changes: this device's tools, or a connected device's (FarTools) */
export interface ToolSource {
  /** the groups, with how many tools are on and their tokens */
  data: () => { groups: Group[]; n: number; tok: number } | undefined;
  loading: () => boolean;
  error: () => unknown;
  /** read again from a new engine */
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

/** what a connected device's 도구 page reads there: its groups, each row with whether it is on */
export interface FarToolsRead { groups: (Group & { rows: (Row & { on: boolean })[] })[]; n: number; tok: number }

/** Settings › 도구 of a connected device: its tools on this same page, switched there */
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
  // the row opened is still open when the tab is shown again
  const [open, setOpen] = kept<string | null>("settings.tools.open", null);
  const groups = createMemo(() => {
    const c = data();
    if (!c) return [];
    const k = q().trim().toLowerCase();
    return c.groups
      .map((g) => ({ ...g, rows: g.rows.filter((r) => !k || `${r.name} ${r.line} ${r.full} ${r.source}`.toLowerCase().includes(k)) }))
      .filter((g) => g.rows.length);
  });
  const toggle = (key: string) => {
    // selecting text in an open row doesn't fold it
    if (window.getSelection()?.toString()) return;
    setOpen(open() === key ? null : key);
  };
  return (
    <>
      <PageHead tab="agent-tools">
        <Show when={data()}>
          {(c) => <span class="tl-total" title={t("켜진 도구가 요청마다 쓰는 토큰")}>{t("켜진 도구 {n}개 · {tok} 토큰", { n: c().n, tok: tokens(c().tok) })}</span>}
        </Show>
        <button class="btn sm" disabled={src.loading()} onClick={() => src.refresh()}>
          <Icon name="refresh" size={14} />{t("새로고침")}
        </button>
      </PageHead>
      <label class="tl-search">
        <Icon name="search" size={14} />
        <input placeholder={t("검색")} aria-label={t("도구 검색")} value={q()} onInput={(e) => setQ(e.currentTarget.value)} />
      </label>
      <Show when={!src.error()} fallback={<div class="set-group"><div class="empty-line">{t("불러오지 못했어요")} · {String((src.error() as Error)?.message ?? src.error())}</div></div>}>
        <Show when={data()} fallback={<div class="set-group"><div class="empty-line tl-wait">{t("불러오는 중…")}</div></div>}>
          <For each={groups()} fallback={<div class="set-group"><div class="empty-line">{t("결과 없음")}</div></div>}>
            {(g, i) => (
              <>
                <div class="set-group-title tl-gtitle">
                  {t(g.title)}
                  <Show when={g.hint}><span class="tl-ghint">{g.hint}</span></Show>
                  <Show when={i() === 0}>
                    <span class="spacer" />
                    <span class="tl-unit">{t("토큰")}</span>
                  </Show>
                </div>
                <div class="set-group tl-group">
                  <For each={g.rows}>
                    {(r) => (
                      <div class="tl-row" classList={{ off: !src.on(r), open: open() === r.key, still: r.tool }}>
                        {/* a tool's row does nothing on a click; a skill's opens to its whole description */}
                        <div class="tl-head" onClick={() => !r.tool && toggle(r.key)}>
                          <Show when={!r.tool} fallback={<span class="tl-open"><span class="tl-name">{r.name}</span></span>}>
                            <button class="tl-open" aria-expanded={open() === r.key} onClick={(e) => (e.stopPropagation(), setOpen(open() === r.key ? null : r.key))}>
                              <span class="tl-name">{r.name}</span>
                            </button>
                          </Show>
                          {/* the one line, or the whole description when open: never both */}
                          <div class="tl-desc">
                            <div class="tl-fold tl-short"><span class="tl-line" classList={{ en: !r.ko }}>{r.line}</span></div>
                            <div class="tl-fold tl-more"><p class="selectable">{r.full}</p></div>
                          </div>
                          <span class="tl-size" title={r.found ? t("필요할 때 찾아 써요") : t("{k} 토큰", { n: r.size, k: tokens(r.size) })}>{r.found ? t("필요 시") : tokens(r.size)}</span>
                          <span class="tl-sw">
                            <Show when={r.tool && (r.optional || r.mcp)}>
                              <button
                                class="switch"
                                classList={{ on: src.on(r) }}
                                role="switch"
                                aria-checked={src.on(r)}
                                aria-label={r.name}
                                onClick={(e) => (e.stopPropagation(), src.turn(r, !src.on(r)))}
                              >
                                <i />
                              </button>
                            </Show>
                            <Show when={r.tool && !r.optional && !r.mcp}>
                              <span class="tl-lock" title={t("항상 켜짐")} aria-label={t("항상 켜짐")} role="img">
                                <Icon name="lock" size={14} />
                              </span>
                            </Show>
                          </span>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </>
            )}
          </For>
        </Show>
      </Show>
    </>
  );
}
