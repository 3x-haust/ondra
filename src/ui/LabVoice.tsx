import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { setState, state } from "../state/store";
import { toast } from "../state/ui";
import { onEvent } from "../lib/native";
import { PageHead, Switch_ } from "../views/Settings";

export const labBuild = import.meta.env.VITE_ONDRA_LAB === "1";
type Call = { joined?: boolean; room?: string; phase?: string; error?: string; ready?: boolean; frames?: number };

export function VoiceLab() {
  const [call, setCall] = createSignal<Call>({});
  const [unavailable, setUnavailable] = createSignal(false);
  const on = () => !!state.settings.voiceLab;
  onMount(() => {
    let disposed = false;
    let off: (() => void) | undefined;
    let offStatus: (() => void) | undefined;
    void import("../engine/discord").then(({ onAgentStatus }) => {
      if (!disposed) offStatus = onAgentStatus((current) => setUnavailable(current.state === "stopped"));
    });
    void onEvent<Call>("lab-call", setCall).then(async (unlisten) => {
      if (disposed) return unlisten();
      off = unlisten;
      setCall(await invoke<Call>("lab_call", { action: "status" }));
    }).catch(() => {});
    onCleanup(() => { disposed = true; off?.(); offStatus?.(); });
  });
  const toggle = async (value: boolean) => {
    setState("settings", "voiceLab", value);
    setCall({});
    if (state.settings.agent?.on) {
      const { startAgent } = await import("../engine/discord");
      await startAgent();
    }
  };
  const restore = async () => {
    if (await invoke<boolean>("lab_restore", { interactive: true }).catch(() => false)) await toggle(true);
    else toast("에이전트 설정에서 봇을 연결해 주세요.", "bad");
  };
  const status = () => {
    const c = call();
    if (!state.settings.agent?.on) return "에이전트에서 디스코드 봇을 연결해 주세요.";
    if (c.phase === "missing" || c.phase === "failed") return "음성 채널에 연결하지 못했어요.";
    if (c.error) return c.error.split(" (")[0];
    if (unavailable() && !c.joined) return "봇 연결이 끊겼어요.";
    if (c.joined) return [c.room, c.ready ? "통화 중" : "목소리 준비 중", c.frames ? "영상 수신 중" : ""].filter(Boolean).join(" · ");
    return c.phase === "left" ? "채팅에서 ‘들어와’로 불러 주세요." : "연결 중";
  };
  const restoreNeeded = () => on() && state.settings.agent?.on && unavailable() && call().phase === "offline";
  return <>
    <PageHead tab="labs" />
    <div class="set-group">
      <div class="set-row two lab-call-row" data-set="디스코드 음성 채팅">
        <div class="set-label" title="같은 음성방에서는 말로, 다른 곳에서는 글로 답해요.">
          <b>디스코드 음성 채팅</b>
          <Show when={on()}>
            <span class="set-sub" role="status" classList={{ connected: !!call().joined && !call().error && !!call().ready }}>{status()}</span>
          </Show>
        </div>
        <div class="set-value">
          <Show when={restoreNeeded()}>
            <button class="btn sm ghost" onClick={() => void restore()}>봇 다시 연결</button>
          </Show>
          <Switch_ label="디스코드 음성 채팅" on={on()} set={(value) => void toggle(value)} />
        </div>
      </div>
    </div>
  </>;
}
