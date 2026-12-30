import * as native from "../lib/native";
import type { AndroidSdk, Device, DeviceAction } from "../lib/native";
import { fromBase64 } from "../lib/base64";
import { hostSpaceId, mirror } from "../state/mirror";
import { lookDevices, onLookFar, putFarDevices, setDeviceSpace, type FarDevices } from "../state/devices";
import { askApp } from "../state/shelf";
import type { SpaceId } from "../state/types";
import { t } from "../i18n";
import { hostName, onPeerKind, tellHost } from "./hosts";

const LONG = 180_000;
const MAX_FAR = 1400;
const FPS_FAR = 20;
const looks = new Map<string, Promise<void>>();
onLookFar((host) => {
  const busy = looks.get(host);
  if (busy) return busy;
  const look = askApp<FarDevices>(host, "devices", [])
    .then((r) => putFarDevices(host, r))
    .catch(() => {})
    .finally(() => looks.delete(host));
  looks.set(host, look);
  return look;
});

const ask = <T>(d: Device, op: string, args: unknown[] = [], wait?: number) => askApp<T>(d.host!, "device", [op, d.id, ...args], wait);
export const deviceAway = (d: Device) => !!d.host && mirror.hosts[d.host]?.status !== "ok";

export const deviceBoot = (d: Device) => (d.host ? ask<void>(d, "boot", [], LONG) : native.deviceBoot(d));
export const deviceShutdown = (d: Device) => (d.host ? ask<void>(d, "shutdown", [], LONG) : native.deviceShutdown(d));
export const deviceDelete = (d: Device) => (d.host ? ask<void>(d, "delete", [], LONG) : native.deviceDelete(d));
export const deviceShotSrc = async (d: Device): Promise<string> => {
  if (d.host) return ask<string>(d, "shot");
  const p = await native.deviceShot(d);
  return p && `${native.fileSrc(p)}?v=${Date.now()}`;
};
export const deviceInput = (d: Device, action: DeviceAction, o: Parameters<typeof native.deviceInput>[2] = {}) => (d.host ? ask<void>(d, "input", [action, o]) : native.deviceInput(d, action, o));
export const deviceTouch = (d: Device, phase: "down" | "move" | "up", x: number, y: number) => (d.host ? ask<void>(d, "touch", [phase, x, y]) : native.deviceTouch(d, phase, x, y));
export const deviceKey = (d: Device, k: { key: string; code: string; shift: boolean }) => (d.host ? ask<void>(d, "key", [k]) : native.deviceKey(d, k));
export const deviceKeyboard = (d: Device) => (d.host ? ask<boolean>(d, "keyboard") : native.deviceKeyboard(d));
export const deviceRotate = (d: Device) => (d.host ? ask<boolean>(d, "rotate") : native.deviceRotate(d));
export const deviceLandscape = (d: Device) => (d.host ? ask<boolean>(d, "landscape").catch(() => false) : native.deviceLandscape(d));
export const deviceInputWarm = (d: Device) => (d.host ? ask<void>(d, "warm") : native.deviceInputWarm(d));
export const deviceRelease = (d: Device) => (d.host ? ask<void>(d, "release").catch(() => {}) : native.deviceRelease(d));
export const deviceScreenshot = (d: Device, space = "") => (d.host ? ask<string>(d, "screenshot", [space], LONG) : native.deviceScreenshot(d, space));
export const deviceRecord = (d: Device, space = "") => (d.host ? ask<string>(d, "record", [space], LONG) : native.deviceRecord(d, space));
export const deviceRecording = async (d: Device): Promise<string[]> =>
  d.host ? (await askApp<string[]>(d.host, "deviceRecording", []).catch(() => [])).map((id) => hostSpaceId(d.host!, id)) : native.deviceRecording();
export const revealShot = (d: Device, path: string) => (d.host ? askApp<void>(d.host, "deviceReveal", [path]) : native.revealPath(path));
export const savedAt = (d: Device, here: string, there: string) => (d.host ? t(there, { name: hostName(d.host) }) : t(here));

export const placeDevice = (d: Device, space: SpaceId | undefined) => {
  if (!d.host) return Promise.resolve(setDeviceSpace(d, space));
  return ask<void>(d, "space", [space ?? null]).then(lookDevices);
};

const frames = new Map<number, { host: string; hear: (buf: ArrayBuffer) => void }>();
let seq = 0;
onPeerKind("dev-frame", (host, m) => {
  const id = Number(m.id);
  const f = frames.get(id);
  if (!f || f.host !== host) return;
  if (!m.data) {
    frames.delete(id);
    return f.hear(new ArrayBuffer(0));
  }
  f.hear(fromBase64(String(m.data)));
  tellHost(host, { t: "app-dev-ack", id });
});
onPeerKind("@closed", (host) => {
  for (const [id, f] of [...frames]) if (f.host === host) (frames.delete(id), f.hear(new ArrayBuffer(0)));
});

export async function deviceStream(d: Device, o: { max: number; fps: number }, hear: (buf: ArrayBuffer) => void): Promise<number | null> {
  if (!d.host) return native.deviceStream(d, o, hear);
  const id = ++seq;
  frames.set(id, { host: d.host, hear });
  const on = await askApp<boolean>(d.host, "deviceStream", [id, d.id, { max: Math.min(MAX_FAR, o.max), fps: Math.min(FPS_FAR, o.fps) }], LONG).catch(() => false);
  if (on) return id;
  frames.delete(id);
  return null;
}
export const deviceStreamStop = (d: Device, token: number) => {
  if (!d.host) return native.deviceStreamStop(token);
  frames.delete(token);
  return askApp<void>(d.host, "deviceStreamStop", [token]).catch(() => {});
};
export const deviceStreamPoke = (d: Device, token: number) => (d.host ? askApp<void>(d.host, "deviceStreamPoke", [token]).catch(() => {}) : native.deviceStreamPoke(token));

export const androidSdkStatus = (host: string | undefined, full = false) => (host ? askApp<AndroidSdk>(host, "androidSdk", [full]) : native.androidSdkStatus(full));
export const androidSdkGet = (host: string | undefined, what: "adb" | "emulator") => (host ? askApp<void>(host, "androidSdkGet", [what]) : native.androidSdkGet(what));
export const onAndroidSdk = (host: string | undefined, hear: (s: AndroidSdk) => void): Promise<() => void> => {
  if (!host) return native.onAndroidSdk(hear);
  const timer = setInterval(() => void androidSdkStatus(host).then(hear, () => {}), 2_000);
  return Promise.resolve(() => clearInterval(timer));
};
