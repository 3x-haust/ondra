import type { PetCallEvent } from "../lib/native";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function fixturePetCall(action: string): Promise<PetCallEvent> {
  if (action === "stop") return { kind: "call", phase: "offline" };
  if (action === "start") await wait(1_600);
  return { kind: "call", phase: "hearing", ready: true, awake: false };
}
