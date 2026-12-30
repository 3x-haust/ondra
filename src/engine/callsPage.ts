import { invoke } from "@tauri-apps/api/core";
import { setState, state } from "../state/store";
import { beginRun } from "./farRuns";
import { enabled, VIAS } from "./messengers";
import type { Via } from "./messengers/common";
import { installVoice, voiceInstall, type VoiceInstall } from "./voice";
import { hangUp, phoneStatus, type PhoneStatus } from "./phoneCalls";

export const labBuild = import.meta.env.VITE_ONDRA_LAB === "1";
export const CALL_KEYS = ["voiceLab", "phoneCalls", "voiceLiveCamera", "voiceImages", "voiceComputer"] as const;
export type CallKey = (typeof CALL_KEYS)[number];
export type AudioError = "busy" | "permission" | "silence" | "route";
export type AudioResult = { ok: boolean; error?: AudioError };
export interface LabCall { plain?: boolean; joined?: boolean; room?: string; phase?: string; error?: string; ready?: boolean; frames?: number; cameraLive?: boolean; cameraError?: boolean }
export const NO_SUPPORT = { runtime: false, telegram: false, connected: false, registered: false, facetime: false, slack: false };
export type CallSupport = typeof NO_SUPPORT;

export interface CallsNow {
  lab: boolean;
  agentOn: boolean;
  discord: boolean;
  unavailable: boolean;
  paired: Via[];
  on: Record<CallKey, boolean>;
  support: CallSupport;
  call: LabCall;
  phone: PhoneStatus;
  voice?: VoiceInstall | null;
}

export const callOn = (key: CallKey) => (key === "voiceLab" || key === "phoneCalls" ? !!state.settings[key] : state.settings[key] !== false);
export const callsPaired = () => VIAS.filter((v) => !!state.settings.agent?.owners?.[v] && enabled(v));
export const callSupport = async (): Promise<CallSupport> => ({ ...NO_SUPPORT, ...(await invoke<Partial<CallSupport>>("call_support").catch(() => NO_SUPPORT)) });
export const labStatus = () => invoke<LabCall>("lab_call", { action: "status" });

export async function setCall(key: CallKey, on: boolean) {
  setState("settings", key, on);
  if (key === "phoneCalls" && !on) await hangUp();
  if (key === "voiceLab" && state.settings.agent?.on) await (await import("./discord")).syncDiscord();
}

export async function restoreCall(): Promise<boolean> {
  if (!(await invoke<boolean>("lab_restore", { interactive: true }).catch(() => false))) return false;
  await setCall("voiceLab", true);
  return true;
}

export const testAudio = () => invoke<AudioResult>("phone_call", { action: "test", id: crypto.randomUUID() });
export const linkAccount = (remove: boolean) => invoke<boolean>("call_account", { owner: state.settings.agent?.owners?.telegram ?? "", remove });

async function callsNow(): Promise<CallsNow> {
  const { discordStatus } = await import("./discord");
  const [support, call, phone] = await Promise.all([callSupport(), labStatus().catch((): LabCall => ({})), phoneStatus().catch((): PhoneStatus => ({}))]);
  return {
    lab: labBuild,
    agentOn: !!state.settings.agent?.on,
    discord: enabled("discord"),
    unavailable: discordStatus().state === "stopped",
    paired: callsPaired(),
    on: Object.fromEntries(CALL_KEYS.map((k) => [k, callOn(k)])) as Record<CallKey, boolean>,
    support,
    call,
    phone,
    voice: voiceInstall(),
  };
}

export async function callsOp(v: unknown): Promise<unknown> {
  const o = (v ?? {}) as Record<string, unknown>;
  switch (o.op) {
    case "now":
      return callsNow();
    case "set":
      if (!(CALL_KEYS as readonly unknown[]).includes(o.key) || typeof o.on !== "boolean") break;
      await setCall(o.key as CallKey, o.on);
      return true;
    case "stop":
      await hangUp();
      return true;
    case "restore":
      return restoreCall();
    case "test":
      return beginRun(testAudio);
    case "install":
      await installVoice();
      return true;
    case "link":
      if (typeof o.remove !== "boolean") break;
      return beginRun(() => linkAccount(o.remove as boolean));
  }
  throw new Error("bad request");
}
