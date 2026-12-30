import {
  androidSdkGet, androidSdkStatus, browserHold, browserStreamPort, deviceBoot, deviceDelete, deviceInput, deviceInputWarm, deviceKey, deviceKeyboard, deviceLandscape, deviceRecord, deviceRecording, deviceRelease,
  deviceRotate, deviceScreenshot, deviceShot, deviceShutdown, deviceStream, deviceStreamPoke, deviceStreamStop, deviceTouch, farPiece, inBrowserShare, remoteCmd, revealPath, type Device, type DeviceAction,
} from "../../lib/native";
import { toBase64 } from "../../lib/base64";
import { deviceSpace, ownDevices, refreshDevices, runningUser, setDeviceSpace, type FarDevices } from "../../state/devices";
import { ownSpaces, state } from "../../state/store";
import type { SpaceId } from "../../state/types";
import { deviceShown } from "../farPart";
import { onAppClosed, onAppMsg, type AppCall, type AppPeer } from "../farApp";

const bad = () => new Error("bad request");
const jobOf = (id: unknown) => {
  const job = state.tasks.find((x) => x.id === id);
  if (!job) throw new Error("그 작업은 쓸 수 없어요");
  return job;
};
const allow = (p: AppPeer, port: number) => remoteCmd({ cmd: "allow", conn: p.conn, port });

const holds = new Map<number, Map<string, string>>();
const letGo = (conn: number, id: string) => {
  const space = holds.get(conn)?.get(id);
  holds.get(conn)?.delete(id);
  if (space !== undefined && ![...holds.values()].some((m) => m.has(id))) return browserHold(id, space, false);
  return Promise.resolve(false);
};

const deviceOf = async (id: unknown): Promise<Device> => {
  const find = () => ownDevices().find((d) => d.id === id);
  if (!find()) await refreshDevices();
  const d = find();
  if (!d) throw bad();
  return d;
};

const MOST = 2;
const PIECE = 512 << 10;
const THUMB = 640;
interface Live { p: AppPeer; id: number; device: Device; token?: number; out: number; next?: ArrayBuffer; over?: boolean }
const lives = new Map<string, Live>();
const liveKey = (conn: number, id: number) => `${conn}:${id}`;
const ship = (l: Live, buf: ArrayBuffer) => {
  l.out++;
  l.p.send({ t: "dev-frame", id: l.id, data: toBase64(buf) });
};
const finish = (l: Live) => {
  if (lives.get(liveKey(l.p.conn, l.id)) === l) lives.delete(liveKey(l.p.conn, l.id));
  l.p.send({ t: "dev-frame", id: l.id, data: "" });
};
function stopLive(conn: number, id: number) {
  const l = lives.get(liveKey(conn, id));
  if (!l) return;
  lives.delete(liveKey(conn, id));
  l.over = true;
  if (l.token != null) void deviceStreamStop(l.token);
}
onAppMsg("app-dev-ack", (p, m) => {
  const l = lives.get(liveKey(p.conn, Number(m.id)));
  if (!l) return;
  l.out = Math.max(0, l.out - 1);
  const next = l.next;
  l.next = undefined;
  if (next) ship(l, next);
});
onAppClosed((conn) => {
  for (const l of [...lives.values()]) {
    if (l.p.conn !== conn) continue;
    stopLive(conn, l.id);
    if (l.device.platform === "ios") void deviceRelease(l.device).catch(() => {});
  }
  for (const id of [...(holds.get(conn)?.keys() ?? [])]) void letGo(conn, id).catch(() => {});
  holds.delete(conn);
});

async function startLive(p: AppPeer, id: number, device: Device, o: { max: number; fps: number }): Promise<boolean> {
  const l: Live = { p, id, device, out: 0 };
  stopLive(p.conn, id);
  lives.set(liveKey(p.conn, id), l);
  const token = await deviceStream(device, { max: Math.min(2400, Number(o?.max) || 1200), fps: Math.min(30, Number(o?.fps) || 10) }, (buf) => {
    if (l.over) return;
    if (!buf.byteLength) return finish(l);
    if (l.out >= MOST) l.next = buf;
    else ship(l, buf);
  }).catch((e) => {
    stopLive(p.conn, id);
    throw e;
  });
  if (token == null) {
    stopLive(p.conn, id);
    return false;
  }
  l.token = token;
  if (l.over) void deviceStreamStop(token);
  return true;
}

async function small(path: string): Promise<string> {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let at = 0; ; ) {
    const r = await farPiece(path, at, PIECE);
    const piece = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0));
    if (piece.length) parts.push(piece);
    at += piece.length;
    if (!piece.length || at >= r.size) break;
  }
  const img = await createImageBitmap(new Blob(parts));
  const k = Math.min(1, THUMB / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * k));
  canvas.height = Math.max(1, Math.round(img.height * k));
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return canvas.toDataURL("image/jpeg", 0.8);
}

const saved = new Set<string>();
const kept = (path: string) => {
  if (path) saved.add(path);
  return path;
};
const DEVICE: Record<string, (d: Device, ...a: never[]) => unknown> = {
  boot: deviceBoot,
  shutdown: deviceShutdown,
  delete: deviceDelete,
  shot: async (d: Device) => small(await deviceShot(d)),
  input: (d: Device, action: DeviceAction, o?: Parameters<typeof deviceInput>[2]) => deviceInput(d, action, o ?? {}),
  touch: (d: Device, phase: "down" | "move" | "up", x: number, y: number) => deviceTouch(d, phase, Number(x), Number(y)),
  key: (d: Device, k: { key: string; code: string; shift: boolean }) => deviceKey(d, k),
  keyboard: deviceKeyboard,
  rotate: deviceRotate,
  landscape: deviceLandscape,
  warm: deviceInputWarm,
  release: deviceRelease,
  screenshot: async (d: Device, space?: string) => kept(await deviceScreenshot(d, space ?? "")),
  record: async (d: Device, space?: string) => kept(await deviceRecord(d, space ?? "")),
  space: (d: Device, space: SpaceId | null) => {
    if (space !== null && !ownSpaces().some((s) => s.id === space)) throw bad();
    setDeviceSpace(d, space ?? undefined);
  },
};

export const screenCalls: Record<string, AppCall> = {
  portOpen: async (p, port: number) => {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw bad();
    await allow(p, port);
    return true;
  },
  browserPort: async (p, id: string) => {
    const job = jobOf(id);
    const port = await browserStreamPort(job.id, job.space);
    if (port) await allow(p, port);
    return port;
  },
  browserHold: async (p, id: string, on: boolean) => {
    if (on !== true) return letGo(p.conn, id);
    const job = jobOf(id);
    const mine = holds.get(p.conn) ?? new Map<string, string>();
    holds.set(p.conn, mine.set(job.id, job.space));
    return browserHold(job.id, job.space, true);
  },
  browserShare: (_p, id: string, url: string | null) => inBrowserShare(jobOf(id).space, typeof url === "string" ? url : undefined),
  devices: async (p): Promise<FarDevices> => {
    await refreshDevices();
    const list = ownDevices().filter((d) => deviceShown(p.part?.spaces, d)).map((d) => ({ ...d }));
    const pairs = (f: (d: Device) => string | undefined) => Object.fromEntries(list.flatMap((d) => (f(d) ? [[d.id, f(d)!]] : [])));
    return { list, spaces: pairs(deviceSpace), used: pairs((d) => runningUser(d)?.id) };
  },
  device: async (_p, op: string, id: string, ...args: unknown[]) => {
    if (!Object.prototype.hasOwnProperty.call(DEVICE, op)) throw bad();
    return (DEVICE[op] as (d: Device, ...a: unknown[]) => unknown)(await deviceOf(id), ...args);
  },
  deviceRecording: () => deviceRecording(),
  deviceStream: async (p, id: number, device: string, o: { max: number; fps: number }) => startLive(p, Number(id), await deviceOf(device), o),
  deviceStreamStop: (p, id: number) => stopLive(p.conn, Number(id)),
  deviceStreamPoke: (p, id: number) => {
    const token = lives.get(liveKey(p.conn, Number(id)))?.token;
    return token == null ? undefined : deviceStreamPoke(token);
  },
  deviceReveal: (_p, path: string) => {
    if (!saved.has(path)) throw bad();
    return revealPath(path);
  },
  androidSdk: (_p, full: boolean) => androidSdkStatus(full === true),
  androidSdkGet: (_p, what: "adb" | "emulator") => {
    if (what !== "adb" && what !== "emulator") throw bad();
    return androidSdkGet(what);
  },
};
