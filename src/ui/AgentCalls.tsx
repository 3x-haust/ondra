import { agentNameAt } from "../state/agentName";
import { createEffect, createMemo, on as onSignal, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { invoke } from "@tauri-apps/api/core";
import { setState, state } from "../state/store";
import { toast } from "../state/ui";
import { onEvent } from "../lib/native";
import { t } from "../i18n";
import { hangUp, phoneStatus, routes, type PhoneStatus } from "../engine/phoneCalls";
import { enabled, onMac } from "../engine/messengers";
import { Icon } from "./Icon";
import { accountName } from "./AccountPicker";
import { CallModelPicker } from "./CallModelPicker";
import { callModelPage, callOptions, setCallModel, type CallModelPage } from "../engine/callModel";
import { CALL_KEYS, callOn, callsPaired, callSupport, labBuild, labStatus, linkAccount, NO_SUPPORT, restoreCall, setCall, testAudio, type AudioError, type AudioResult, type CallKey, type CallsNow, type CallSupport, type LabCall } from "../engine/callsPage";
import { askHost, hostName } from "../engine/hosts";
import { followRun } from "../engine/farRuns";
import { farFail } from "../views/farData";
import { installVoice, voiceInstall, type VoiceInstall } from "../engine/voice";
import { GroupTitle, Switch_ } from "../views/Settings";

export { labBuild };

function phoneProblem(call: PhoneStatus) {
  if (call.error === "cancelled") return t("Mac에서 통화를 취소했어요.");
  if (call.error === "audioPermission" || call.error === "access") return t("시스템 오디오 녹음 권한을 확인해 주세요.");
  if (call.error === "audioRoute" || call.error === "defaultMicrophone") return t("통화 앱에서 마이크를 Ondra Voice로 선택하세요.");
  if (call.via === "telegram") return t("텔레그램 통화가 연결되지 않았어요. 상대의 통화 설정과 계정을 확인해 주세요.");
  return t("통화 앱과 오디오 권한을 확인해 주세요.");
}

type Review = { phone?: boolean; id: string; request: string; title: string; message: string; closed?: boolean };

function voiceProfileKey() {
  const options = callOptions();
  const account = state.accounts.find((a) => a.id === options.profile?.account);
  return JSON.stringify([options, account?.connection?.baseUrl]);
}

export function VoiceReview() {
  const [review, setReview] = createSignal<Review>();
  const allowed = (item?: Review) => (item?.phone ? state.settings.phoneCalls : state.settings.voiceLab) && state.settings.agent?.on && callOptions().computer;
  const answer = (item: Review, approve: boolean) => {
    if (review()?.id !== item.id) return;
    setReview(undefined);
    const approved = approve && !!allowed(item);
    void (item.phone ? invoke("phone_call", { action: "reply", id: item.id, approved }) :
      invoke("lab_reply", { id: item.id, style: "", memory: "", skip: false, approved })).catch(() => {});
  };
  createEffect(() => {
    if ((state.settings.voiceLab || state.settings.phoneCalls) && voiceInstall()?.state === "absent") void installVoice();
  });
  createEffect(onSignal(() => voiceInstall()?.state, (now, before) => {
    if (now === "ready" && before && state.settings.voiceLab && state.settings.agent?.on)
      void import("../engine/discord").then((m) => m.syncDiscord()).catch(() => {});
  }, { defer: true }));
  createEffect(onSignal(voiceProfileKey, () => {
    if (!state.settings.agent?.on || (!state.settings.voiceLab && !state.settings.phoneCalls)) return;
    const item = review();
    if (item) answer(item, false);
    void import("../engine/discord").then((m) => m.syncVoiceOptions()).catch(async () => {
      const live = state.settings.voiceLab;
      const phone = state.settings.phoneCalls;
      setState("settings", { voiceLab: false, phoneCalls: false });
      toast(t("설정을 적용하지 못해 통화를 껐어요. 다시 연결해 주세요."), "bad");
      if (phone) void hangUp().catch(() => {});
      if (live) await import("../engine/discord").then((m) => m.syncDiscord()).catch(() => {});
    });
  }, { defer: true }));
  onMount(() => {
    const off = onEvent<Review>("lab-confirm", (item) => {
      if (item.closed) {
        if (review()?.id === item.id) setReview(undefined);
      } else if (allowed(item) && !review()) setReview(item);
    });
    const status = onEvent<LabCall>("lab-call", (call) => { if (!call.joined && !review()?.phone) setReview(undefined); });
    const phone = onEvent<PhoneStatus>("phone-call", (call) => {
      if (!call.joined && review()?.phone) setReview(undefined);
      if (call.phase === "failed") toast(phoneProblem(call), "bad");
    });
    const escape = (e: KeyboardEvent) => {
      const item = review();
      if (item && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        answer(item, false);
      }
    };
    window.addEventListener("keydown", escape, true);
    onCleanup(() => {
      window.removeEventListener("keydown", escape, true);
      void off.then((fn) => fn());
      void status.then((fn) => fn());
      void phone.then((fn) => fn());
    });
  });
  return <Show when={allowed(review()) && review()} keyed>{(item) => (
    <Portal>
      <div class="backdrop confirm-backdrop">
        <div class="confirm lab-confirm" role="alertdialog" aria-modal="true" aria-label={t("음성 명령 확인")}>
          <h3 class="confirm-title">{item.title}</h3>
          <p class="confirm-body">{t("음성 명령 “{request}”", { request: item.request })}</p>
          <p class="confirm-body">{item.message}</p>
          <div class="confirm-foot">
            <button class="btn sm" onClick={() => answer(item, false)}>{t("취소")}</button>
            <button class="btn sm primary" onClick={() => answer(item, true)}>{t("이번만 허용")}</button>
          </div>
        </div>
      </div>
    </Portal>
  )}</Show>;
}

function CallRow(props: { label: string; icon: string; tip?: string; note?: string; status?: string; connected?: boolean; warn?: boolean; children?: import("solid-js").JSX.Element }) {
  return (
    <div class="set-row agent-call-row" data-set={props.label} title={props.tip}>
      <Icon name={props.icon} />
      <div class="call-name">
        {props.label}
        <Show when={props.note}><span class="call-note">{props.note}</span></Show>
      </div>
      <Show when={props.status}>
        <span class="call-meta" role="status" classList={{ connected: !!props.connected, warn: !!props.warn }}>{props.status}</span>
      </Show>
      <div class="call-control">{props.children}</div>
    </div>
  );
}

export interface CallSource {
  remote?: boolean;
  busy?: () => boolean;
  name: () => string;
  page: () => CallModelPage;
  setModel: (id: string) => void;
  checked: () => boolean;
  now: () => CallsNow;
  set: (key: CallKey, on: boolean) => Promise<unknown>;
  stop: () => Promise<unknown>;
  restore: () => Promise<boolean>;
  test: () => Promise<AudioResult>;
  link: (remove: boolean) => Promise<boolean>;
  install: () => Promise<unknown>;
}

const codeOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AgentCalls() {
  return <Show when={onMac()}><LocalCalls /></Show>;
}

function LocalCalls() {
  const [support, setSupport] = createSignal<CallSupport>(NO_SUPPORT);
  const [checked, setChecked] = createSignal(false);
  const [phone, setPhone] = createSignal<PhoneStatus>({});
  const [call, setCallNow] = createSignal<LabCall>({});
  const [unavailable, setUnavailable] = createSignal(false);
  const page = createMemo(() => callModelPage(accountName));
  let version = 0;
  const check = async () => {
    const current = ++version;
    const result = await callSupport();
    if (current === version) (setSupport(result), setChecked(true));
  };
  createEffect(onSignal(() => state.settings.agent?.owners?.telegram, () => void check()));
  createEffect(onSignal(() => voiceInstall()?.state, (now) => now === "ready" && void check(), { defer: true }));
  onMount(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    let offStatus: (() => void) | undefined;
    let offPhone: (() => void) | undefined;
    void onEvent<PhoneStatus>("phone-call", setPhone).then(async (unlisten) => {
      if (disposed) return unlisten();
      offPhone = unlisten;
      setPhone(await phoneStatus());
    }).catch(() => {});
    void import("../engine/discord").then(({ onDiscordStatus }) => {
      if (!disposed) offStatus = onDiscordStatus((current) => setUnavailable(current.state === "stopped"));
    });
    void onEvent<LabCall>("lab-call", setCallNow).then(async (unlisten) => {
      if (disposed) return unlisten();
      off = unlisten;
      setCallNow(await labStatus());
    }).catch(() => {});
    onCleanup(() => { disposed = true; off?.(); offStatus?.(); offPhone?.(); });
  });
  return <CallsSection src={{
    name: () => agentNameAt(),
    page,
    setModel: setCallModel,
    checked,
    now: () => ({
      lab: labBuild,
      agentOn: !!state.settings.agent?.on,
      discord: enabled("discord"),
      unavailable: unavailable(),
      paired: callsPaired(),
      on: Object.fromEntries(CALL_KEYS.map((k) => [k, callOn(k)])) as CallsNow["on"],
      support: support(),
      call: call(),
      phone: phone(),
      voice: voiceInstall(),
    }),
    set: (key, on) => (key === "voiceLab" && setCallNow({}), setCall(key, on)),
    stop: () => hangUp(),
    restore: restoreCall,
    test: testAudio,
    link: (remove) => linkAccount(remove).finally(check),
    install: installVoice,
  }} />;
}

export function FarCalls(props: { host: string; name: string; page: CallModelPage; busy: boolean; setModel: (id: string) => void }) {
  const [now, setNow] = createSignal<CallsNow>();
  const ask = <T,>(v: Record<string, unknown>, wait = 30_000) => askHost<T>(props.host, "setAgentSetting", ["agent.call", v], wait);
  let asked = 0;
  const load = async () => {
    const at = ++asked;
    const v = await ask<CallsNow>({ op: "now" }).catch(() => undefined);
    if (v && at === asked) setNow(v);
  };
  void load();
  const timer = setInterval(() => !document.hidden && void load(), 2500);
  onCleanup(() => clearInterval(timer));
  const then = async <T,>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } finally {
      void load();
    }
  };
  const run = async <T,>(v: Record<string, unknown>) => followRun<T>(props.host, (await ask<{ run: string }>(v)).run);
  return (
    <Show when={now()} fallback={
      <section class="agent-calls" data-set={t("음성·영상 통화")}>
        <GroupTitle title={t("음성·영상 통화")} />
        <div class="set-group call-group">
          <CallModelPicker remote agent={props.name} page={props.page} busy={props.busy} set={props.setModel} />
        </div>
      </section>
    }>
      <CallsSection src={{
        remote: true,
        busy: () => props.busy,
        name: () => props.name,
        page: () => props.page,
        setModel: (id) => props.setModel(id),
        checked: () => true,
        now: () => now()!,
        set: (key, on) => {
          asked++;
          setNow((v) => v && { ...v, on: { ...v.on, [key]: on } });
          return then(ask({ op: "set", key, on }, 60_000)).catch((e) => farFail(props.host, e));
        },
        stop: () => then(ask({ op: "stop" })),
        restore: () => then(ask<boolean>({ op: "restore" }, 120_000)),
        test: () => run<AudioResult>({ op: "test" }),
        install: () => then(ask({ op: "install" })).catch((e) => farFail(props.host, e)),
        link: (remove) => {
          if (!remove) toast(t("{name}의 화면에 뜬 QR로 로그인해 주세요", { name: hostName(props.host) }));
          return then(run<boolean>({ op: "link", remove }));
        },
      }} />
    </Show>
  );
}

function CallsSection(props: { src: CallSource }) {
  const src = props.src;
  const now = () => src.now();
  const support = () => now().support;
  const phone = () => now().phone;
  const call = () => now().call;
  const paired = () => now().paired;
  const page = () => src.page();
  const voice = (): VoiceInstall | null | undefined => now().voice;
  const installable = () => !support().runtime && !!voice();
  const voiceNote = () => {
    const v = voice();
    if (v === undefined) return t("이 Mac에 음성 구성 요소가 필요해요. 설치 후 앱을 다시 열어 주세요.");
    if (!v) return t("이 Mac에서는 음성 통화를 쓸 수 없어요. macOS 14.2 이상의 Apple Silicon Mac이 필요해요.");
    if (v.state === "coming") return t("음성 구성 요소를 받는 중… {n}%", { n: v.percent });
    if (v.state === "failed") return t("음성 구성 요소를 받지 못했어요. 인터넷 연결과 저장 공간을 확인해 주세요.");
    if (v.state === "absent") return t("통화를 켜면 음성 구성 요소({size}GB)를 받아요.", { size: (v.size / 1e9).toFixed(1) });
    return "";
  };
  const [advanced, setAdvanced] = createSignal(false);
  const [audioCheck, setAudioCheck] = createSignal<"idle" | "testing" | "ok" | AudioError>("idle");
  const audioSummary = () => {
    switch (audioCheck()) {
      case "ok": return t("Ondra Voice에서 테스트 소리를 확인했어요.");
      case "busy": return t("마이크를 쓰는 다른 앱을 닫고 다시 확인해 주세요.");
      case "permission": return t("시스템 오디오 녹음 권한을 확인해 주세요.");
      case "silence": return t("가상 마이크에서 소리가 들리지 않아요. 오디오 권한과 출력 장치를 확인해 주세요.");
      case "route": return t("가상 마이크를 준비하지 못했어요. 오디오 장치를 확인해 주세요.");
      default: return t("전화를 걸지 않고 테스트 소리로 가상 마이크를 확인해요. Mac에서 오디오 권한을 요청할 수 있어요.");
    }
  };
  const checkAudio = async () => {
    if (audioCheck() === "testing" || inUse()) return;
    setAudioCheck("testing");
    try {
      const result = await src.test();
      setAudioCheck(result.ok ? "ok" : result.error ?? "route");
    } catch (e) {
      setAudioCheck(codeOf(e) === "busy" ? "busy" : "route");
    }
  };
  const [linking, setLinking] = createSignal(false);
  const inUse = () => !!phone().phase && !["offline", "failed"].includes(phone().phase!);
  const available = () => paired().filter((v) => v === "telegram" ? support().connected : v === "imessage" ? support().facetime : support().slack);
  const mobile = () => now().on.phoneCalls;
  const on = () => now().on.voiceLab;
  const cannotStop = () => toast(t("통화를 종료하지 못했어요."), "bad");
  const stop = () => src.stop().catch(cannotStop);
  const pair = async () => {
    if (linking()) return;
    setLinking(true);
    const remove = support().registered;
    try {
      const ok = await src.link(remove);
      if (!ok && remove) toast(t("이 Mac에서 지웠어요. 텔레그램의 기기 설정에서도 세션을 종료해 주세요."), "bad");
    } catch (e) {
      const code = codeOf(e);
      if (code !== "cancelled") toast(code === "peer" ? t("전화를 받을 계정과 등록한 계정이 일치하는지 확인해 주세요.") :
        code === "self" ? t("온드라가 전화를 걸 별도 계정으로 연결해 주세요.") : t("텔레그램 통화 계정을 연결하지 못했어요."), "bad");
    } finally {
      setLinking(false);
    }
  };
  const restore = async () => {
    if (!(await src.restore().catch(() => false))) toast(t("{name} 설정에서 봇을 연결해 주세요.", { name: src.name() }), "bad");
  };
  const cameraStatus = (c: LabCall) => c.cameraError ? t("이미지 입력과 모델 연결 확인 필요") : c.cameraLive ? t("카메라 확인 중") : c.frames ? t("영상 수신 중") : "";
  const status = () => {
    const c = call();
    if (!support().runtime) return "";
    if (!now().agentOn || !now().discord) return t("디스코드 봇을 연결해 주세요.");
    if (c.phase === "missing" || c.phase === "left" || c.phase === "waiting") return t("멘션 대기 중");
    if (c.phase === "failed") return t("음성 채널에 연결하지 못했어요.");
    if (c.error) return c.error.split(" (")[0];
    if (now().unavailable && !c.joined) return t("봇 연결이 끊겼어요.");
    if (c.joined) return [c.room, c.ready ? t("통화 중") : t("목소리 준비 중"), cameraStatus(c)].filter(Boolean).join(" · ");
    return t("연결 중");
  };
  const phoneState = () => {
    const p = phone();
    if (!support().runtime) return "";
    if (p.phase === "failed") return phoneProblem(p);
    if (p.phase === "starting") return t("통화 준비 중");
    if (p.phase === "dialing") return t("텔레그램 응답 대기 중");
    if (p.phase === "microphone") return t("통화 앱에서 마이크를 Ondra Voice로 선택하세요.");
    if (p.phase === "confirming") return p.via === "slack" ? t("Slack에서 상대를 확인하고 1대1 허들을 시작하세요.") : t("Mac에서 통화 상대를 확인하세요.");
    if (p.joined) return [p.via && routes[p.via], p.ready ? t("통화 중") : t("목소리 준비 중"), cameraStatus(p)].filter(Boolean).join(" · ");
    if (!paired().length || !now().agentOn) return t("내 계정 등록 필요");
    const names = available().map((v) => routes[v]);
    const notices = [
      names.join(" · "),
      paired().includes("slack") && !support().slack && t("Slack 설치 필요"),
      paired().includes("imessage") && !support().facetime && t("FaceTime 사용 불가"),
    ];
    return notices.filter(Boolean).join(" · ") || (paired().includes("telegram") ? t("텔레그램 계정 연결 필요") : "");
  };
  const visual = () => !!page().model && page().model?.image !== false;
  const tools = () => !!page().model && page().model?.tools !== false;
  const permissions = () => [
    visual() && now().on.voiceLiveCamera && t("카메라"),
    visual() && now().on.voiceImages && t("이미지 공유"),
    tools() && now().on.voiceComputer && t("컴퓨터 조작"),
  ].filter(Boolean).join(" · ") || t("꺼짐");
  const pairedText = () => support().connected ? t("연결됨") : !support().telegram ? t("통화 구성 요소 필요") :
    support().registered ? t("다시 연결해 주세요") : t("별도 계정 필요");
  return <section class="agent-calls" data-set={t("음성·영상 통화")}>
    <GroupTitle title={t("음성·영상 통화")} />
    <div class="set-group call-group">
      <CallModelPicker remote={src.remote} busy={src.busy?.()} agent={src.name()} page={page()} set={(id) => src.setModel(id)} />
      <Show when={src.checked() && !support().runtime && voiceNote()}>
        <div class="set-row agent-call-row">
          <Icon name={installable() ? "download" : "alert"} />
          <span class="call-note" role="status">{voiceNote()}</span>
          <Show when={voice()?.state === "failed"}>
            <button class="btn sm" onClick={() => void src.install()}>{t("다시 받기")}</button>
          </Show>
        </div>
      </Show>
      <CallRow icon="mic" label={t("디스코드 음성 채팅")} tip={call().plain
        ? t("음성방에 들어간 뒤 같은 서버 채팅에서 봇 계정이나 봇 전용 역할을 멘션해 보세요.")
        : t("음성방에 들어간 뒤 같은 서버 채팅에서 봇 계정을 직접 멘션해 보세요.")}
        status={on() ? status() : ""} connected={call().joined && !call().error && call().ready}
        warn={on() && (!!call().error || call().phase === "failed")}>
        <Show when={now().lab && on() && now().agentOn && now().unavailable && call().phase === "offline"}>
          <button class="btn sm ghost" onClick={() => void restore()}>{t("봇 다시 연결")}</button>
        </Show>
        <Switch_ label={t("디스코드 음성 채팅")} on={on()} set={(v) => void src.set("voiceLab", v)} disabled={!on() && !support().runtime && !installable()} />
      </CallRow>
      <CallRow icon="phone" label={t("메신저에서 통화")} status={phoneState()} connected={phone().joined && phone().ready}
        warn={phone().phase === "failed"} tip={t("1대1 채팅에서 부르면 텔레그램으로 전화를 걸어요. iMessage는 Mac에서 FaceTime 발신을 확인하고, Slack은 상대 프로필에서 직접 허들을 시작해요.")}>
        <Show when={inUse()}><button class="btn sm ghost" onClick={() => void stop()}>{t("연결 끊기")}</button></Show>
        <Switch_ label={t("메신저에서 통화")} on={mobile()} set={(v) => void src.set("phoneCalls", v).catch(cannotStop)} disabled={!mobile() && ((!support().runtime && !installable()) || !available().length)} />
      </CallRow>
      <Show when={support().registered || paired().includes("telegram")}>
        <CallRow icon="user" label={t("텔레그램 통화 계정")} status={pairedText()} connected={support().connected}
          tip={support().connected ? t("등록된 내 계정으로만 전화해요.") : t("온드라 전용 사용자 계정이 필요해요. 본인 계정의 QR 로그인만 허용하세요.")}>
          <button class="btn sm" disabled={linking() || !support().telegram} onClick={() => void pair()}>{linking() ? t("확인 중") : support().registered ? t("연결 해제") : t("QR로 연결")}</button>
        </CallRow>
      </Show>
      <Show when={support().runtime}>
        <button type="button" class="set-row agent-call-row call-disclosure" onClick={() => setAdvanced(!advanced())}
          data-set={t("통화 권한")} aria-label={t("통화 권한")} aria-expanded={advanced()} aria-controls={advanced() ? "call-permissions" : undefined}>
          <Icon name="shield" /><span class="call-name">{t("통화 권한")}</span>
          <span class="call-meta">{!advanced() && permissions()}</span>
          <Icon name="chevron" size={14} class="call-chevron" />
        </button>
        <Show when={advanced()}>
          <div id="call-permissions">
            <CallRow icon="video" label={t("실시간 카메라")} note={visual() ? t("카메라를 켜면 말할 때와 장면이 바뀔 때 사진을 보내요.") : t("이미지 입력을 지원하는 모델이 필요해요.")}>
              <Switch_ label={t("실시간 카메라")} on={visual() && now().on.voiceLiveCamera} disabled={!visual()} set={(v) => void src.set("voiceLiveCamera", v)} />
            </CallRow>
            <CallRow icon="image" label={t("필요할 때 이미지 공유")} note={visual() ? t("질문이나 승인한 작업에 카메라·공유 창 사진을 최대 세 장 보내요.") : undefined}>
              <Switch_ label={t("필요할 때 이미지 공유")} on={visual() && now().on.voiceImages} disabled={!visual()} set={(v) => void src.set("voiceImages", v)} />
            </CallRow>
            <CallRow icon="monitor" label={t("음성으로 컴퓨터 조작")} note={tools() ? t("Mac에서 승인하면 명령과 앱의 글자를 모델에 보내요.") : t("도구를 지원하는 모델이 필요해요.")}>
              <Switch_ label={t("음성으로 컴퓨터 조작")} on={tools() && now().on.voiceComputer} disabled={!tools()} set={(v) => void src.set("voiceComputer", v)} />
            </CallRow>
            <Show when={support().facetime || support().slack}>
              <CallRow icon="mic" label={t("FaceTime·허들 오디오")} note={audioCheck() !== "idle" && audioCheck() !== "testing" ? audioSummary() : undefined} tip={audioSummary()}>
                <button class="btn sm" disabled={audioCheck() === "testing" || inUse()} onClick={() => void checkAudio()}>{audioCheck() === "testing" ? t("확인 중") : t("오디오 확인")}</button>
              </CallRow>
            </Show>
          </div>
        </Show>
      </Show>
    </div>
  </section>;
}
