import { createEffect, createResource, createSignal, on, onCleanup, Show } from "solid-js";
import { discordTokenHas, discordTokenSet } from "../lib/native";
import { state } from "../state/store";
import { toast } from "../state/ui";
import { DEFAULT_VOICE, onAgentStatus, setAgent, startAgent, stopAgent, type AgentStatus } from "../engine/discord";
import { knownHub, takeHere } from "../engine/agentHub";
import { agentHome, deviceAccounts, placeChoices } from "../engine/agentPlaces";
import { hostName } from "../engine/hosts";
import { mirror } from "../state/mirror";
import { accountName } from "../ui/AccountPicker";
import { servicesOf } from "../state/autoPick";
import { GroupTitle, PageHead, Row, Switch_ } from "./Settings";
import { TalkRooms, useRooms, WorkPlaces } from "./AgentPlaces";
import { AgentMessengers, farMessengers, localMessengers, type MessengerSource } from "./AgentMessengers";
import { askHost } from "../engine/hosts";
import type { FarAgentPage } from "../engine/agentPage";
import { lang } from "../i18n";
import { createStore, reconcile } from "solid-js/store";
import { anyReady } from "../engine/messengers";
import type { JSX } from "solid-js";
import type { AgentSource } from "./agentSource";
import { t } from "../i18n";

export const thisName = () => state.settings.thisMac?.name || t("이 기기");

const canRun = async () => (await discordTokenHas().catch(() => false)) || (await anyReady());

function localAgent(): AgentSource & { recheck: () => void } {
  const [hasToken, { refetch }] = createResource(canRun, { initialValue: false });
  const [status, setStatus] = createSignal<AgentStatus>({ state: "off" });
  onCleanup(onAgentStatus(setStatus));
  const rooms = useRooms();
  return {
    a: () => state.settings.agent ?? { on: false, name: "메타몽" },
    hasToken: () => !!hasToken(),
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
      await refetch();
      if (state.settings.agent?.on) void startAgent();
    },
    take: () => takeHere(),
    turnOff: () => (setAgent({ on: false }), void stopAgent()),
    recheck: () => void refetch(),
  };
}

function hubMessengers(host: string): MessengerSource {
  const [st, setSt] = createStore<{ page?: FarAgentPage; loaded?: boolean }>({});
  const load = () =>
    askHost<FarAgentPage>(host, "agentPage", [lang()], 60_000).then(
      (p) => (setSt("page", reconcile(p, { merge: true })), setSt("loaded", true)),
      () => setSt("loaded", true),
    );
  createEffect(on(() => JSON.stringify(mirror.hosts[host]?.agent?.messengers ?? null), () => void load()));
  const timer = setInterval(() => !document.hidden && void load(), 10_000);
  onCleanup(() => clearInterval(timer));
  return farMessengers({ host, a: () => st.page?.a ?? { on: false, name: "메타몽" }, page: () => st.page?.messengers, loaded: () => !!st.loaded, reload: () => void load() });
}

export function AgentSettings() {
  const src = localAgent();
  const local = localMessengers(src.recheck);
  return (
    <AgentSettingsPage
      src={src}
      messengers={
        <Show when={knownHub()} keyed fallback={<AgentMessengers src={local} />}>
          {(h) => <AgentMessengers src={hubMessengers(h)} />}
        </Show>
      }
    />
  );
}

export function AgentSettingsPage(props: { src: AgentSource; place?: string; messengers?: JSX.Element }) {
  const src = props.src;
  const a = () => src.a();
  const hasToken = () => src.hasToken();
  const status = () => src.status();
  const [token, setToken] = createSignal("");
  const [editing, setEditing] = createSignal(false);

  const saveToken = async () => {
    const v = token().trim();
    if (!v) return;
    try {
      await src.saveToken(v);
      setToken("");
      setEditing(false);
      toast(t("봇 토큰을 키체인에 넣었어요"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };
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
    return hasToken() ? t("꺼져 있어요") : t("봇 토큰을 넣으면 켤 수 있어요");
  };
  const dot = () => {
    const h = hub();
    if (h) return h.on && h.connected ? "is-ok" : "";
    return ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[status().state];
  };

  return (
    <>
      <PageHead tab="agent" />
      <GroupTitle title={t("에이전트")} />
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
            fallback={<Switch_ on={a().on} set={(on) => (hasToken() || !on ? turn(on) : toast(t("먼저 봇 토큰을 넣어 주세요")))} label={t("에이전트 켜기")} />}
          >
            {(h) => (
              <button
                class="btn sm"
                disabled={taking() || !h().connected}
                title={!h().connected ? t("{name}이(가) 연결돼 있어야 넘겨받을 수 있어요", { name: h().name }) : props.place ? t("연결과 기억을 {name}(으)로 옮겨요", { name: props.place }) : t("연결과 기억을 이 기기로 옮겨요")}
                onClick={() => (hasToken() ? void take() : toast(t("먼저 봇 토큰을 넣어 주세요")))}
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

      <GroupTitle title={t("디스코드")} />
      <div class="set-group prov-list">
        <Row title={t("봇 토큰")} desc={t("Discord 개발자 포털 › Bot에서 복사해요. MESSAGE CONTENT INTENT를 켜 주세요")}>
          <Show
            when={!hasToken() || editing()}
            fallback={
              <div class="set-inline">
                <span class="set-quiet">{t("키체인에 있어요")}</span>
                <button class="btn ghost sm" onClick={() => setEditing(true)}>{t("바꾸기")}</button>
              </div>
            }
          >
            <form
              class="set-inline"
              onSubmit={(e) => {
                e.preventDefault();
                void saveToken();
              }}
            >
              <input class="input" type="password" autocomplete="off" placeholder={t("토큰")} aria-label={t("봇 토큰")} value={token()} onInput={(e) => setToken(e.currentTarget.value)} />
              <Show when={token().trim()}>
                <button class="btn sm" type="submit">{t("저장")}</button>
              </Show>
            </form>
          </Show>
        </Row>
        <Row title={t("내 디스코드 ID")} desc={t("이 계정의 말만 일로 받아요. 비우면 봇을 만든 계정이에요")}>
          <input class="input" inputmode="numeric" aria-label={t("내 디스코드 ID")} placeholder={t("봇을 만든 계정")} value={/^\d+$/.test(a().ownerId ?? "") ? a().ownerId : ""} onChange={(e) => src.set({ ownerId: e.currentTarget.value.replace(/\D/g, "") || undefined })} />
        </Row>
      </div>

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
