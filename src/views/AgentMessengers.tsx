import { createResource, createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { slackTokenHas, slackTokenSet, telegramTokenHas, telegramTokenSet } from "../lib/native";
import { state } from "../state/store";
import { toast } from "../state/ui";
import type { Messenger } from "../state/types";
import { setAgent } from "../engine/discord";
import { APP, claimCode, onMac, onMessengerStatus, startOne, stopOne, VIAS, type MessengerStatus, type Via } from "../engine/messengers";
import { Logo } from "../ui/Logos";
import { GroupTitle, Row, Switch_ } from "./Settings";
import { t } from "../i18n";

const agent = () => state.settings.agent ?? { on: false, name: "메타몽" };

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
      toast(e instanceof Error ? e.message : String(e));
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

function OwnerRow(props: { via: Via; how: string }) {
  const [code, setCode] = createSignal<string>();
  const owner = () => agent().owners?.[props.via];
  return (
    <Row title={t("내 계정")} desc={props.how}>
      <Show
        when={!owner()}
        fallback={
          <div class="set-inline">
            <span class="set-quiet">{t("연결돼 있어요")}</span>
            <button class="btn ghost sm" onClick={() => setAgent({ owners: { ...agent().owners, [props.via]: undefined } })}>{t("끊기")}</button>
          </div>
        }
      >
        <Show when={code()} fallback={<button class="btn sm" onClick={() => setCode(claimCode())}>{t("연결 코드 받기")}</button>}>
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

function Head(props: { via: Via; status: MessengerStatus; can: boolean; cannot: string; changed?: () => void }) {
  const on = () => agent().messengers?.[props.via] ?? props.via !== "imessage";
  const line = () => {
    const s = props.status;
    if (s.state === "on") return s.name ? t("{name}(으)로 연결돼 있어요", { name: s.name }) : t("연결돼 있어요");
    if (s.state === "connecting") return s.why ?? t("연결하는 중이에요");
    if (s.state === "stopped") return s.why ?? t("연결이 멈췄어요");
    if (!agent().on) return t("에이전트를 켜면 같이 켜져요");
    return props.can ? t("꺼져 있어요") : props.cannot;
  };
  const dot = () => ({ on: "is-ok", connecting: "is-connecting", stopped: "is-denied", off: "" })[props.status.state];
  const turn = (v: boolean) => {
    setAgent({ messengers: { ...agent().messengers, [props.via]: v } });
    props.changed?.();
    if (!agent().on) return;
    void (v ? startOne(props.via) : stopOne(props.via));
  };
  return (
    <div class="prov-row ag-head">
      <span class="prov-logo"><Logo name={props.via} size={18} mono /></span>
      <div class="prov-text">
        <span class="prov-title">{t(APP[props.via].ko)}</span>
        <span class="prov-sub ag-status" classList={{ bad: props.status.state === "stopped" }}>
          <span class={`cn-dot ${dot()}`} aria-hidden="true" />
          {line()}
        </span>
      </div>
      <span class="spacer" />
      <Switch_ on={on()} set={(v) => (props.can || !v ? turn(v) : toast(props.cannot))} label={t("{name}에서 쓰기", { name: t(APP[props.via].ko) })} />
    </div>
  );
}

export function AgentMessengers(props: { changed?: () => void }): JSX.Element {
  const [statuses, setStatuses] = createSignal<Record<Via, MessengerStatus>>({ telegram: { state: "off" }, slack: { state: "off" }, imessage: { state: "off" } });
  onCleanup(onMessengerStatus((via, s) => setStatuses((x) => ({ ...x, [via]: s }))));
  const [tg, { refetch: againTg }] = createResource(telegramTokenHas, { initialValue: false });
  const [sl, { refetch: againSl }] = createResource(slackTokenHas, { initialValue: { bot: false, app: false } });
  const restart = (via: Via) => {
    props.changed?.();
    if (agent().on && agent().messengers?.[via] !== false) void stopOne(via).then(() => startOne(via));
  };
  const copyManifest = async () => {
    try {
      await navigator.clipboard.writeText(slackManifest(agent().name));
      toast(t("슬랙 앱 설정을 복사했어요"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e));
    }
  };
  const dmChoices = (): { id: Messenger; label: string }[] => [
    { id: "discord", label: t("디스코드") },
    ...VIAS.filter((v) => agent().owners?.[v]).map((v) => ({ id: v as Messenger, label: t(APP[v].ko) })),
  ];

  return (
    <>
      <GroupTitle title={t("텔레그램")} />
      <div class="set-group prov-list">
        <Head via="telegram" changed={props.changed} status={statuses().telegram} can={!!tg()} cannot={t("봇 토큰을 넣으면 켤 수 있어요")} />
        <TokenRow
          title={t("봇 토큰")}
          desc={t("텔레그램 @BotFather에게 /newbot을 보내 받은 토큰이에요. 그룹의 모든 말을 보려면 /setprivacy를 꺼 주세요")}
          has={!!tg()}
          placeholder="123456:ABC…"
          save={async (v) => (await telegramTokenSet(v), await againTg(), restart("telegram"))}
        />
        <OwnerRow via="telegram" how={t("봇에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
      </div>

      <GroupTitle title={t("슬랙")}>
        <button class="btn ghost sm" onClick={() => void copyManifest()}>{t("앱 설정 복사")}</button>
      </GroupTitle>
      <div class="set-group prov-list">
        <Head via="slack" changed={props.changed} status={statuses().slack} can={!!sl()?.bot && !!sl()?.app} cannot={t("봇 토큰과 앱 토큰을 넣으면 켤 수 있어요")} />
        <TokenRow
          title={t("봇 토큰")}
          desc={t("api.slack.com/apps › From a manifest에 복사한 앱 설정을 붙여 넣고, 설치한 뒤 OAuth & Permissions에서 복사해요 (xoxb-)")}
          has={!!sl()?.bot}
          placeholder="xoxb-…"
          save={async (v) => (await slackTokenSet("bot", v), await againSl(), restart("slack"))}
        />
        <TokenRow
          title={t("앱 토큰")}
          desc={t("Basic Information › App-Level Tokens에서 connections:write로 만들어요 (xapp-)")}
          has={!!sl()?.app}
          placeholder="xapp-…"
          save={async (v) => (await slackTokenSet("app", v), await againSl(), restart("slack"))}
        />
        <OwnerRow via="slack" how={t("앱에게 DM으로 이 숫자를 보내면 내 계정이 돼요. 내 말만 일로 받아요")} />
      </div>

      <Show when={onMac()}>
        <GroupTitle title={t("아이메시지")} />
        <div class="set-group prov-list">
          <Head via="imessage" changed={props.changed} status={statuses().imessage} can={true} cannot="" />
          <p class="set-quiet ag-far-note">{t("이 맥의 메시지 앱에 에이전트용 Apple 계정으로 로그인해 두면, 그 계정으로 온 문자에 답해요. 시스템 설정 › 개인정보 보호 및 보안 › 전체 디스크 접근에서 Ondra를 켜 주세요")}</p>
          <OwnerRow via="imessage" how={t("내 폰에서 에이전트 계정으로 이 숫자를 보내면 내 번호가 돼요. 내 말만 일로 받아요")} />
        </div>
      </Show>

      <Show when={dmChoices().length > 1}>
        <GroupTitle title={t("질문과 허용")} />
        <div class="set-group">
          <Row title={t("받을 곳")} desc={t("하던 일이 묻는 말과 허용 버튼을 여기 DM으로 보내요")}>
            <select class="select" aria-label={t("받을 곳")} value={agent().dmOn ?? "discord"} onChange={(e) => setAgent({ dmOn: e.currentTarget.value as Messenger })}>
              <For each={dmChoices()}>{(c) => <option value={c.id}>{c.label}</option>}</For>
            </select>
          </Row>
        </div>
      </Show>
    </>
  );
}
