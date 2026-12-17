import { createSignal, onCleanup, Show } from "solid-js";
import { AgentCalls } from "../ui/AgentCalls";
import { discordTokenSet } from "../lib/native";
import { state } from "../state/store";
import { toast } from "../state/ui";
import { DEFAULT_VOICE, onAgentStatus, setAgent, syncDiscord, stopAgent, type AgentStatus } from "../engine/discord";
import { knownHub, takeHere } from "../engine/agentHub";
import { agentHome, deviceAccounts, placeChoices } from "../engine/agentPlaces";
import { hostName } from "../engine/hosts";
import { mirror } from "../state/mirror";
import { accountName } from "../ui/AccountPicker";
import { servicesOf } from "../state/autoPick";
import { GroupTitle, PageHead, Row, setSettingsOf, sharingDevices, Switch_ } from "./Settings";
import { TalkRooms, useRooms, WorkPlaces } from "./AgentPlaces";
import { AgentMessengers, localMessengers, type MessengerSource } from "./AgentMessengers";
import { canRun } from "../engine/messengers";
import type { JSX } from "solid-js";
import type { AgentSource } from "./agentSource";
import { t } from "../i18n";

export const thisName = () => state.settings.thisMac?.name || t("이 기기");

function localAgent(local: MessengerSource): AgentSource {
  const [status, setStatus] = createSignal<AgentStatus>({ state: "off" });
  onCleanup(onAgentStatus(setStatus));
  const rooms = useRooms();
  return {
    a: local.a,
    canRun: () => canRun(local.page(), local.a()),
    status,
    hub: () => {
      const h = knownHub();
      return h ? { name: hostName(h), connected: mirror.hosts[h]?.status === "ok", on: !!mirror.hosts[h]?.hub?.on } : undefined;
    },
    rooms,
    choices: () => placeChoices(thisName(), hostName).map((d) => ({ name: d.name, spaces: d.spaces })),
    home: (channel) => agentHome(state.settings.agent ?? { on: false, name: "메타몽" }, channel),
    accounts: (space) => (state.spaces.find((x) => x.id === space)?.host ? deviceAccounts(space) : state.accounts.filter((x) => x.space === space).map((x) => ({ id: x.id, label: accountName(x, true), services: servicesOf(x) }))),
    pickAccount: (space) => !state.spaces.find((x) => x.id === space)?.host || deviceAccounts(space).length > 0,
    set: (patch) => setAgent(patch),
    saveToken: async (v) => {
      await discordTokenSet(v);
      local.reload();
      if (state.settings.agent?.on) await syncDiscord();
    },
    take: () => takeHere(),
    turnOff: () => (setAgent({ on: false }), void stopAgent()),
  };
}

export function AgentSettings() {
  const local = localMessengers();
  const src = localAgent(local);
  return <AgentSettingsPage src={src} messengers={<><AgentMessengers src={local} agent={src} /><AgentCalls /></>} />;
}

export function AgentSettingsPage(props: { src: AgentSource; place?: string; messengers?: JSX.Element }) {
  const src = props.src;
  const a = () => src.a();
  const status = () => src.status();
  const setup = () => t("아래에서 메신저를 하나 이상 켜 주세요");
  const hub = () => src.hub();
  const [taking, setTaking] = createSignal(false);
  const take = async () => {
    setTaking(true);
    try {
      await src.take();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    } finally {
      setTaking(false);
    }
  };
  const turn = (on: boolean) => {
    if (on) return void take();
    src.turnOff();
  };
  const hubLine = (h: NonNullable<ReturnType<typeof hub>>) => {
    const name = h.name;
    if (!h.connected) return t("{name}이(가) 맡고 있어요. 지금은 연결되지 않았어요", { name });
    return h.on ? t("{name}에서 연결돼 있어요", { name }) : t("{name}이(가) 맡고 있어요. 지금은 꺼져 있어요", { name });
  };
  const statusLine = () => {
    const h = hub();
    if (h) return hubLine(h);
    const s = status();
    if (s.state === "on") return t("{name}(으)로 연결돼 있어요", { name: s.name ?? a().name });
    if (s.state === "connecting") return t("연결하는 중이에요");
    if (s.state === "stopped") return s.why ?? t("연결이 멈췄어요");
    return !src.canRun() ? setup() : a().on ? t("연결을 기다리고 있어요") : t("꺼져 있어요");
  };
  const dot = () => {
    const h = hub();
    if (h) return h.on && h.connected ? "is-ok" : "";
    return ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[status().state];
  };

  return (
    <>
      <PageHead tab="agent" />
      <div class="set-group prov-list">
        <div class="prov-row ag-head">
          <div class="prov-text">
            <span class="prov-title">{a().name}</span>
            <span class="prov-sub ag-status" classList={{ bad: status().state === "stopped" }}>
              <span class={`cn-dot ${dot()}`} aria-hidden="true" />
              {statusLine()}
            </span>
          </div>
          <span class="spacer" />
          <Show
            when={hub()}
            fallback={<Switch_ on={a().on} disabled={taking() || (!a().on && !src.canRun())} set={turn} label={t("에이전트 켜기")} />}
          >
            {(h) => (
              <button
                class="btn sm"
                disabled={taking() || !h().connected}
                title={!h().connected ? t("{name}이(가) 연결돼 있어야 넘겨받을 수 있어요", { name: h().name }) : props.place ? t("연결과 기억을 {name}(으)로 옮겨요", { name: props.place }) : t("연결과 기억을 이 기기로 옮겨요")}
                onClick={() => (src.canRun() ? void take() : toast(setup()))}
              >
                {taking() ? t("넘겨받는 중…") : props.place ? t("{name}에서 맡기", { name: props.place }) : t("여기서 맡기")}
              </button>
            )}
          </Show>
        </div>
        <Row title={t("이름")} desc={t("채널에서 이 이름을 부르면 대답해요")}>
          <input class="input" aria-label={t("이름")} value={a().name} onChange={(e) => src.set({ name: e.currentTarget.value.trim() || "메타몽" })} />
        </Row>
      </div>

      <Show when={!props.place && knownHub()} keyed>
        {(host) => (
          <Show when={sharingDevices().includes(host)}>
            <button class="btn ghost sm ag-hub-link" onClick={() => setSettingsOf(host)}>{t("{name} 설정 열기", { name: hostName(host) })}</button>
          </Show>
        )}
      </Show>

      {props.messengers}

      <Show when={hub()} fallback={<Groups />}>
        {(h) => <p class="set-quiet ag-far-note">{t("대화와 기억, 설정은 {name}에 있어요. 일은 그 공간이 있는 기기에서 해요", { name: h().name })}</p>}
      </Show>
    </>
  );

  function Groups() {
    return (
    <>
      <WorkPlaces src={src} />

      <GroupTitle title={t("다른 사람")} />
      <div class="set-group">
        <Row title={t("다른 사람과 대화")} desc={t("다른 사람이 부르면 대화만 해요. 일은 시키지 못하고, 내 일은 들고 있지 않아요")}>
          <Switch_ on={a().others !== false} set={(on) => src.set({ others: on })} label={t("다른 사람과 대화")} />
        </Row>
        <Show when={a().others !== false}>
          <Row title={t("대화할 채널")} desc={t("비우면 부르는 곳 어디서나")}>
            <TalkRooms src={src} />
          </Row>
        </Show>
      </div>

      <GroupTitle title={t("말투와 성격")} />
      <div class="set-group">
        <div class="set-row col" data-set={t("말투와 성격")}>
          <textarea class="textarea plain" rows={10} aria-label={t("말투와 성격")} placeholder={DEFAULT_VOICE} value={a().voice ?? ""} onChange={(e) => src.set({ voice: e.currentTarget.value })} />
        </div>
      </div>
    </>
    );
  }
}
