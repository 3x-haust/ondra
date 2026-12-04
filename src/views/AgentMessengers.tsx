import { createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { state } from "../state/store";
import { toast } from "../state/ui";
import type { AgentSettings, Messenger } from "../state/types";
import {
  APP,
  claimCode,
  messengersPage,
  onMessengerStatus,
  setDmOn,
  setMessengerOn,
  setMessengerToken,
  unlinkOwner,
  VIAS,
  type MessengersPage,
  type MessengerStatus,
  type TokenSlot,
  type Via,
} from "../engine/messengers";
import { Logo } from "../ui/Logos";
import { askHost, hostName } from "../engine/hosts";
import { GroupTitle, Row, Switch_ } from "./Settings";
import { t } from "../i18n";

export interface MessengerSource {
  a: () => AgentSettings;
  page: () => MessengersPage | undefined;
  saveToken: (slot: TokenSlot, value: string) => Promise<void>;
  setOn: (via: Via, on: boolean) => Promise<void>;
  unlink: (via: Via) => Promise<void>;
  claim: () => Promise<string>;
  setDm: (to: Messenger) => Promise<void>;
  missing?: () => string | undefined;
}

export function localMessengers(changed?: () => void): MessengerSource {
  const [page, { refetch }] = createResource(messengersPage);
  onCleanup(onMessengerStatus(() => void refetch()));
  const after = async (p: Promise<unknown> | unknown) => {
    await p;
    changed?.();
    void refetch();
  };
  return {
    a: () => state.settings.agent ?? { on: false, name: "메타몽" },
    page: () => page(),
    saveToken: (slot, value) => after(setMessengerToken(slot, value)),
    setOn: (via, on) => after(setMessengerOn(via, on)),
    unlink: (via) => after(unlinkOwner(via)),
    claim: async () => claimCode(),
    setDm: (to) => after(setDmOn(to)),
  };
}

const tooOld = (e: unknown) => {
  const m = e instanceof Error ? e.message : String(e);
  return m.startsWith("unknown:") || m.startsWith("no setting");
};

export function farMessengers(o: { host: string; a: () => AgentSettings; page: () => MessengersPage | undefined; loaded: () => boolean; reload: () => void }): MessengerSource {
  const name = () => hostName(o.host);
  const send = async (key: string, v: unknown) => {
    try {
      return await askHost(o.host, "setAgentSetting", [key, v], 60_000);
    } catch (e) {
      throw tooOld(e) ? new Error(t("{name}의 Ondra를 업데이트하면 바꿀 수 있어요", { name: name() })) : e;
    } finally {
      o.reload();
    }
  };
  return {
    a: o.a,
    page: o.page,
    saveToken: async (slot, value) => void (await send("agent.messengerToken", { slot, value })),
    setOn: async (via, on) => void (await send("agent.messengerOn", { via, on })),
    unlink: async (via) => void (await send("agent.unlink", via)),
    claim: async () => String(await send("agent.claim", true)),
    setDm: async (to) => void (await send("agent.dmOn", to)),
    missing: () => (!o.loaded() ? t("불러오는 중…") : o.page() ? undefined : t("{name}의 Ondra를 업데이트하면 볼 수 있어요", { name: name() })),
  };
}

export function slackManifest(name: string): string {
  const n = name.trim() || "Ondra";
  return JSON.stringify(
    {
      display_information: { name: n },
      features: { bot_user: { display_name: n, always_online: true } },
      oauth_config: {
        scopes: {
          bot: [
            "app_mentions:read", "channels:history", "channels:read", "channels:manage", "channels:join", "chat:write", "chat:write.customize", "files:read", "files:write",
            "groups:history", "groups:read", "groups:write", "im:history", "im:read", "im:write", "mpim:history", "mpim:read", "pins:read", "pins:write", "reactions:read", "reactions:write", "users:read",
          ],
        },
      },
      settings: { event_subscriptions: { bot_events: ["message.channels", "message.groups", "message.im", "message.mpim"] }, interactivity: { is_enabled: true }, socket_mode_enabled: true },
    },
    null,
    2,
  );
}

const said = (e: unknown) => toast(e instanceof Error ? e.message : String(e));

function TokenRow(props: { title: string; desc: string; has: boolean; placeholder: string; save: (v: string) => Promise<void> }) {
  const [value, setValue] = createSignal("");
  const [editing, setEditing] = createSignal(false);
  const save = async () => {
    const v = value().trim();
    if (!v) return;
    try {
      await props.save(v);
      setValue("");
      setEditing(false);
      toast(t("봇 토큰을 키체인에 넣었어요"));
    } catch (e) {
      said(e);
    }
  };
  return (
    <Row title={props.title} desc={props.desc}>
      <Show
        when={!props.has || editing()}
        fallback={
          <div class="set-inline">
            <span class="set-quiet">{t("키체인에 있어요")}</span>
            <button class="btn ghost sm" onClick={() => setEditing(true)}>{t("바꾸기")}</button>
          </div>
        }
      >
        <form class="set-inline" onSubmit={(e) => (e.preventDefault(), void save())}>
          <input class="input" type="password" autocomplete="off" placeholder={props.placeholder} aria-label={props.title} value={value()} onInput={(e) => setValue(e.currentTarget.value)} />
          <Show when={value().trim()}>
            <button class="btn sm" type="submit">{t("저장")}</button>
          </Show>
        </form>
      </Show>
    </Row>
  );
}

function OwnerRow(props: { src: MessengerSource; via: Via; how: string }) {
  const [code, setCode] = createSignal<string>();
  const owner = () => props.src.a().owners?.[props.via];
  const ask = () => void props.src.claim().then(setCode, said);
  return (
    <Row title={t("내 계정")} desc={props.how}>
      <Show
        when={!owner()}
        fallback={
          <div class="set-inline">
            <span class="set-quiet">{t("연결돼 있어요")}</span>
            <button class="btn ghost sm" onClick={() => void props.src.unlink(props.via).catch(said)}>{t("끊기")}</button>
          </div>
        }
      >
        <Show when={code()} fallback={<button class="btn sm" onClick={ask}>{t("연결 코드 받기")}</button>}>
          {(c) => (
            <div class="set-inline">
              <b class="ag-code">{c()}</b>
              <span class="set-quiet">{t("15분 안에 보내 주세요")}</span>
            </div>
          )}
        </Show>
      </Show>
    </Row>
  );
}

const OFF: MessengerStatus = { state: "off" };

function Head(props: { src: MessengerSource; via: Via; can: boolean; cannot: string }) {
  const status = () => props.src.page()?.status[props.via] ?? OFF;
  const on = () => props.src.a().messengers?.[props.via] ?? props.via !== "imessage";
  const line = () => {
    const s = status();
    if (s.state === "on") return s.name ? t("{name}(으)로 연결돼 있어요", { name: s.name }) : t("연결돼 있어요");
    if (s.state === "connecting") return s.why ?? t("연결하는 중이에요");
    if (s.state === "stopped") return s.why ?? t("연결이 멈췄어요");
    if (!props.src.a().on) return t("에이전트를 켜면 같이 켜져요");
    return props.can ? t("꺼져 있어요") : props.cannot;
  };
  const dot = () => ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[status().state];
  return (
    <div class="prov-row ag-head">
      <span class="prov-logo"><Logo name={props.via} size={18} mono /></span>
      <div class="prov-text">
        <span class="prov-title">{t(APP[props.via].ko)}</span>
        <span class="prov-sub ag-status" classList={{ bad: status().state === "stopped" }}>
          <span class={`cn-dot ${dot()}`} aria-hidden="true" />
          {line()}
        </span>
      </div>
      <span class="spacer" />
      <Switch_ on={on()} set={(v) => (props.can || !v ? void props.src.setOn(props.via, v).catch(said) : toast(props.cannot))} label={t("{name}에서 쓰기", { name: t(APP[props.via].ko) })} />
    </div>
  );
}

export function AgentMessengers(props: { src: MessengerSource }): JSX.Element {
  const src = props.src;
  const tokens = () => src.page()?.tokens ?? { telegram: false, slackBot: false, slackApp: false };
  const copyManifest = async () => {
    try {
      await navigator.clipboard.writeText(slackManifest(src.a().name));
      toast(t("슬랙 앱 설정을 복사했어요"));
    } catch (e) {
      said(e);
    }
  };
  const dmChoices = (): { id: Messenger; label: string }[] => [
    { id: "discord", label: t("디스코드") },
    ...VIAS.filter((v) => src.a().owners?.[v]).map((v) => ({ id: v as Messenger, label: t(APP[v].ko) })),
  ];

  return (
    <Show
      when={!src.missing?.()}
      fallback={
        <>
          <GroupTitle title={t("다른 메신저")} />
          <div class="set-group">
            <div class="empty-line">{src.missing?.()}</div>
          </div>
        </>
      }
    >
      <GroupTitle title={t("텔레그램")} />
      <div class="set-group prov-list">
        <Head src={src} via="telegram" can={tokens().telegram} cannot={t("봇 토큰을 넣으면 켤 수 있어요")} />
        <TokenRow
          title={t("봇 토큰")}
          desc={t("텔레그램 @BotFather에게 /newbot을 보내 받은 토큰이에요. 그룹에서 부르면 답하게 하려면 /setprivacy를 Disable로 꺼 주세요. 켜져 있으면 그룹에서는 @멘션도 못 받고 봇 메시지에 단 답장만 받아요. 끄기 전에 넣은 그룹은 봇을 다시 넣거나 관리자로 올려야 적용돼요")}
          has={tokens().telegram}
          placeholder="123456:ABC…"
          save={(v) => src.saveToken("telegram", v)}
        />
        <OwnerRow src={src} via="telegram" how={t("봇에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
      </div>

      <GroupTitle title={t("슬랙")}>
        <button class="btn ghost sm" onClick={() => void copyManifest()}>{t("앱 설정 복사")}</button>
      </GroupTitle>
      <div class="set-group prov-list">
        <Head src={src} via="slack" can={tokens().slackBot && tokens().slackApp} cannot={t("봇 토큰과 앱 토큰을 넣으면 켤 수 있어요")} />
        <TokenRow
          title={t("봇 토큰")}
          desc={t("api.slack.com/apps › From a manifest에 복사한 앱 설정을 붙여 넣고, 설치한 뒤 OAuth & Permissions에서 복사해요 (xoxb-)")}
          has={tokens().slackBot}
          placeholder="xoxb-…"
          save={(v) => src.saveToken("slackBot", v)}
        />
        <TokenRow
          title={t("앱 토큰")}
          desc={t("Basic Information › App-Level Tokens에서 connections:write로 만들어요 (xapp-)")}
          has={tokens().slackApp}
          placeholder="xapp-…"
          save={(v) => src.saveToken("slackApp", v)}
        />
        <OwnerRow src={src} via="slack" how={t("앱에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
      </div>

      <GroupTitle title={t("아이메시지")} />
      <div class="set-group prov-list">
        <Head src={src} via="imessage" can={!!src.page()?.mac} cannot={t("아이메시지는 맥에서 맡을 때만 돼요")} />
        <p class="set-quiet ag-far-note">{t("에이전트를 맡은 맥의 메시지 앱에 에이전트용 Apple 계정으로 로그인해 두면, 그 계정으로 온 문자에 답해요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근에서 Ondra를 켜 주세요")}</p>
        <OwnerRow src={src} via="imessage" how={t("내 폰에서 에이전트 계정으로 이 숫자를 보내면 내 번호가 돼요. 내 말만 일로 받아요")} />
      </div>

      <Show when={dmChoices().length > 1}>
        <GroupTitle title={t("질문과 허용")} />
        <div class="set-group">
          <Row title={t("받을 곳")} desc={t("하던 일이 묻는 말과 허용 버튼을 여기 DM으로 보내요")}>
            <select class="select" aria-label={t("받을 곳")} value={src.a().dmOn ?? "discord"} onChange={(e) => void src.setDm(e.currentTarget.value as Messenger).catch(said)}>
              <For each={dmChoices()}>{(c) => <option value={c.id}>{c.label}</option>}</For>
            </select>
          </Row>
        </div>
      </Show>
    </Show>
  );
}
