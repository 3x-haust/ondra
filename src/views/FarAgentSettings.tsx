// Settings › 에이전트 with a connected device picked: that device's Discord agent settings, as it
// sends them with its agent (engine/remote.ts agentSettingsNow), changed on that device from here
// (setAgentSetting): shown at once, then as it sends them back.
import { createSignal, For, Show } from "solid-js";
import { mirror, setMirror, type FarAgentSettings } from "../state/mirror";
import { hostName, viaHost } from "../engine/hosts";
import { toast } from "../state/ui";
import { Logo } from "../ui/Logos";
import { Icon } from "../ui/Icon";
import { AgentSettings } from "./AgentSettings";
import { farPicked, GroupTitle, PageHead, Row, sharingDevices, Switch_ } from "./Settings";
import { t } from "../i18n";

/** the 에이전트 page: this device's settings, or the picked device's (an older Ondra there sends none) */
export function AgentPage() {
  return (
    <Show when={farPicked(sharingDevices())} keyed fallback={<AgentSettings />}>
      {(host) => (
        <Show when={mirror.hosts[host]?.agent?.settings} fallback={<OlderAgent host={host} />}>
          <FarAgentSettings host={host} />
        </Show>
      )}
    </Show>
  );
}

function OlderAgent(props: { host: string }) {
  return (
    <>
      <PageHead tab="agent" />
      <div class="set-group"><div class="empty-line">{t("{name}의 Ondra를 업데이트하면 볼 수 있어요", { name: hostName(props.host) })}</div></div>
    </>
  );
}

function FarAgentSettings(props: { host: string }) {
  const h = () => mirror.hosts[props.host];
  const agent = () => h()?.agent;
  const s = (): FarAgentSettings => agent()?.settings ?? { token: false, others: true, places: [], channels: [], rooms: {} };
  /** a place there: none, one of its workspaces, or a third device's ("MacBook › 회사") */
  const spaceName = (id?: string) => {
    if (!id) return t("없음");
    const named = s().spaces?.[id];
    const label = named?.label ?? h()?.info?.spaces.find((x) => x.id === id)?.label ?? id;
    return `${named?.device ?? hostName(props.host)} › ${label}`;
  };
  const accountLabel = (id?: string) => (id ? (h()?.info?.accounts.find((x) => x.id === id)?.name ?? id) : t("자동"));
  const where = (space?: string, account?: string) => [spaceName(space), accountLabel(account)].filter(Boolean).join(" · ");
  /** a channel by the name its bot knows, else the one saved with it ("#orbit · server") */
  const room = (id: string, saved?: string) => {
    const [name, server] = (saved ?? "").split(" · ");
    return { name: (s().rooms[id] ?? (name || id)).replace(/^#/, ""), server };
  };
  const statusLine = () => {
    const st = agent()?.status ?? { state: "off" as const };
    if (st.state === "on") return t("{name}(으)로 연결돼 있어요", { name: agent()?.name ?? "" });
    if (st.state === "connecting") return t("연결하는 중이에요");
    if (st.state === "stopped") return st.why ?? t("연결이 멈췄어요");
    return s().token ? t("꺼져 있어요") : t("봇 토큰을 넣으면 켤 수 있어요");
  };
  const dot = () => ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[agent()?.status.state ?? "off"];

  /** one setting changed there: shown here at once, as it was when that device says no */
  const put = (key: string, value: unknown, shown?: () => void) => {
    const was = JSON.stringify(agent() ?? null);
    shown?.();
    void viaHost(props.host, "setAgentSetting", [key, value]).catch((e) => {
      if (was !== "null") setMirror("hosts", props.host, "agent", JSON.parse(was));
      const msg = e instanceof Error ? e.message : String(e);
      toast(msg.startsWith("unknown:") ? t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name: hostName(props.host) }) : `${t("{name}의 설정을 바꾸지 못했어요", { name: hostName(props.host) })}${msg && msg !== "bad request" ? ` · ${msg}` : ""}`, "bad");
    });
  };
  const setS = (key: string, field: keyof FarAgentSettings, value: unknown, sent = value) => put(key, sent, () => agent()?.settings && setMirror("hosts", props.host, "agent", "settings", field, value as never));
  // its workspaces, and the third device's ones it names; the account picked in the workspace its chat lives in
  const own = () => h()?.info?.spaces ?? [];
  const spaceIds = () => [...new Set([...own().map((x) => x.id), ...Object.keys(s().spaces ?? {})])];
  const home = () => (s().space && own().some((x) => x.id === s().space) ? s().space : !s().space ? own()[0]?.id : undefined);
  const accounts = () => (h()?.info?.accounts ?? []).filter((a) => a.space === home());
  const [token, setToken] = createSignal<string | null>(null);

  return (
    <>
      <PageHead tab="agent" />
      <GroupTitle title={t("디스코드")} />
      <div class="set-group prov-list">
        <div class="prov-row ag-head">
          <span class="prov-logo"><Logo name="discord" size={18} mono /></span>
          <div class="prov-text">
            <span class="prov-title">{agent()?.name}</span>
            <span class="prov-sub ag-status" classList={{ bad: agent()?.status.state === "stopped" }}>
              <span class={`cn-dot ${dot()}`} aria-hidden="true" />
              {statusLine()}
            </span>
          </div>
          <span class="spacer" />
          <Show when={s().token} fallback={<span class="set-quiet">{t("꺼짐")}</span>}>
            <Switch_ label={t("디스코드에서 쓰기")} on={!!agent()?.on} set={(v) => put("agent.on", v, () => setMirror("hosts", props.host, "agent", "on", v))} />
          </Show>
        </div>
        <Row title={t("봇 토큰")}>
          <span class="set-quiet">{s().token ? t("키체인에 있어요") : t("없어요")}</span>
          <button class="btn ghost sm" onClick={() => setToken(token() === null ? "" : null)}>{s().token ? t("바꾸기") : t("넣기")}</button>
        </Row>
        <Show when={token() !== null}>
          <form class="set-row far-form col" onSubmit={(e) => (e.preventDefault(), token()!.trim() && (put("agent.token", token()!.trim()), setToken(null)))}>
            <label class="far-field">
              <span>{t("{name}의 시크릿 이름", { name: hostName(props.host) })}</span>
              <input class="input" placeholder="DISCORD_BOT_TOKEN" autocomplete="off" spellcheck={false} value={token()!} onInput={(e) => setToken(e.currentTarget.value)} />
            </label>
            <div class="far-edit-foot">
              <button type="button" class="btn ghost sm" onClick={() => setToken(null)}>{t("취소")}</button>
              <button class="btn primary sm" disabled={!token()!.trim()}>{t("저장")}</button>
            </div>
          </form>
        </Show>
        <Row title={t("이름")}>
          <input class="input far-text" aria-label={t("이름")} value={agent()?.name ?? ""} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onChange={(e) => e.currentTarget.value.trim() && put("agent.name", e.currentTarget.value.trim(), () => setMirror("hosts", props.host, "agent", "name", e.currentTarget.value.trim()))} />
        </Row>
        <Row title={t("내 디스코드 ID")}>
          <input class="input far-text" aria-label={t("내 디스코드 ID")} inputmode="numeric" placeholder={t("봇을 만든 계정")} value={s().ownerId ?? ""} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onChange={(e) => setS("agent.ownerId", "ownerId", e.currentTarget.value.replace(/\D/g, "") || undefined, e.currentTarget.value.replace(/\D/g, ""))} />
        </Row>
      </div>

      <GroupTitle title={t("일하는 곳")} />
      <div class="set-group prov-list">
        <div class="prov-row">
          <span class="prov-logo"><Icon name="globe" size={16} /></span>
          <div class="prov-text">
            <span class="prov-title">{t("모든 채널")}</span>
            <span class="prov-sub">{!s().space ? t("프로젝트 이름으로 공간을 찾고, 모르면 물어봐요") : s().places.length ? t("아래 채널 말고 전부") : t("시킨 일은 여기서 해요")}</span>
          </div>
          <span class="spacer" />
          <div class="ag-where">
            <select class="select" aria-label={t("워크스페이스")} value={s().space ?? "none"} onChange={(e) => put("agent.space", e.currentTarget.value, () => agent()?.settings && setMirror("hosts", props.host, "agent", "settings", (x) => ({ ...x, space: e.currentTarget.value === "none" ? undefined : e.currentTarget.value, account: undefined })))}>
              <option value="none">{t("없음")}</option>
              {/* that device's own by name, a third device's under its name */}
              <optgroup label={hostName(props.host)}>
                <For each={own()}>{(x) => <option value={x.id}>{t(x.label)}</option>}</For>
              </optgroup>
              <For each={spaceIds().filter((id) => !own().some((x) => x.id === id))}>{(id) => <option value={id}>{spaceName(id)}</option>}</For>
            </select>
            <Show when={home()}>
              <select class="select" aria-label={t("AI 계정")} value={s().account ?? "auto"} onChange={(e) => setS("agent.account", "account", e.currentTarget.value === "auto" ? undefined : e.currentTarget.value, e.currentTarget.value)}>
                <option value="auto">{t("자동")}</option>
                <For each={accounts()}>{(a) => <option value={a.id}>{a.name}</option>}</For>
              </select>
            </Show>
          </div>
        </div>
        <For each={s().places}>
          {(p) => (
            <div class="prov-row">
              <span class="prov-logo ag-hash">#</span>
              <div class="prov-text">
                <span class="prov-title">{room(p.channel, p.label).name}</span>
                <Show when={room(p.channel, p.label).server}>{(server) => <span class="prov-sub">{server()}</span>}</Show>
              </div>
              <span class="spacer" />
              <span class="set-quiet">{where(p.space, p.account)}</span>
            </div>
          )}
        </For>
      </div>

      <GroupTitle title={t("다른 사람")} />
      <div class="set-group">
        <Row title={t("다른 사람과 대화")}>
          <Switch_ label={t("다른 사람과 대화")} on={s().others} set={(v) => setS("agent.others", "others", v)} />
        </Row>
        <Show when={s().others}>
          <Row title={t("대화할 채널")}>
            <div class="ag-chips">
              <Show when={s().channels.length} fallback={<span class="set-quiet">{t("부르는 곳 어디서나")}</span>}>
                <For each={s().channels}>
                  {(id) => (
                    <span class="ag-chip">
                      #{room(id).name}
                      <button class="ag-chip-x" title={t("빼기")} aria-label={t("{name} 빼기", { name: room(id).name })} onClick={() => setS("agent.channels", "channels", s().channels.filter((x) => x !== id))}>
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  )}
                </For>
              </Show>
            </div>
          </Row>
        </Show>
      </div>

      <GroupTitle title={t("말투와 성격")} />
      <div class="set-group">
        <div class="set-row col" data-set={t("말투와 성격")}>
          <textarea class="textarea plain" rows={4} aria-label={t("말투와 성격")} placeholder={t("기본 말투예요")} value={s().voice ?? ""} onChange={(e) => setS("agent.voice", "voice", e.currentTarget.value.trim() || undefined, e.currentTarget.value)} />
        </div>
      </div>
    </>
  );
}
