import { createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { state } from "../state/store";
import { toast } from "../state/ui";
import type { AgentSettings, Messenger } from "../state/types";
import {
  APP,
  configured,
  enabled,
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
import { discordStatus, onDiscordStatus } from "../engine/discord";
import type { AgentSource } from "./agentSource";
import { Icon } from "../ui/Icon";
import { Logo } from "../ui/Logos";
import { askHost, hostName } from "../engine/hosts";
import { GroupTitle, Row, Switch_ } from "./Settings";
import { t } from "../i18n";

export interface MessengerSource {
  a: () => AgentSettings;
  page: () => MessengersPage | undefined;
  saveToken: (slot: TokenSlot, value: string) => Promise<void>;
  reload: () => void;
  setOn: (via: Messenger, on: boolean) => Promise<void>;
  unlink: (via: Via) => Promise<void>;
  claim: () => Promise<string>;
  setDm: (to: Messenger) => Promise<void>;
  missing?: () => string | undefined;
}

export function localMessengers(): MessengerSource {
  const [page, { refetch }] = createResource(() => messengersPage(discordStatus));
  onCleanup(onDiscordStatus(() => void refetch()));
  onCleanup(onMessengerStatus(() => void refetch()));
  const after = async (p: Promise<unknown> | unknown) => {
    await p;
    void refetch();
  };
  return {
    a: () => state.settings.agent ?? { on: false, name: "메타몽" },
    page: () => page(),
    reload: () => void refetch(),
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
    reload: o.reload,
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
  const [saving, setSaving] = createSignal(false);
  const save = async () => {
    const v = value().trim();
    if (!v || saving()) return;
    setSaving(true);
    try {
      await props.save(v);
      setValue("");
      setEditing(false);
      toast(t("토큰을 키체인에 저장했어요"));
    } catch (e) {
      said(e);
    } finally {
      setSaving(false);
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
          <input class="input" type="password" disabled={saving()} autocomplete="off" placeholder={props.placeholder} aria-label={props.title} value={value()} onInput={(e) => setValue(e.currentTarget.value)} />
          <Show when={editing()}>
            <button class="btn ghost sm" type="button" disabled={saving()} onClick={() => (setValue(""), setEditing(false))}>{t("취소")}</button>
          </Show>
          <Show when={value().trim()}>
            <button class="btn sm" type="submit" disabled={saving()}>{t("저장")}</button>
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

function MessengerRow(props: { src: MessengerSource; via: Messenger; cannot: string; children: JSX.Element }) {
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const name = () => t(APP[props.via].ko);
  const page = props.src.page;
  const can = () => configured(page(), props.via);
  const on = () => can() && enabled(props.via, props.src.a());
  const status = () => on() ? page()?.status[props.via] ?? OFF : OFF;
  const legacy = () => props.via === "discord" && page()?.tokens.discord === undefined;
  const line = () => {
    if (!page()) return t("불러오는 중…");
    if (legacy()) return t("기기를 업데이트하면 연결 상태를 볼 수 있어요");
    if (!can()) return props.cannot;
    if (!on()) return props.via === "imessage" ? t("맥의 메시지 앱으로 연결해요") : t("꺼져 있어요");
    const s = status();
    if (s.state === "on") return s.name ? t("{name}(으)로 연결돼 있어요", { name: s.name }) : t("연결돼 있어요");
    if (s.state === "connecting") return s.why ?? t("연결하는 중이에요");
    if (s.state === "stopped") return s.why ?? t("연결이 멈췄어요");
    return props.src.a().on ? t("연결을 기다리고 있어요") : t("에이전트를 켜면 같이 켜져요");
  };
  const dot = () => ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[status().state];
  const toggle = async (value: boolean) => {
    setBusy(true);
    try {
      await props.src.setOn(props.via, value);
    } catch (e) {
      said(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div class="prov-row ag-messenger" data-set={name()}>
        <button class="ag-expand" aria-expanded={open()} aria-label={name()} onClick={() => setOpen(!open())}>
          <span class="prov-logo"><Logo name={props.via} size={18} mono /></span>
          <span class="prov-text">
            <span class="prov-title">{name()}</span>
            <span class="prov-sub ag-status" classList={{ bad: status().state === "stopped" }} title={line()}>
              <span class={`cn-dot ${dot()}`} aria-hidden="true" />
              {line()}
            </span>
          </span>
          <Icon name={open() ? "down" : "chevron"} size={14} />
        </button>
        <Switch_ on={on()} disabled={busy() || !can()} set={toggle} label={t("{name}에서 쓰기", { name: name() })} />
      </div>
      <Show when={open()}>
        <div class="ag-detail">{props.children}</div>
      </Show>
    </>
  );
}

export function AgentMessengers(props: { src: MessengerSource; agent: AgentSource }): JSX.Element {
  const src = props.src;
  const tokens = () => src.page()?.tokens;
  const ownerId = () => src.a().ownerId ?? "";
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
    <>
      <GroupTitle title={props.agent.hub() ? t("이 기기의 메신저") : t("메신저")} />
      <Show
        when={!src.missing?.()}
        fallback={<div class="set-group"><div class="empty-line">{src.missing?.()}</div></div>}
      >
        <div class="set-group prov-list">
          <MessengerRow src={src} via="discord" cannot={t("봇 토큰 필요")}>
            <TokenRow
              title={t("봇 토큰")}
              desc={t("Discord 개발자 포털 › Bot에서 복사해요. MESSAGE CONTENT INTENT를 켜 주세요")}
              has={!!tokens()?.discord}
              placeholder={t("토큰")}
              save={props.agent.saveToken}
            />
            <Row title={t("내 디스코드 ID")} desc={t("이 계정의 말만 일로 받아요. 비우면 봇을 만든 계정이에요")}>
              <input class="input" inputmode="numeric" aria-label={t("내 디스코드 ID")} placeholder={t("봇을 만든 계정")} value={/^\d+$/.test(ownerId()) ? ownerId() : ""} onChange={(e) => props.agent.set({ ownerId: e.currentTarget.value.replace(/\D/g, "") || undefined })} />
            </Row>
          </MessengerRow>
          <MessengerRow src={src} via="telegram" cannot={t("봇 토큰 필요")}>
            <TokenRow
              title={t("봇 토큰")}
              desc={t("텔레그램 @BotFather에게 /newbot을 보내 받은 토큰이에요. 그룹에서 부르면 답하게 하려면 /setprivacy를 Disable로 꺼 주세요. 켜져 있으면 그룹에서는 @멘션도 못 받고 봇 메시지에 단 답장만 받아요. 끄기 전에 넣은 그룹은 봇을 다시 넣거나 관리자로 올려야 적용돼요")}
              has={!!tokens()?.telegram}
              placeholder="123456:ABC…"
              save={(v) => src.saveToken("telegram", v)}
            />
            <OwnerRow src={src} via="telegram" how={t("봇에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
          </MessengerRow>
          <MessengerRow src={src} via="slack" cannot={t("봇 토큰과 앱 토큰 필요")}>
            <Row title={t("슬랙 앱 설정")}>
              <button class="btn ghost sm" onClick={() => void copyManifest()}>{t("앱 설정 복사")}</button>
            </Row>
            <TokenRow
              title={t("봇 토큰")}
              desc={t("api.slack.com/apps › From a manifest에 복사한 앱 설정을 붙여 넣고, 설치한 뒤 OAuth & Permissions에서 복사해요 (xoxb-)")}
              has={!!tokens()?.slackBot}
              placeholder="xoxb-…"
              save={(v) => src.saveToken("slackBot", v)}
            />
            <TokenRow
              title={t("앱 토큰")}
              desc={t("Basic Information › App-Level Tokens에서 connections:write로 만들어요 (xapp-)")}
              has={!!tokens()?.slackApp}
              placeholder="xapp-…"
              save={(v) => src.saveToken("slackApp", v)}
            />
            <OwnerRow src={src} via="slack" how={t("앱에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
          </MessengerRow>
          <MessengerRow src={src} via="imessage" cannot={t("아이메시지는 맥에서 맡을 때만 돼요")}>
            <p class="set-quiet ag-help">{t("에이전트를 맡은 맥의 메시지 앱에 에이전트용 Apple 계정으로 로그인해 두면, 그 계정으로 온 문자에 답해요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근에서 Ondra를 켜 주세요")}</p>
            <OwnerRow src={src} via="imessage" how={t("내 폰에서 에이전트 계정으로 이 숫자를 보내면 내 번호가 돼요. 내 말만 일로 받아요")} />
          </MessengerRow>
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
    </>
  );
}
