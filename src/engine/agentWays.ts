import { engineInfo, fsRead } from "../lib/native";

export const WAYS_MAX = 4000;

let dir: Promise<string> | undefined;
export const waysPath = () => (dir ??= engineInfo().then((i) => `${i.dataDir.replace(/\/$/, "")}/agent/AGENT.md`));

let last = "";
export const waysNow = () => last;

export async function readWays(): Promise<string> {
  const text = await fsRead(await waysPath()).then((f) => (f.binary ? "" : (f.text ?? "")), () => "");
  return (last = text.trim().slice(0, WAYS_MAX));
}
