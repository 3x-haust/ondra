// The computer tool on Windows: an app is opened to the agent only by the person at that PC.
// Windows Hello is faked here (no Windows machine in these tests); the driver is the fake
// cua-driver process in tests/fixtures.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ hello: vi.fn(), log: "" }));

vi.mock("../../extensions/lib/windows-consent", async (original) => ({
  ...(await original<typeof import("../../extensions/lib/windows-consent")>()),
  windowsHello: (...a: unknown[]) => fake.hello(...a),
}));
vi.mock("../../extensions/lib/cua-driver-install", async (original) => ({
  ...(await original<typeof import("../../extensions/lib/cua-driver-install")>()),
  ensureCuaDriver: async () => "C:\\Users\\me\\AppData\\Local\\dev.3xhaust.ondra\\components\\cua-driver\\0.73.0\\cua-driver.exe",
}));
vi.mock("../../extensions/lib/computer-windows", async (original) => {
  const m = await original<typeof import("../../extensions/lib/computer-windows")>();
  const script = fileURLToPath(new URL("../fixtures/fake-cua-driver.mjs", import.meta.url));
  class WithFakeDriver extends m.CuaHostHelper {
    constructor(o: ConstructorParameters<typeof m.CuaHostHelper>[0]) {
      super({ ...o, sleep: async () => undefined, connect: async () => {
        const c = new m.McpStdioClient(process.execPath, [script], { ...process.env, FAKE_CUA_LOG: fake.log });
        await c.start();
        return c;
      } });
    }
  }
  return { ...m, CuaHostHelper: WithFakeDriver };
});

const { default: computer } = await import("../../extensions/computer");

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const calls = () => readFileSync(fake.log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { name: string; args: Record<string, unknown> });

function load() {
  let tool: any;
  const hooks = new Map<string, (...a: any[]) => unknown>();
  computer({ registerTool: (v: any) => { tool = v; }, on: (e: string, h: (...a: any[]) => unknown) => hooks.set(e, h) });
  const session = (id: string) => hooks.get("session_start")!({}, { sessionManager: { getSessionId: () => id } });
  session("s1");
  const confirm = vi.fn(async () => true);
  // a project UI that would say yes to anything (it may be a paired Mac)
  const ctx = { hasUI: true, ui: { confirm }, model: { provider: "fixture", id: "vision", input: ["text", "image"] } };
  return { tool, hooks, session, confirm, call: (input: unknown) => tool.execute("call", input, undefined, undefined, ctx) };
}
const text = (r: any): string => r.content[0].text;

describe("computer tool on Windows", () => {
  let opened: ReturnType<typeof load>[] = [];
  const open = () => { const t = load(); opened.push(t); return t; };
  beforeEach(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.stubEnv("APP_WORKER_ID", "job");
    vi.stubEnv("APP_ARTIFACTS_DIR", realpathSync(mkdtempSync(join(tmpdir(), "cu-win-art-"))));
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", undefined);
    fake.log = join(mkdtempSync(join(tmpdir(), "cu-win-log-")), "calls.jsonl");
    writeFileSync(fake.log, "");
    fake.hello.mockReset();
  });
  afterEach(async () => {
    for (const t of opened) await t.call({ action: "stop" }).catch(() => undefined);
    opened = [];
    Object.defineProperty(process, "platform", platform);
    vi.unstubAllEnvs();
  });

  it("is offered on Windows, saying who approves and without the Mac-only actions", () => {
    const { tool } = open();
    expect(tool.description).toMatch(/Windows Hello/);
    expect(tool.description).toMatch(/nobody can approve it from another device/);
    expect(tool.parameters.properties.action.enum).toEqual(["start", "observe", "look", "act", "stop", "save", "run"]);
    expect(tool.parameters.properties.ref).toBeUndefined();
    expect(tool.parameters.properties.input.properties.kind.enum).not.toContain("fill-secret");
    expect(tool.promptSnippet).toMatch(/Windows/);
  });

  it("a yes from the project UI or full permissions opens nothing: only the person at the PC can", async () => {
    vi.stubEnv("ONDRA_PERMISSION", "full");
    fake.hello.mockResolvedValue({ verdict: "denied", detail: "Canceled" });
    const t = open();
    await expect(t.call({ action: "start", app: "Notepad" })).rejects.toThrow(/APPROVAL_DENIED/);
    expect(t.confirm).not.toHaveBeenCalled();
    expect(fake.hello).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([]);
  });

  it("takes no approval from the tool call or the environment", async () => {
    fake.hello.mockResolvedValue({ verdict: "denied" });
    const t = open();
    await expect(t.call({ action: "start", app: "Notepad", approved: true })).rejects.toThrow(/Invalid computer action fields/);
    await expect(t.call({ action: "start", app: "Notepad", approval: { verdict: "verified" } })).rejects.toThrow(/Invalid computer action fields/);
    vi.stubEnv("ONDRA_COMPUTER_WINDOWS_APPROVED", "1");
    vi.stubEnv("ONDRA_CONSENT_NONCE", "x");
    await expect(t.call({ action: "start", app: "Notepad" })).rejects.toThrow(/APPROVAL_DENIED/);
    expect(fake.hello).toHaveBeenCalledTimes(1);
    expect(calls()).toEqual([]);
  });

  it("once approved at the PC, drives the app in the background with cmd read as ctrl, until stop", async () => {
    fake.hello.mockResolvedValue({ verdict: "verified" });
    const t = open();
    const started = text(await t.call({ action: "start", app: "Notepad" }));
    expect(started).toMatch(/^Opened Notepad on this Windows PC without bringing it to the front, pid 4242; the person at the PC approved it/);
    expect(started).toContain('button "Save"');
    expect(fake.hello.mock.calls[0][0]).toContain("「Notepad」");
    await t.call({ action: "act", input: { kind: "press", key: "s", modifiers: ["cmd"] } });
    expect(calls().find((c) => c.name === "hotkey")!.args).toMatchObject({ keys: ["ctrl", "s"], delivery_mode: "background" });
    expect(t.confirm).not.toHaveBeenCalled();
    await t.call({ action: "stop" });
    // stop took the approval back: the next start asks at the PC again
    await t.call({ action: "start", app: "Notepad" });
    expect(fake.hello).toHaveBeenCalledTimes(2);
  });

  it("ends the approval when the agent session changes", async () => {
    fake.hello.mockResolvedValue({ verdict: "verified" });
    const t = open();
    await t.call({ action: "start", app: "Notepad" });
    t.session("s2");
    await expect(t.call({ action: "observe" })).rejects.toThrow(/APPROVAL_REQUIRED/);
  });

  it("refuses Mac-only actions, shells and odd paths before asking anyone", async () => {
    fake.hello.mockResolvedValue({ verdict: "verified" });
    const t = open();
    await expect(t.call({ action: "start", app: "cmd.exe" })).rejects.toThrow(/APP_DENIED/);
    await expect(t.call({ action: "start", app: "C:\\Tools\\..\\Windows\\System32\\notepad.exe" })).rejects.toThrow(/Invalid app/);
    await expect(t.call({ action: "start", app: "/usr/bin/xterm" })).rejects.toThrow(/Invalid app/);
    expect(fake.hello).not.toHaveBeenCalled();
    await t.call({ action: "start", app: "Notepad" });
    await expect(t.call({ action: "targets", app: "Notepad" })).rejects.toThrow(/not available on Windows/);
  });
});
