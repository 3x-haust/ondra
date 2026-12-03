import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComputerHostSession } from "../../extensions/lib/computer-host";
import { cameOver, CuaHostHelper, deniedApp, mapPoint, McpStdioClient, windowsKeys, windowTree } from "../../extensions/lib/computer-windows";
import { WindowsConsentGate, type LocalVerifier } from "../../extensions/lib/windows-consent";

const FAKE = fileURLToPath(new URL("../fixtures/fake-cua-driver.mjs", import.meta.url));

/** A session over the fake driver process, with a gate whose verifier says `verdict`. */
function rig(env: Record<string, string> = {}, verdict: "verified" | "denied" = "verified") {
  const log = join(mkdtempSync(join(tmpdir(), "fake-cua-")), "calls.jsonl");
  writeFileSync(log, "");
  const verify = vi.fn<LocalVerifier>(async () => ({ verdict }));
  const gate = new WindowsConsentGate(verify);
  gate.setSession("job:s");
  const clients: McpStdioClient[] = [];
  const helper = new CuaHostHelper({
    gate, driver: async () => "cua-driver.exe", sleep: async () => undefined,
    connect: async () => {
      const c = new McpStdioClient(process.execPath, [FAKE], { ...process.env, FAKE_CUA_LOG: log, ...env });
      clients.push(c);
      await c.start();
      return c;
    },
  });
  const session = new ComputerHostSession(helper);
  const calls = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { name: string; args: Record<string, unknown> });
  return { gate, verify, helper, session, calls, stop: () => { for (const c of clients) c.stop(); } };
}

let cleanup: (() => void)[] = [];
afterEach(() => { for (const c of cleanup) c(); cleanup = []; });
const open = (env?: Record<string, string>, verdict?: "verified" | "denied") => { const r = rig(env, verdict); cleanup.push(r.stop); return r; };

describe("cua-driver adapter (fake driver process)", () => {
  it("asks the person at the PC before launching, then reads the window as a stable tree", async () => {
    const r = open();
    const started = await r.session.start("Notepad");
    expect(r.verify).toHaveBeenCalledTimes(1);
    expect(r.verify.mock.calls[0][0]).toContain("Notepad");
    expect(started.pid).toBe(4242);
    const text = (started.observation as { text: string }).text;
    expect(text).toContain('button "Save"');
    expect(text).toContain('textfield "PIN" password');
    expect(text).toContain('"Ln 1, Col 1"');
    const names = r.calls().map((c) => c.name);
    expect(names.indexOf("launch_app")).toBeGreaterThan(-1);
    // nothing touched the desktop before the approval: the driver did not even exist yet
    expect(r.calls()[0].name).toBe("list_windows");
  });

  it("starts nothing when the person at the PC does not approve", async () => {
    const r = open({}, "denied");
    await expect(r.session.start("Notepad")).rejects.toThrow(/APPROVAL_DENIED/);
    expect(r.calls()).toEqual([]);
  });

  it("refuses shells and system tools before asking, and an app the driver reports as one", async () => {
    const r = open();
    await expect(r.session.start("powershell.exe")).rejects.toThrow(/APP_DENIED/);
    expect(r.verify).not.toHaveBeenCalled();
    const s = open({ FAKE_CUA_NAME: "Windows PowerShell" });
    await expect(s.session.start("Sneaky")).rejects.toThrow(/APP_DENIED/);
  });

  it("clicks and sets values by element token, always in the background, and keeps a field's ref while its text changes", async () => {
    const r = open();
    await r.session.start("Notepad");
    const first = await r.session.observe(true);
    const field = /\[(\d+)\] textfield$/m.exec(first.text)![1];
    const save = /\[(\d+)\] button "Save"/.exec(first.text)![1];
    const acted = await r.session.act({ kind: "set-value", ref: Number(field), value: "hello" });
    expect((acted.observation as { text: string }).text).toBe(`~ [${field}] textfield = "hello"`);
    expect((acted.action as { via?: string }).via).toBe("accessibility");
    await r.session.act({ kind: "click", ref: Number(save) });
    const calls = r.calls();
    const set = calls.find((c) => c.name === "set_value")!;
    expect(set.args).toMatchObject({ value: "hello", delivery_mode: "background" });
    expect(set.args.element_token).toMatch(/^s\d{8}:1$/);
    const click = calls.find((c) => c.name === "click")!;
    expect(click.args).toMatchObject({ delivery_mode: "background" });
    expect(click.args.element_token).toMatch(/^s\d{8}:2$/);
    expect(calls.every((c) => c.args.delivery_mode === undefined || c.args.delivery_mode === "background")).toBe(true);
  });

  it("maps cmd to ctrl and Mac key names to Windows ones", async () => {
    const r = open();
    await r.session.start("Notepad");
    await r.session.act({ kind: "press", key: "s", modifiers: ["cmd"] });
    await r.session.act({ kind: "press", key: "delete" });
    const calls = r.calls();
    expect(calls.find((c) => c.name === "hotkey")!.args.keys).toEqual(["ctrl", "s"]);
    expect(calls.find((c) => c.name === "press_key")!.args.key).toBe("backspace");
  });

  it("never types into a password field", async () => {
    const r = open();
    await r.session.start("Notepad");
    const s = await r.session.observe(true);
    const pin = /\[(\d+)\] textfield "PIN"/.exec(s.text)![1];
    await expect(r.session.act({ kind: "type", ref: Number(pin), text: "1234" })).rejects.toThrow(/SECURE_FIELD/);
    await expect(r.session.act({ kind: "set-value", ref: Number(pin), value: "1234" })).rejects.toThrow(/SECURE_FIELD/);
    await expect(r.session.act({ kind: "type", text: "1234" })).rejects.toThrow(/SECURE_FIELD/);
    await expect(r.session.act({ kind: "fill-secret", ref: Number(pin), secret: "PIN" })).rejects.toThrow(/Windows/);
    expect(r.calls().some((c) => ["type_text", "set_value"].includes(c.name))).toBe(false);
  });

  it("scales a point from a downscaled look into the picture taken just before the click", async () => {
    // the model saw 640×480; the window's picture now comes at 1280×960
    const r = open({ FAKE_CUA_SHOTS: "640x480,1280x960" });
    await r.session.start("Notepad");
    const img = await r.session.look();
    expect([img.width, img.height]).toEqual([640, 480]);
    await r.session.act({ kind: "click-at", x: 100, y: 50 });
    const click = r.calls().filter((c) => c.name === "click").pop()!;
    expect(click.args).toMatchObject({ x: 201, y: 101, capture_id: "cap2", window_id: 101, delivery_mode: "background" });
  });

  it("refuses a point when the picture changed shape, and before any look", async () => {
    const r = open({ FAKE_CUA_SHOTS: "640x480,640x300" });
    await r.session.start("Notepad");
    await expect(r.session.act({ kind: "click-at", x: 1, y: 1 })).rejects.toThrow(/look first/);
    await r.session.look();
    await expect(r.session.act({ kind: "click-at", x: 1, y: 1 })).rejects.toThrow(/changed shape/);
    expect(r.calls().some((c) => c.name === "click")).toBe(false);
  });

  it("reports a refusal to work in the background instead of bringing the app forward", async () => {
    const r = open({ FAKE_CUA_REFUSE: "click" });
    await r.session.start("Notepad");
    const s = await r.session.observe(true);
    const save = /\[(\d+)\] button "Save"/.exec(s.text)![1];
    await expect(r.session.act({ kind: "click", ref: Number(save) })).rejects.toThrow(/FOREGROUND_REQUIRED/);
    expect(r.calls().filter((c) => c.name === "click").length).toBe(1);
  });

  it("refuses an action the driver does not offer", async () => {
    const r = open({ FAKE_CUA_TOOLS: "launch_app,list_windows,get_window_state,click" });
    await r.session.start("Notepad");
    await expect(r.session.act({ kind: "menu", path: ["File", "Save"] })).rejects.toThrow(/no invoke_menu/);
  });

  it("stops acting once the approval is gone, and stop takes it back", async () => {
    const r = open();
    await r.session.start("Notepad");
    r.gate.revoke("Notepad");
    await expect(r.session.observe(false)).rejects.toThrow(/APPROVAL_REQUIRED/);
    const s = open();
    await s.session.start("Notepad");
    expect(s.gate.has("Notepad")).toBe(true);
    await s.session.stop();
    expect(s.gate.has("Notepad")).toBe(false);
    expect(s.calls().some((c) => c.name === "end_session")).toBe(true);
  });

  it("says when the app's window came over the user's", async () => {
    const r = open({ FAKE_CUA_RAISE: "1" });
    await r.session.start("Notepad");
    expect(r.helper.launchNote).toMatch(/over the user's window/);
    const s = open();
    await s.session.start("Notepad");
    expect(s.helper.launchNote).toBeUndefined();
  });
});

describe("pure rules", () => {
  it("maps points: exact, inset by the window frame, evenly shrunk, else refused", () => {
    expect(mapPoint({ x: 10, y: 20 }, { width: 800, height: 600 }, { width: 800, height: 600 })).toEqual({ x: 10, y: 20 });
    expect(mapPoint({ x: 10, y: 20 }, { width: 798, height: 598 }, { width: 800, height: 600 })).toEqual({ x: 11, y: 21 });
    expect(mapPoint({ x: 10, y: 20 }, { width: 800, height: 600 }, { width: 798, height: 598 })).toEqual({ x: 9, y: 19 });
    // 1920×1020 window delivered at 1280×680, seen at 1280: unchanged; seen at 640×340: scaled at the pixel's centre
    expect(mapPoint({ x: 0, y: 0 }, { width: 640, height: 340 }, { width: 1280, height: 680 })).toEqual({ x: 1, y: 1 });
    expect(mapPoint({ x: 639, y: 339 }, { width: 640, height: 340 }, { width: 1280, height: 680 })).toEqual({ x: 1279, y: 679 });
    expect(mapPoint({ x: 100, y: 100 }, { width: 1568, height: 832 }, { width: 1280, height: 679 })).toEqual({ x: 82, y: 82 });
    expect(() => mapPoint({ x: 1, y: 1 }, { width: 800, height: 600 }, { width: 800, height: 500 })).toThrow(/changed shape/);
    expect(() => mapPoint({ x: 800, y: 1 }, { width: 800, height: 600 }, { width: 800, height: 600 })).toThrow(/outside/);
    expect(() => mapPoint({ x: 1.5, y: 1 }, { width: 800, height: 600 }, { width: 800, height: 600 })).toThrow(/outside/);
  });

  it("maps cmd to ctrl, drops duplicates and refuses unknown keys", () => {
    expect(windowsKeys("s", ["cmd"])).toEqual({ key: "s", modifiers: ["ctrl"] });
    expect(windowsKeys("Z", ["shift", "cmd", "ctrl"])).toEqual({ key: "z", modifiers: ["ctrl", "shift"] });
    expect(windowsKeys("forwarddelete")).toEqual({ key: "delete", modifiers: [] });
    expect(windowsKeys("leftarrow")).toEqual({ key: "left", modifiers: [] });
    expect(windowsKeys("f12")).toEqual({ key: "f12", modifiers: [] });
    expect(() => windowsKeys("s", ["win"])).toThrow(/modifier/);
    expect(() => windowsKeys("launchpad")).toThrow(/Unknown key/);
  });

  it("refuses shells, system tools, password managers, uninstallers and Ondra by any of their names", () => {
    for (const app of ["cmd", "CMD.EXE", "pwsh", "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", "Windows Terminal",
      "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", "regedit", "Task Manager", "1Password", "Bitwarden", "KeePassXC", "unins000.exe",
      "C:\\Program Files\\Foo\\Uninstall Foo.exe", "Ondra", "explorer.exe", "python", "setup.bat", "windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel"]) {
      expect(deniedApp(app), app).toBeDefined();
    }
    for (const app of ["Notepad", "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App", "C:\\Program Files\\LibreOffice\\program\\soffice.exe", "KakaoTalk", "Excel"]) {
      expect(deniedApp(app), app).toBeUndefined();
    }
  });

  it("builds a tree in reading order from rows and display-only text", () => {
    const { node, targets } = windowTree({ windowId: 5, pid: 9, title: "T" }, {
      elements: [
        { element_index: 2, role: "Button", label: "OK", actions: ["invoke"], element_token: "s00000001:2", frame: { x: 10, y: 50, w: 10, h: 10 } },
        { element_index: 1, role: "CheckBox", label: "Remember", selected: true, actions: ["toggle"], element_token: "s00000001:1", frame: { x: 10, y: 10, w: 10, h: 10 } },
      ],
      observations: [{ role: "Text", label: "Hello", frame: { x: 10, y: 30, w: 10, h: 10 } }],
    });
    expect(node.children!.map((c) => c.role)).toEqual(["AXCheckBox", "AXStaticText", "AXButton"]);
    expect(node.children![0].value).toBe("1");
    expect([...targets.values()].map((t) => t.token).sort()).toEqual(["s00000001:1", "s00000001:2"]);
  });

  it("tells when a launched window sits above the user's front window", () => {
    const before = [{ windowId: 7, z: 9, onScreen: true, minimized: false }];
    expect(cameOver(before, [{ windowId: 7, z: 9 }, { windowId: 1, z: 10 }], new Set([1]))).toBe(true);
    expect(cameOver(before, [{ windowId: 7, z: 9 }, { windowId: 1, z: 3 }], new Set([1]))).toBe(false);
    expect(cameOver([], [{ windowId: 1, z: 3 }], new Set([1]))).toBe(false);
  });
});
