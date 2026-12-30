import { remoteCmd } from "../lib/native";
import { askApp } from "../state/shelf";
import { t } from "../i18n";
import { hostName, onPeerKind } from "./hosts";

interface Open { got: Promise<number>; local?: number }

const WAIT = 15_000;
const LOGIN_WAIT = 5_000;
const LOGIN_OPEN = 15 * 60_000;
const open = new Map<string, Open>();
const asked = new Map<number, { ok: (local: number) => void; no: (e: Error) => void }>();
let seq = 0;

const keyOf = (host: string, port: number) => `${host}:${port}`;
const forget = (host: string) => {
  for (const k of open.keys()) if (k.startsWith(`${host}:`)) open.delete(k);
};
onPeerKind("@open", forget);
onPeerKind("@closed", forget);
onPeerKind("@forward-end", (host, d) => void open.delete(keyOf(host, Number(d.port))));
onPeerKind("@forward", (_host, d) => {
  const a = asked.get(Number(d.n));
  if (!a) return;
  asked.delete(Number(d.n));
  if (typeof d.local === "number") a.ok(d.local);
  else a.no(new Error(String(d.error ?? "closed")));
});

function listen(host: string, port: number, exact: boolean): Promise<number> {
  const n = ++seq;
  return new Promise<number>((ok, no) => {
    const timer = setTimeout(() => asked.delete(n) && no(new Error(t("{name}이(가) 답하지 않아요", { name: hostName(host) }))), WAIT);
    asked.set(n, { ok: (l) => (clearTimeout(timer), ok(l)), no: (e) => (clearTimeout(timer), no(e)) });
    void remoteCmd({ cmd: "forward", peer: host, port, exact, n }).catch((e) => (clearTimeout(timer), asked.delete(n), no(e instanceof Error ? e : new Error(String(e)))));
  });
}

export function forwardPort(host: string, port: number, exact = false, allowed = false): Promise<number> {
  const key = keyOf(host, port);
  const had = open.get(key);
  if (had && (!exact || had.local === port)) return had.got;
  const o: Open = { got: (allowed ? Promise.resolve() : askApp(host, "portOpen", [port])).then(() => listen(host, port, exact)) };
  open.set(key, o);
  o.got.then(
    (local) => (o.local = local),
    () => open.get(key) === o && open.delete(key),
  );
  return o.got;
}

export function closePort(host: string, port: number) {
  if (!open.delete(keyOf(host, port))) return;
  void remoteCmd({ cmd: "unforward", peer: host, port }).catch(() => {});
}

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/i;
function read(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

export function loopbackPort(url: string): number | undefined {
  const u = read(url);
  if (!u || !/^https?:$/.test(u.protocol) || !LOOPBACK.test(u.hostname)) return undefined;
  return Number(u.port) || (u.protocol === "https:" ? 443 : 80);
}

export async function throughHost(host: string | undefined, url: string): Promise<string> {
  const port = host ? loopbackPort(url) : undefined;
  if (!host || !port) return url;
  if ([...open].some(([k, o]) => k.startsWith(`${host}:`) && o.local === port)) return url;
  const local = await forwardPort(host, port);
  const u = new URL(url);
  const any = /^(0\.0\.0\.0|\[::\])$/.test(u.hostname);
  if (local === port && !any) return url;
  u.port = String(local);
  if (any) u.hostname = "localhost";
  return u.href;
}

export const forwardError = (e: unknown): string => {
  const s = e instanceof Error ? e.message : String(e);
  return /^unknown: app\./.test(s) ? t("그 기기의 Ondra를 업데이트해야 볼 수 있어요") : s;
};

export function loginPort(url: string): number | undefined {
  const u = read(url);
  if (!u) return undefined;
  for (const k of ["redirect_uri", "redirect_url", "callback", "callback_url"]) {
    const v = u.searchParams.get(k);
    const port = v ? loopbackPort(v) : undefined;
    if (port) return port;
  }
  return loopbackPort(url);
}

export async function forwardForLogin(host: string, url: string): Promise<(() => void) | undefined> {
  const port = loginPort(url);
  if (!port) return undefined;
  const had = open.get(keyOf(host, port))?.local === port;
  const done = forwardPort(host, port, true).then(
    () => {
      if (had) return () => {};
      const timer = setTimeout(() => closePort(host, port), LOGIN_OPEN);
      return () => (clearTimeout(timer), closePort(host, port));
    },
    () => undefined,
  );
  return Promise.race([done, new Promise<undefined>((ok) => setTimeout(() => ok(undefined), LOGIN_WAIT))]);
}
