import type { ComponentStatus, PetCallEvent } from "../lib/native";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fixturePetCall(action: string): Promise<PetCallEvent> {
  if (action === "stop") return { kind: "call", phase: "offline" };
  if (action === "start") await wait(1_600);
  return { kind: "call", phase: "hearing", ready: true, awake: false };
}

export function fixtureParts(): ComponentStatus[] {
  const state = new URLSearchParams(location.search).get("voice") as ComponentStatus["state"] | null;
  if (!state) return [];
  return ["voice", "voice-tts", "voice-asr"].map((name) => ({ name, version: "1", state, percent: state === "downloading" ? 42 : 0, size: 1_950_000_000, error: state === "failed" ? "space:3600000000" : null }));
}
