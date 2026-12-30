import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Device } from "../lib/native";
import type { Task } from "../state/types";

const H = "d".repeat(64);
const list: Device[] = [
  { id: "PHONE", name: "iPhone 17 Pro", platform: "ios", kind: "simulator", runtime: "iOS 26.3", booted: true },
  { id: "pixel", name: "pixel", platform: "android", kind: "emulator", runtime: "", booted: false },
];
const n = vi.hoisted(() => ({
  remoteCmd: vi.fn(),
  devicesList: vi.fn(),
  deviceBoot: vi.fn(async () => {}),
  deviceTouch: vi.fn(async () => {}),
  deviceRelease: vi.fn(async () => {}),
  deviceScreenshot: vi.fn(async () => "/Users/b/Desktop/shot.png"),
  revealPath: vi.fn(async () => {}),
  deviceStream: vi.fn(),
  deviceStreamStop: vi.fn(async () => {}),
  browserStreamPort: vi.fn(async (): Promise<number | null> => 9300),
  browserHold: vi.fn(async (_id: string, _space: string | undefined, on: boolean) => on),
  inBrowserShare: vi.fn(async () => {}),
}));
vi.mock("../lib/native", async (orig) => ({ ...(await orig<object>()), ...n }));

import { appCall, appClosed, appMsg, type AppPeer } from "./farApp";
import { deviceBoot, deviceScreenshot, deviceStream, deviceStreamStop, deviceTouch, placeDevice, revealShot } from "./deviceOps";
import { farBrowserHold, farStreamPort } from "./farBrowser";
import { onPeer } from "./hosts";
import { setMirror } from "../state/mirror";
import { devices, deviceSpace, lookDevices, usedBy } from "../state/devices";
import { askApp } from "../state/shelf";
import { freshState, setState, state } from "../state/store";

const job = (id: string, extra: Partial<Task> = {}): Task => ({
  id, space: "home", topic: "", title: id, ask: "", cwd: "/", status: "running",
  priority: 2, weight: "light", accountId: "default", createdAt: 1, now: "", plan: [], legs: [], entries: [], shells: [], inbox: [],
  ...extra,
});
const wire = <T,>(x: T): T => JSON.parse(JSON.stringify(x ?? null));
const peer: AppPeer = { conn: 7, device: "me", send: (data) => onPeer({ ev: "peer-msg", peer: H, data: wire(data) }) };
const cmds = (cmd: string) => n.remoteCmd.mock.calls.map(([c]) => c as Record<string, unknown>).filter((c) => c.cmd === cmd);
let push: (buf: ArrayBuffer) => void = () => {};

beforeEach(async () => {
  appClosed(7);
  vi.clearAllMocks();
  n.devicesList.mockResolvedValue(list);
  n.deviceStream.mockImplementation(async (_d, _o, f) => ((push = f), 41));
  n.remoteCmd.mockImplementation(async (c: Record<string, unknown>) => {
    if (c.cmd === "forward") return void queueMicrotask(() => onPeer({ ev: "forward", peer: H, port: c.port, n: c.n, local: 50_000 }));
    if (c.cmd !== "peer-send") return;
    const d = wire(c.data) as { t: string; seq: number; fn: string; args: unknown[] };
    if (d.t.startsWith("app-")) return appMsg(peer, d as never);
    if (d.t !== "call") return;
    void appCall(peer, d.fn.slice(4), d.args).then(
      (value) => onPeer({ ev: "peer-msg", peer: H, data: wire({ t: "ret", seq: d.seq, value: value ?? null }) }),
      (e) => onPeer({ ev: "peer-msg", peer: H, data: { t: "ret", seq: d.seq, error: e.message } }),
    );
  });
  setState(reconcile(freshState()));
  setState("settings", "hosts", [{ id: H, name: "맥북프로" }]);
  setState("spaces", [
    { id: "home", label: "개인", folder: "~", rules: "" },
    { id: "work", label: "회사", folder: "~", rules: "" },
    { id: `h:${H}:home`, label: "개인", folder: "~", rules: "", host: H },
    { id: `h:${H}:work`, label: "회사", folder: "~", rules: "", host: H },
  ]);
  setState("tasks", [job("tjob")]);
  setMirror("hosts", H, { status: "ok", projects: [], tasks: [] });
  onPeer({ ev: "peer", peer: H, state: "ok" });
  setState("space", `h:${H}:home`);
  await lookDevices();
});

describe("a connected device's own phones and simulators", () => {
  it("are listed in its workspaces and moved between them there", async () => {
    expect(devices().map((d) => [d.id, d.host])).toEqual([[`h:${H}:PHONE`, H], [`h:${H}:pixel`, H]]);
    await placeDevice(devices()[1], `h:${H}:work`);
    expect(state.spaces.find((s) => s.id === "work")?.devices).toEqual(["pixel"]);
    expect(devices().map((d) => d.name)).toEqual(["iPhone 17 Pro"]);
    setState("space", `h:${H}:work`);
    expect(deviceSpace(devices().find((d) => d.name === "pixel")!)).toBe(`h:${H}:work`);
    expect(usedBy(devices()[0])).toBeUndefined();
  });

  it("are booted, touched and captured there under their own ids", async () => {
    const [phone, pixel] = devices();
    await deviceBoot(pixel);
    expect(n.deviceBoot).toHaveBeenCalledWith(expect.objectContaining({ id: "pixel" }));
    await deviceTouch(phone, "down", 0.5, 0.25);
    expect(n.deviceTouch).toHaveBeenCalledWith(expect.objectContaining({ id: "PHONE" }), "down", 0.5, 0.25);
    await expect(revealShot(phone, "/etc/passwd")).rejects.toThrow("bad request");
    await revealShot(phone, await deviceScreenshot(phone, "개인"));
    expect(n.revealPath).toHaveBeenCalledWith("/Users/b/Desktop/shot.png");
    await expect(askApp(H, "device", ["toString", "PHONE"])).rejects.toThrow("bad request");
    await expect(askApp(H, "device", ["boot", "nope"])).rejects.toThrow("bad request");
  });

  it("show their live screen, skipping frames this side has not taken yet", async () => {
    const seen: string[] = [];
    const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
    const buf = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
    const token = await deviceStream(devices()[0], { max: 2400, fps: 30 }, (b) => seen.push(text(b)));
    expect(n.deviceStream.mock.calls[0][1]).toEqual({ max: 1400, fps: 20 });
    for (const f of ["a", "b"]) push(buf(f));
    expect(seen).toEqual(["a", "b"]);
    const slow = n.remoteCmd.getMockImplementation()!;
    const held: Record<string, unknown>[] = [];
    n.remoteCmd.mockImplementation(async (c) => void held.push(c));
    for (const f of ["c", "d", "e", "f"]) push(buf(f));
    expect(seen).toEqual(["a", "b", "c", "d"]);
    n.remoteCmd.mockImplementation(slow);
    for (const c of held) await slow(c);
    expect(seen).toEqual(["a", "b", "c", "d", "f"]);
    await deviceStreamStop(devices()[0], token!);
    expect(n.deviceStreamStop).toHaveBeenCalledWith(41);
  });

  it("stop streaming when the connection goes", async () => {
    const seen: number[] = [];
    await deviceStream(devices()[0], { max: 800, fps: 10 }, (b) => seen.push(b.byteLength));
    appClosed(7);
    expect(n.deviceStreamStop).toHaveBeenCalledWith(41);
    expect(n.deviceRelease).toHaveBeenCalledWith(expect.objectContaining({ id: "PHONE" }));
    onPeer({ ev: "peer", peer: H, state: "closed" });
    expect(seen).toEqual([0]);
  });
});

describe("the browser of a job on a connected device", () => {
  it("is reached through a port that device allows for this connection only", async () => {
    expect(await farStreamPort(H, "tjob")).toBe(50_000);
    expect(cmds("allow")).toEqual([{ cmd: "allow", conn: 7, port: 9300 }]);
    expect(n.browserStreamPort).toHaveBeenCalledWith("tjob", "home");
    expect(await farStreamPort(H, "nope")).toBeNull();
    n.browserStreamPort.mockResolvedValueOnce(null);
    expect(await farStreamPort(H, "tjob")).toBeNull();
    for (const port of [0, 65_536, 1.5, "80"]) await expect(askApp(H, "portOpen", [port])).rejects.toThrow("bad request");
  });

  it("is held for the user there and given back when the connection goes", async () => {
    expect(await farBrowserHold(H, "tjob", true)).toBe(true);
    expect(n.browserHold).toHaveBeenLastCalledWith("tjob", "home", true);
    await farBrowserHold(H, "tjob", false);
    expect(n.browserHold).toHaveBeenLastCalledWith("tjob", "home", false);
    await farBrowserHold(H, "tjob", true);
    appClosed(7);
    expect(n.browserHold).toHaveBeenLastCalledWith("tjob", "home", false);
    expect(n.browserHold).toHaveBeenCalledTimes(4);
  });
});
