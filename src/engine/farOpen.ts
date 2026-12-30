import { openExternal } from "../lib/native";

type Bridge = (host: string, port: number) => Promise<unknown>;
let bridge: Bridge | undefined;
export const bridgeCallbacks = (fn: Bridge) => void (bridge = fn);

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
export function callbackPort(url: string): number | undefined {
  try {
    const back = new URL(new URL(url).searchParams.get("redirect_uri") ?? "");
    return LOOPBACK.test(back.hostname) && back.port ? Number(back.port) : undefined;
  } catch {
    return undefined;
  }
}

export async function openFrom(host: string, url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  const port = callbackPort(url);
  if (port) await bridge?.(host, port).catch(() => {});
  await openExternal(url);
}
