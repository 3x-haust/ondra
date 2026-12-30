import { spaceEnv } from "../lib/native";
import type { Space } from "../state/types";
import { ptyRun } from "./ptyRun";
import { engine } from "./rpc";

export function ghCode(out: string): { code: string; uri: string } | undefined {
  const code = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(out)?.[1];
  if (!code) return undefined;
  return { code, uri: /https:\/\/[^\s]+\/login\/device/.exec(out)?.[0] ?? "https://github.com/login/device" };
}

export async function ghLoginRelay(s: Space, say: (o: Record<string, unknown>) => void, onStop: (fn: () => void) => void): Promise<void> {
  const env = [...(await spaceEnv(s).catch(() => [])), ["GH_PROMPT_DISABLED", "1"], ["TERM", "dumb"], ["NO_COLOR", "1"]] as [string, string][];
  const r = await ptyRun({
    cwd: engine.info.home,
    command: "gh",
    args: ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"],
    env,
    hear: (out) => {
      const c = ghCode(out);
      if (c) say(c);
    },
    onStop,
  });
  if (r.code !== 0) throw new Error(r.out.trim().split("\n").pop() || "gh");
}
