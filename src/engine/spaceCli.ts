import { spaceCliInstall, spaceCliRemove } from "../lib/native";
import { setState, state } from "../state/store";
import type { Space } from "../state/types";

export const commandOf = (label: string) =>
  label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 32);

export function candidates(s: Space, taken: string[]): string[] {
  const own = commandOf(s.label);
  const list = [own, "work", ...Array.from({ length: 8 }, (_, i) => `work${i + 2}`)].filter(Boolean);
  return [...new Set(list)].filter((c) => !taken.includes(c));
}

const owned = (s: Space) => s.id !== "home" && !s.only && !s.host;

export async function installCommand(s: Space, wanted?: string): Promise<{ command?: string; error?: string; offPath?: boolean }> {
  if (!owned(s)) return {};
  const taken = state.spaces.filter((x) => x.id !== s.id && x.command).map((x) => x.command!);
  const tries = wanted !== undefined ? [wanted.trim()] : s.command ? [s.command] : candidates(s, taken);
  if (wanted !== undefined && taken.includes(wanted.trim())) return { error: "다른 워크스페이스가 쓰는 이름이에요" };
  let error: string | undefined;
  for (const command of tries) {
    try {
      const r = await spaceCliInstall(s, command, s.command);
      if (s.command !== command) setState("spaces", (x) => x.id === s.id, "command", command);
      return { command, offPath: r.off_path };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return { error };
}

export async function ensureCommands(): Promise<void> {
  for (const s of state.spaces.filter(owned)) {
    if (!s.command && s.cliHome?.trim()) continue;
    await installCommand(s).catch(() => undefined);
  }
}

export const removeCommand = (s: Space) => (s.command ? spaceCliRemove(s.command) : Promise.resolve());
