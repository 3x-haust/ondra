import { playSound } from "../lib/native";
import { state } from "../state/store";
import type { Task } from "../state/types";

const JOB_SOUNDS = { done: "done", waiting: "waiting", failed: "failed" } as const;
type SoundKind = keyof typeof JOB_SOUNDS;

export const soundOn = () => state.settings.jobSound !== false;
export const soundVolume = () => Math.min(1, Math.max(0, state.settings.jobSoundVolume ?? 0.5));

export function soundFor(t: Pick<Task, "status" | "parentId">, was: string | undefined): SoundKind | undefined {
  if (!was || was === t.status || t.parentId) return undefined;
  return t.status === "done" ? "done" : t.status === "waiting" ? "waiting" : t.status === "failed" ? "failed" : undefined;
}

let last = 0;
export function ring(kind: SoundKind, o: { test?: boolean } = {}) {
  if (!o.test && !soundOn()) return;
  const now = Date.now();
  if (!o.test && now - last < 1500) return;
  last = now;
  void playSound(JOB_SOUNDS[kind], soundVolume()).catch(() => {});
}
