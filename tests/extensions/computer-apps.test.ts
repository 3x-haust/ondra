import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appNote, refusedApp } from "../../extensions/lib/computer-apps";

describe("refusedApp", () => {
  it.each([
    "Terminal", "터미널", "com.apple.Terminal", "/System/Applications/Utilities/Terminal.app", "iTerm", "/Applications/iTerm.app", "Ghostty", "Warp",
    "Script Editor", "Automator", "Shortcuts", "System Settings", "시스템 설정", "com.apple.systempreferences", "Activity Monitor",
    "Keychain Access", "키체인 접근", "Passwords", "1Password", "/Applications/1Password.app", "Bitwarden", "KeePassXC",
    "Ondra", "dev.3xhaust.ondra", "/Applications/Ondra.app", "Zoom Uninstaller", "AppCleaner",
  ])("refuses %s, saying what to do instead", (name) => {
    expect(refusedApp(name)).toMatch(new RegExp(`^APP_REFUSED: ${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")} is .+: .+`));
  });
  it.each(["KakaoTalk", "TextEdit", "Notes", "Calculator", "Terminal Notes", "Password Game", "Numbers", "/Applications/My App.app", undefined, ""])("lets %s be driven", (name) => {
    expect(refusedApp(name)).toBeUndefined();
  });
  it("checks every name the app goes by", () => {
    expect(refusedApp("내 터미널", "/System/Applications/Utilities/Terminal.app")).toContain("a terminal");
  });
});

describe("appNote", () => {
  it("has a line for KakaoTalk, chat apps, spreadsheets, GnuCash and Finder; none for the rest", () => {
    expect(appNote("카카오톡")?.note).toMatch(/전송 button.*never Return/);
    expect(appNote("kakao", "/Applications/KakaoTalk.app")?.key).toBe("kakaotalk");
    expect(appNote("Slack")?.note).toMatch(/^A chat app/);
    expect(appNote("Numbers")?.note).toMatch(/other sheets first/);
    expect(appNote("Finder")?.note).toMatch(/default app/);
    expect(appNote("TextEdit")).toBeUndefined();
  });
});

describe("computer tool start: refused apps and app notes", () => {
  let dir: string, log: string;
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "cu-apps-")));
    log = join(dir, "ops.log");
    const bin = join(dir, "helper.mjs");
    // a launch of "Term" opens Terminal under its bundle's own name
    writeFileSync(bin, `#!${process.execPath}
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const env = { frontmostApp: "a", frontmostPid: 1, mouse: { x: 1, y: 2 } };
for await (const line of createInterface({ input: process.stdin })) {
  const req = JSON.parse(line);
  appendFileSync(${JSON.stringify(log)}, req.op + " " + (req.app ?? "") + "\\n");
  const path = req.app === "Term" ? "/System/Applications/Utilities/Terminal.app" : "/Applications/" + req.app + ".app";
  const result = req.op === "launch" ? { pid: 9, path, env, backgroundPreserved: true }
    : req.op === "observe" ? { tree: { id: "w", role: "AXWindow", title: "x" }, env } : { env };
  process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
}
`);
    chmodSync(bin, 0o755);
    vi.stubEnv("ONDRA_COMPUTER_HOST", "1");
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", bin);
    vi.stubEnv("APP_WORKER_ID", "job");
    vi.stubEnv("APP_ARTIFACTS_DIR", dir);
    vi.stubEnv("ONDRA_FLOWS_DIR", mkdtempSync(join(tmpdir(), "cu-apps-flows-")));
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", undefined);
  });
  afterEach(() => vi.unstubAllEnvs());
  const load = async () => {
    const { default: computer } = await import("../../extensions/computer");
    let tool: any;
    const hooks = new Map<string, (...a: any[]) => any>();
    computer({ registerTool: (t: any) => (tool = t), on: (e: string, h: any) => hooks.set(e, h) });
    hooks.get("session_start")!();
    return (input: unknown) => tool.execute("call", input, undefined, undefined, { hasUI: false });
  };
  const ops = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);

  it("refuses a denied app by name before opening anything, and one that opened under another name right after", async () => {
    const call = await load();
    await expect(call({ action: "start", app: "Terminal" })).rejects.toThrow("APP_REFUSED: Terminal is a terminal");
    await expect(call({ action: "run", app: "System Settings", flow: "x" })).rejects.toThrow();
    expect(ops()).toEqual([]);
    await expect(call({ action: "start", app: "Term" })).rejects.toThrow("APP_REFUSED: /System/Applications/Utilities/Terminal.app is a terminal");
    expect(ops()).toEqual(["launch Term", "observe ", "release"]);
    // nothing is left open: another app starts clean
    expect((await call({ action: "start", app: "TextEdit" })).content[0].text).toContain("Opened TextEdit");
    await call({ action: "stop" });
  });

  it("gives an app's note on its first start in the job only", async () => {
    const call = await load();
    const first = (await call({ action: "start", app: "KakaoTalk" })).content[0].text;
    expect(first).toMatch(/^Opened KakaoTalk in the background, pid 9, from \/Applications\/KakaoTalk\.app\.\nAbout this app: KakaoTalk: /);
    await call({ action: "stop" });
    expect((await call({ action: "start", app: "KakaoTalk" })).content[0].text).not.toContain("About this app");
    await call({ action: "stop" });
    expect((await call({ action: "start", app: "TextEdit" })).content[0].text).not.toContain("About this app");
    await call({ action: "stop" });
  });
});
