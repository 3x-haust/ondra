import { componentsInstall, type ComponentStatus } from "../lib/native";
import { componentOf } from "./components";

export const VOICE = ["voice", "voice-tts", "voice-asr"];

export type VoiceInstall = { state: "ready" | "absent" | "failed" | "coming"; percent: number; size: number; short?: number };

export function voiceState(parts: (ComponentStatus | undefined)[]): VoiceInstall | null {
  if (!parts.length || !parts.every(Boolean)) return null;
  const list = parts as ComponentStatus[];
  const size = list.reduce((n, c) => n + c.size, 0);
  const done = list.reduce((n, c) => n + c.size * (c.state === "ready" ? 100 : c.state === "downloading" || c.state === "copying" ? c.percent : 0), 0);
  const percent = Math.min(100, Math.floor(done / Math.max(1, size)));
  const coming = list.some((c) => c.state === "queued" || c.state === "copying" || c.state === "downloading");
  const state = list.every((c) => c.state === "ready") ? "ready" : coming ? "coming" : list.some((c) => c.state === "absent") ? "absent" : "failed";
  const short = Math.max(0, ...list.map((c) => (c.state === "failed" ? Number(c.error?.match(/^space:(\d+)$/)?.[1] ?? 0) : 0)));
  return { state, percent, size, ...(state === "failed" && short ? { short } : {}) };
}

export const voiceInstall = () => voiceState(VOICE.map(componentOf));
export const installVoice = () => componentsInstall(VOICE);
