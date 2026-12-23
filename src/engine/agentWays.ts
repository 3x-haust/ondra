import { engineInfo, fsRead } from "../lib/native";

export const WAYS_MAX = 24_000;

let dir: Promise<string> | undefined;
export const waysPath = () => (dir ??= engineInfo().then((i) => `${i.dataDir.replace(/\/$/, "")}/agent/AGENT.md`));

let last = "";
export const waysNow = () => last;

export function fitWays(text: string, most = WAYS_MAX): string {
  const all = text.trim();
  if (all.length <= most) return all;
  const kept: string[] = [];
  let left = most;
  for (const line of all.split("\n").reverse()) {
    if (line.length + 1 > left) break;
    kept.push(line);
    left -= line.length + 1;
  }
  return kept.reverse().join("\n").trim();
}

export async function readWays(): Promise<string> {
  const text = await fsRead(await waysPath()).then((f) => (f.binary ? "" : (f.text ?? "")), () => "");
  return (last = fitWays(text));
}
