import { readFileSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync, chmodSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as local from "../../extensions/lib/computer-live-local";

const { default: computer } = await import("../../extensions/computer");

const vision = { model: { provider: "fixture", id: "vision", input: ["text", "image"] } };
const data = (r: any) => JSON.parse(r.content[0].text);
const text = (r: any): string => r.content[0].text;

function connected(provider: string) {
  const streamSimple = vi.fn((_model: unknown, _context: any) => ({
    result: async () => ({ content: [{ type: "text", text: '{"frame":2,"choice":1}' }], stopReason: "stop" }),
  }));
  return { hasUI: true, ui: { confirm: vi.fn(async () => true) }, model: { provider, id: "fixture", input: ["text", "image"] },
    modelRegistry: { streamSimple, isUsingOAuth: vi.fn(() => true) } };
}

function fakeHelperBin(matchedTree: boolean | null = true): string {
  const dir = mkdtempSync(join(tmpdir(), "cuhost-tool-"));
  const path = join(dir, "fake.mjs");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII=";
  writeFileSync(path, `#!${process.execPath}
import { createRequire } from "node:module";
const require_ = createRequire(import.meta.url);
const ENV = { frontmostApp: "aside", frontmostPid: 7, frontmostKeyWindow: "W", mouse: { x: 1, y: 2 } };
const tree = v => ({ id: "w", role: "AXWindow", children: [
  { id: "w/AXTextField#entry", role: "AXTextField", value: v, settable: true },
  { id: "w/AXButton#go", role: "AXButton", title: "Go", actions: ["AXPress"] } ] });
let buf = "";
let visual = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const r = JSON.parse(line); let res;
    if (r.visual && (r.op === "prepare" || r.op === "act")) visual++;
    if (r.op === "end-feed") visual = 0;
    if (r.op === "launch" && r.app === "Nope") { process.stdout.write(JSON.stringify({ version: 1, id: r.id, ok: false, error: { code: "LAUNCH_FAILED", message: "app not found" } }) + "\\n"); continue; }
    if (r.op === "launch" && r.hands) { process.stdout.write(JSON.stringify({ event: "hand", x: 10, y: 20, ms: 0, press: false }) + "\\n"); }
    if (r.op === "launch" && r.show) res = { pid: 4242, mode: "shown", shown: true, liveReady: r.app === "Fixture" && r.preferLive === true, env: ENV, backgroundPreserved: false };
    else if (r.op === "launch") res = { pid: 4242, liveReady: r.app === "Fixture" && r.preferLive === true, ...(r.app === "Installed" ? { path: "/Applications/Installed.app" } : {}), ...(r.app === "Remote" ? { mode: "background:sandboxed" } : r.app === "Guarded" ? { mode: "background:native+guard" } : {}), env: ENV, backgroundPreserved: true };
    else if (r.op === "say" || r.op === "mark") { require_("node:fs").appendFileSync(process.argv[1] + ".log", JSON.stringify(r) + "\\n"); res = { env: ENV }; }
    else if (r.op === "launch-live") res = { pid: 4242, liveOnly: true, backgroundPreserved: true, env: ENV };
    else if (r.op === "live-frame") res = { ticket: "ok", revision: 2, received: 3, tree: tree("a"), data: r.pixels ? r.compact ? "compact" : ${JSON.stringify(png)} : undefined };
    else if (r.op === "observe") res = { tree: tree("a"), env: ENV };
    else if (r.op === "act") res = { actionMs: 5, ...(r.action.liveTicket === "ok" ? { dispatchMs: 28 } : {}), env: ENV, backgroundPreserved: true, tree: tree(r.action.kind === "set-value" ? r.action.value : r.action.kind === "type" && r.action.text !== "lost" ? r.action.text : "a"),
      ...(r.action.kind === "type" ? (r.action.paste ? { via: "paste", typed: "complete", clipboardRestored: false } : r.action.text.includes("\\n") ? { via: "keys", keys: ["return"] } : { via: "ax-insert", typed: r.action.text === "lost" ? "unchanged" : "complete" }) : {}),
      ...(r.action.kind === "set-value" && r.action.value === "7" ? { via: "ax", verified: false, valueNow: "17" } : {}),
      ...(r.action.kind === "press" && r.action.modifiers.includes("cmd") ? { via: "menu-shortcut", menuItem: "Save" } : {}),
      ...(r.action.kind === "press-action" && r.action.count === 2 ? { via: "ax", openedWindows: [{ kind: "dialog", title: "Delete?", buttons: ["Delete", "Cancel"] }] } : {}) };
    else if (r.op === "look") { res = { liveFrames: visual, matchedTree: ${JSON.stringify(matchedTree)}, image: { mimeType: "image/png", data: ${JSON.stringify(png)}, width: 1, height: 1 }, env: ENV }; visual = 0; }
    else res = { env: ENV };
    process.stdout.write(JSON.stringify({ version: 1, id: r.id, ok: true, result: res }) + "\\n");
  }
});
`);
  chmodSync(path, 0o755);
  return path;
}

function load() {
  let tool: any;
  const hooks = new Map<string, (...a: any[]) => unknown>();
  computer({ registerTool: (v: any) => { tool = v; }, on: (e: string, h: (...a: any[]) => unknown) => hooks.set(e, h) });
  const ready = hooks.get("session_start")!({}, { sessionManager: { getSessionId: () => "s" } });
  return { tool, hooks, call: async (input: unknown, signal?: AbortSignal, ctx: unknown = vision) => { await ready; return tool.execute("call", input, signal, undefined, ctx); } };
}

describe("computer tool — host background mode", () => {
  beforeEach(() => {
    vi.stubEnv("ONDRA_COMPUTER_HOST", "1");
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", fakeHelperBin());
    vi.stubEnv("APP_WORKER_ID", "job");
    vi.stubEnv("APP_ARTIFACTS_DIR", realpathSync(mkdtempSync(join(tmpdir(), "cu-art-"))));
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", undefined);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("starts, observes with stable-id tree, acts in one round trip, looks, and never breaks the background invariant", async () => {
    const { call } = load();
    const start = text(await call({ action: "start", app: "TextEdit" }));
    expect(start).toBe('Opened TextEdit in the background, pid 4242.\nscreen h1:\n[1] window\n  [2] textfield = "a"\n  [3] button "Go"');
    const set = text(await call({ action: "act", input: { kind: "set-value", ref: 2, value: "hello" } }));
    expect(set).toBe('set-value [2]: done, screen changed\nscreen h2, changes since h1 (~ changed, + new, - gone):\n~ [2] textfield = "hello"');
    const look = await call({ action: "look" });
    expect(look.content.length).toBe(2);
    expect(look.content[1].type).toBe("image");
    const stopped = data(await call({ action: "stop" }));
    expect(stopped.stopped).toBe(true);
  });

  it("returns the target image with the action and elides unchanged frames", async () => {
    const { call, hooks } = load();
    const first = await call({ action: "start", app: "TextEdit", snapshot: true });
    expect(first.content.map((c: any) => c.type)).toEqual(["text", "text", "image"]);
    expect(first.details.imageIncluded).toBe(true);
    expect(first.details.liveFrames).toBeUndefined();
    const second = await call({ action: "act", input: { kind: "click", ref: 3 }, snapshot: true });
    expect(second.details).toMatchObject({ liveFrames: 2, label: "Go", kind: "unchanged", imageIncluded: false });
    expect(text(second)).toContain("click [3]");
    hooks.get("session_compact")!();
    const batch = await call({ action: "act", steps: [{ kind: "click", ref: 3 }, { kind: "type", ref: 2, text: "new" }], snapshot: true });
    expect(text(batch)).toContain("2. type");
    expect(batch.details.liveFrames).toBe(4);
    expect(batch.content.filter((c: any) => c.type === "image")).toHaveLength(1);
    await call({ action: "stop" });
  });

  it("opens a live-only session, rejects general input and reports events and timing", async () => {
    const { call } = load();
    for (const field of ["liveOnly", "warm"]) {
      await expect(call({ action: "start", app: "Fixture", [field]: 1 })).rejects.toThrow(field + " must be boolean");
    }
    const opened = await call({ action: "start", app: "Fixture", liveOnly: true });
    expect(text(opened)).toContain("private display");
    await expect(call({ action: "act", input: { kind: "click", ref: 3 } })).rejects.toThrow("isolated session");
    const acted = await call({ action: "live", live: { buttons: ["Go"] } });
    const report = JSON.parse(text(acted).split("\n")[0]);
    expect(report).toMatchObject({ actions: ["Go"], dispatchMs: [28], frames: 1, receivedFrames: 3 });
    expect(report.elapsedMs).toBeGreaterThanOrEqual(report.firstFrameMs);
    await call({ action: "stop" });
  });

  it("starts and reacts in one call, validating the rule before any launch", async () => {
    const { call } = load();
    const start = { action: "start", app: "Fixture", live: { buttons: ["Go"] } };
    await expect(call({ ...start, liveOnly: false })).rejects.toThrow("private display");
    await expect(call({ ...start, live: { buttons: ["Send"] } })).rejects.toThrow("send or pay");
    await expect(call({ ...start, live: { ...start.live, engine: "codex", goal: "Go" } })).rejects.toThrow("Request Codex separately");
    const report = JSON.parse(text(await call(start)).split("\n")[0]);
    expect(report).toMatchObject({ started: "Fixture", liveOnly: false, actions: ["Go"], frames: 1, launchMs: expect.any(Number) });
    expect(text(await call({ action: "act", input: { kind: "press", key: "return" } }))).toContain("press");
    await call({ action: "stop" });
  });


  it("starts live first and uses the standard path for unsupported inputs and apps", async () => {
    const { call } = load();
    const click = { action: "act", input: { kind: "click", ref: 3 } };
    expect(text(await call({ action: "start", app: "Fixture" }))).toContain("Live control is ready");
    expect((await call(click)).details).toMatchObject({ label: "Go", dispatchMs: 28 });
    expect((await call({ ...click, input: { ...click.input, pointer: true } })).details.dispatchMs).toBeUndefined();
    await call({ action: "stop" });
    expect(text(await call({ action: "start", app: "Fixture", liveOnly: false }))).not.toContain("Live control is ready");
    expect((await call(click)).details.dispatchMs).toBeUndefined();
    await call({ action: "stop" });
    const standard = await call({ action: "start", app: "Running", live: { buttons: ["Go"] } });
    expect(JSON.parse(text(standard).split("\n")[0])).toMatchObject({ mode: "standard", actions: [] });
    expect((await call(click)).details).toEqual({ label: "Go" });
    await call({ action: "stop" });
  });

  it.each(["anthropic", "openai-codex", "google-gemini-cli"])("sends a real PNG directly to the current %s subscription, only after approval", async (provider) => {
    const { call } = load();
    const ctx = connected(provider);
    const live = { buttons: ["Go"], goal: "Select the marked button" };
    const result = await call({ action: "start", app: "Fixture", live }, undefined, ctx);
    expect(JSON.parse(text(result).split("\n")[0])).toMatchObject({ engine: "connected", actions: ["Go"], dispatchMs: [28] });
    expect(ctx.ui.confirm).toHaveBeenCalledOnce();
    const [[model, context]] = ctx.modelRegistry.streamSimple.mock.calls;
    expect(model).toBe(ctx.model);
    expect(context.messages[0].content[1]).toMatchObject({ type: "image", mimeType: "image/png", data: expect.stringMatching(/^iVBOR/) });
    expect(context.tools).toBeUndefined();
    await call({ action: "live", live }, undefined, ctx);
    expect(ctx.ui.confirm).toHaveBeenCalledOnce();
    expect(readdirSync(process.env.APP_ARTIFACTS_DIR!)).toEqual([]);
    await call({ action: "stop" });
  });

  it("does not switch models on denial, and blocks alternate image routes during a text-only voice request", async () => {
    const denied = load(), ctx = connected("anthropic");
    ctx.ui.confirm.mockResolvedValue(false);
    const start = { action: "start", app: "Fixture", live: { buttons: ["Go"], goal: "Find Go" } };
    await expect(denied.call(start, undefined, ctx)).rejects.toThrow("denied");
    expect(ctx.modelRegistry.streamSimple).not.toHaveBeenCalled();
    vi.stubEnv("ONDRA_VOICE_COMPUTER", "text");
    const { call, tool } = load();
    expect(tool.exposure).toBe("direct");
    for (const input of [{ action: "look" }, { action: "start", app: "Fixture", snapshot: true },
      { action: "live", live: { ...start.live, engine: "connected" } }]) {
      await expect(call(input, undefined, ctx)).rejects.toThrow("Image sharing is off");
    }
    await expect(call({ action: "live", live: { ...start.live, engine: "codex" } }, undefined, ctx)).rejects.toThrow("voice command");
    await expect(call({ action: "act", input: { kind: "fill-secret", ref: 1, secret: "password" } })).rejects.toThrow("voice command");
    expect(ctx.modelRegistry.streamSimple).not.toHaveBeenCalled();
  });

  it.each([true, false])("uses standard control without loading a local model on service failure (installed %s)", async installed => {
    const { call } = load(), ctx = connected("openai-codex");
    const live = { buttons: ["Go"], goal: "Find Go" };
    const root = vi.spyOn(local, "visionRoot").mockReturnValue(installed ? "/fixture" : undefined);
    const warm = vi.spyOn(local.LocalVision.prototype, "warm").mockResolvedValue(undefined);
    const predict = vi.spyOn(local.LocalVision.prototype, "predict").mockResolvedValue({ frame: 2, choice: 1, score: 1 });
    ctx.modelRegistry.streamSimple.mockImplementation(() => { throw new Error("service unavailable"); });
    const result = await call({ action: "start", app: "Fixture", live }, undefined, ctx);
    const report = JSON.parse(text(result).split("\n")[0]);
    expect(report).toMatchObject({ mode: "standard", actions: [] });
    expect(predict).not.toHaveBeenCalled();
    expect(warm).not.toHaveBeenCalled();
    expect(text(await call({ action: "act", input: { kind: "type", ref: 2, text: "hello" } }))).toContain("type");
    expect(root).not.toHaveBeenCalled();
    await expect(call({ action: "live", live: { ...live, engine: "local" } })).rejects.toThrow("disabled");
    await expect(call({ action: "start", app: "Fixture", warm: true })).rejects.toThrow("disabled");
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledOnce();
    await call({ action: "stop" });
  });

  it("offers an observed screen without input when subscriptions and local vision are both unavailable", async () => {
    vi.spyOn(local, "visionRoot").mockReturnValue(undefined);
    const { call } = load(), ctx = connected("anthropic");
    ctx.modelRegistry.isUsingOAuth.mockReturnValue(false);
    const start = { action: "start", app: "Fixture", live: { goal: "Find Go", buttons: ["Go"] } };
    const result = text(await call(start, undefined, ctx));
    expect(JSON.parse(result.split("\n")[0])).toMatchObject({ mode: "standard", actions: [] });
    expect(result).toContain('button "Go"');
    expect(ctx.modelRegistry.streamSimple).not.toHaveBeenCalled();
    expect(ctx.ui.confirm).not.toHaveBeenCalled();
    await call({ action: "stop" });
    await expect(call({ ...start, liveOnly: true }, undefined, ctx)).rejects.toThrow("unavailable");
  });

  it("skips MLX even when installed if the connected provider is unsure or refuses", async () => {
    vi.spyOn(local, "visionRoot").mockReturnValue("/fixture");
    const warm = vi.spyOn(local.LocalVision.prototype, "warm").mockRejectedValue(new Error("unexpected warm"));
    const { call } = load(), ctx = connected("anthropic");
    const live = { goal: "Find Go", buttons: ["Go"] };
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({ result: async () => ({
      stopReason: "stop", content: [{ type: "text", text: '{"frame":2,"choice":0}' }],
    }) })).mockImplementationOnce(() => { throw new Error("denied"); });
    const first = text(await call({ action: "start", app: "Fixture", live }, undefined, ctx));
    expect(JSON.parse(first.split("\n")[0])).toMatchObject({ engine: "connected", actions: [] });
    await expect(call({ action: "live", live }, undefined, ctx)).rejects.toThrow("vision failed");
    expect(warm).not.toHaveBeenCalled();
    await call({ action: "stop" });
  });

  it("never starts Codex on an incompatible model or without explicit confirmation", async () => {
    const { call } = load();
    await call({ action: "start", app: "Fixture", liveOnly: true });
    const query = { action: "live", live: { engine: "codex", goal: "Find Go", buttons: ["Go"] } };
    await expect(call(query)).rejects.toThrow("Codex image model");
    const model = { provider: "openai-codex", input: ["image"] };
    await expect(call(query, undefined, { model })).rejects.toThrow("denied");
    const confirm = vi.fn(async () => false);
    await expect(call(query, undefined, { model, hasUI: true, ui: { confirm } })).rejects.toThrow("denied");
    expect(confirm).toHaveBeenCalledOnce();
    await call({ action: "stop" });
  });

  it("preserves an executed action when the resulting window cannot be captured", async () => {
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", fakeHelperBin(false));
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    const r = await call({ action: "act", input: { kind: "click", ref: 3 }, snapshot: true });
    expect(text(r)).toContain("done");
    expect(r.isError).toBeFalsy();
    expect(r.content[1].text).toContain("SECURE_CAPTURE_REFUSED");
    expect(r.content.some((c: any) => c.type === "image")).toBe(false);
    expect(readdirSync(process.env.APP_ARTIFACTS_DIR!)).toEqual([]);
    await call({ action: "stop" });
  });

  it("skips capture for text-only models, errors, and requests without snapshot", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    await expect(call({ action: "act", input: { kind: "click", ref: 3 }, snapshot: 1 })).rejects.toThrow("snapshot must be boolean");
    await expect(call({ action: "observe", snapshot: true })).rejects.toThrow("Invalid computer action fields");
    const r = await call({ action: "act", input: { kind: "click", ref: 3 }, snapshot: true }, undefined, { model: { input: ["text"] } });
    expect(r.content[1].text).toContain("text only");
    await call({ action: "act", input: { kind: "click", ref: 3 } });
    expect((await call({ action: "look" })).details.liveFrames).toBeUndefined();
    await call({ action: "stop" });
  });

  it("clears pending video on a partial batch failure", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    const failed = await call({ action: "act", steps: [{ kind: "click", ref: 3 }, { kind: "click", ref: 77 }], snapshot: true });
    expect(failed.isError).toBe(true);
    expect(readdirSync(process.env.APP_ARTIFACTS_DIR!)).toEqual([]);
    expect((await call({ action: "look" })).details.liveFrames).toBeUndefined();
    await call({ action: "stop" });
  });

  it("says what the field holds after typing or a value write, not only that it was sent", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    expect(text(await call({ action: "act", input: { kind: "type", ref: 2, text: "안녕" } }))).toMatch(/^type \[2\]: done \(ax-insert\), screen changed; the field holds the text\n/);
    expect(text(await call({ action: "act", input: { kind: "type", ref: 2, text: "lost" } }))).toMatch(/^type \[2\]: done \(ax-insert\), screen changed; the field did not change, so the text went nowhere/);
    expect(text(await call({ action: "act", input: { kind: "type", ref: 2, text: "a\nb" } }))).toContain("its line breaks and tabs went as the return key");
    expect(text(await call({ action: "act", input: { kind: "type", ref: 2, text: "붙여", paste: true } }))).toMatch(/^type \[2\]: done \(paste\), screen changed; the field holds the text; the user copied something meanwhile, so their clipboard was left as they set it/);
    expect(text(await call({ action: "act", input: { kind: "set-value", ref: 2, value: "7" } }))).toMatch(/^set-value \[2\]: done \(ax\), screen changed; but the field reads “17” now, not that value/);
    await call({ action: "stop" });
  });

  it("says a ⌘ chord ran as the app's menu item", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    expect(text(await call({ action: "act", input: { kind: "press", key: "s", modifiers: ["cmd"] } }))).toMatch(/^press: done \(menu-shortcut: its menu item “Save”\), /);
    await call({ action: "stop" });
  });

  it("names a window the action brought up, with its buttons", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    expect(text(await call({ action: "act", input: { kind: "click", ref: 3, count: 2 } }))).toMatch(/^click \[3\] “Go”: done \(ax\), [^\n]*; it brought up a dialog “Delete\?” with buttons “Delete”, “Cancel”\n/);
    await call({ action: "stop" });
  });

  it("a flow done once is saved and done again in one call, opening the app and filling its values", async () => {
    vi.stubEnv("ONDRA_FLOWS_DIR", mkdtempSync(join(tmpdir(), "cu-flows-")));
    const { call, hooks } = load();
    await expect(call({ action: "save", app: "TextEdit", flow: "x", about: "x", steps: [{ kind: "click", ref: 3 }] })).rejects.toThrow("find");
    const saved = text(await call({ action: "save", app: "TextEdit", flow: "enter", about: "입력하고 Go", steps: [{ kind: "type", text: "{word}" }, { kind: "click", find: "Go" }] }));
    expect(saved).toContain("enter(word): 입력하고 Go");
    const fresh = load();
    const note = fresh.hooks.get("before_agent_start")!({ messageType: "user", prompt: "hi" }) as any;
    expect(note.message.content).toContain("- textedit: enter(word): 입력하고 Go");
    expect(fresh.hooks.get("before_agent_start")!({ messageType: "user", prompt: "again" })).toBeUndefined();
    await expect(fresh.call({ action: "run", app: "TextEdit", flow: "enter", values: {} })).rejects.toThrow("values needed: word");
    const ran = text(await fresh.call({ action: "run", app: "TextEdit", flow: "enter", values: { word: "hello" } }));
    expect(ran).toMatch(/^Opened TextEdit in the background, pid 4242\.\nflow “enter” done in [\d.]+ s:\n1\. type: done.*\n2\. click \[3\] “Go”: done/);
    await fresh.call({ action: "stop" });
    expect(text(await fresh.call({ action: "start", app: "TextEdit" }))).toContain("Saved flows for this app (run {app, flow, values} does one in a single call): enter(word): 입력하고 Go");
    await expect(fresh.call({ action: "run", app: "TextEdit", flow: "nope" })).rejects.toThrow("saved: enter(word)");
    await fresh.call({ action: "stop" });
    void hooks;
  });

  it.each([false, null])("does not save or return pixels without a verified window match (%s)", async matched => {
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", fakeHelperBin(matched));
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    try {
      await expect(call({ action: "look" })).rejects.toThrow("SECURE_CAPTURE_REFUSED");
      expect(readdirSync(process.env.APP_ARTIFACTS_DIR!)).toEqual([]);
    } finally {
      await call({ action: "stop" });
    }
  });

  it("leaves no session behind after a start that failed, so another name can be tried", async () => {
    const { call } = load();
    await expect(call({ action: "start", app: "Nope" })).rejects.toThrow(/app not found/);
    expect(text(await call({ action: "start", app: "TextEdit" }))).toContain("Opened TextEdit");
    await call({ action: "stop" });
  });

  it("tells a second start to stop the open session first", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    await expect(call({ action: "start", app: "Notes" })).rejects.toThrow(/already open: stop it, then start again/);
    await call({ action: "stop" });
    expect(text(await call({ action: "start", app: "Notes" }))).toContain("Opened Notes");
    await call({ action: "stop" });
  });

  it("opens a job's own build by its .app path, and says which copy a name opened", async () => {
    const { call } = load();
    const build = join(mkdtempSync(join(tmpdir(), "cu-build-")), "My App.app");
    mkdirSync(join(build, "Contents"), { recursive: true });
    writeFileSync(join(build, "Contents", "Info.plist"), "<plist/>");
    expect(text(await call({ action: "start", app: build }))).toContain(`Opened ${build} in the background, pid 4242.`);
    await call({ action: "stop" });
    await expect(call({ action: "start", app: join(tmpdir(), "missing.app") })).rejects.toThrow(/Invalid app/);
    await expect(call({ action: "start", app: "../x.app" })).rejects.toThrow(/Invalid app/);
    expect(text(await call({ action: "start", app: "Installed" }))).toContain("pid 4242, from /Applications/Installed.app.");
    await call({ action: "stop" });
  });

  it("tells the job to click by ref in an app it can't keep from coming forward", async () => {
    for (const [app, warned] of [["Remote", true], ["Guarded", false]] as const) {
      const { call } = load();
      const start = text(await call({ action: "start", app }));
      expect(start.includes("Click by ref first"), app).toBe(warned);
      await call({ action: "stop" });
    }
  });

  it("names the clicked element for the step line, outside what the model reads", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    const r = await call({ action: "act", input: { kind: "click", ref: 3 } });
    expect(r.details).toEqual({ label: "Go" });
    expect(text(r)).toMatch(/^click \[3\] “Go”: done, sent, but nothing on screen changed/);
    await call({ action: "stop" });
  });

  it("registers a deferred sequential tool without spawning the helper", () => {
    const { tool } = load();
    expect(tool).toMatchObject({ name: "computer", exposure: "deferred", executionMode: "sequential" });
    expect(tool.parameters.properties.action.enum).toEqual(["start", "live", "observe", "look", "act", "targets", "target", "resume", "stop", "save", "run", "mark"]);
    expect(tool.description).not.toMatch(/guest|isolated/i);
  });

  it("teaches sending a chat message with the named send button, never Return", () => {
    const { tool } = load();
    expect(tool.description).not.toMatch(/type, press return/);
    expect(tool.description).toMatch(/click its send button by name/);
    expect(tool.description).toMatch(/never with Return/);
  });

  it("refuses to start when the helper is not bundled", async () => {
    vi.stubEnv("ONDRA_COMPUTER_HOST", undefined);
    const { call } = load();
    await expect(call({ action: "start", app: "TextEdit" })).rejects.toThrow("not bundled");
  });

  it("rejects fields that do not belong to the action", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    await expect(call({ action: "look", screen: true })).rejects.toThrow("Invalid computer action fields");
    await expect(call({ action: "observe", app: "x" })).rejects.toThrow("Invalid computer action fields");
    await call({ action: "stop" });
  });

  it("omits an unchanged image, and resends it after the context resets", async () => {
    const { call, hooks } = load();
    await call({ action: "start", app: "TextEdit" });
    expect((await call({ action: "look" })).content).toHaveLength(2);
    const again = await call({ action: "look" });
    expect(again.content).toHaveLength(1);
    expect(data(again)).toMatchObject({ kind: "unchanged", imageIncluded: false });
    hooks.get("session_compact")!();
    expect((await call({ action: "look" })).content).toHaveLength(2);
    await call({ action: "stop" });
  });

  it.each([{ model: { input: ["text"] } }, {}])("does not send image data to a text-only or unknown model", async ctx => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    const look = await call({ action: "look" }, undefined, ctx);
    expect(look.isError).toBe(true);
    expect(look.content).toHaveLength(1);
    expect(data(look)).toMatchObject({ error: "MODEL_IMAGE_UNSUPPORTED", imageIncluded: false });
    await call({ action: "stop" });
  });

  it("forces full observations in forced-full evaluation mode", async () => {
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", "forced-full");
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    expect(text(await call({ action: "observe" }))).toMatch(/^screen h2:\n\[1\] window/);
    await call({ action: "stop" });
  });

  it("observes compactly by default", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    expect(text(await call({ action: "observe" }))).toBe("screen h2: unchanged since h1");
    expect(text(await call({ action: "observe", query: "go" }))).toBe('screen h3, 1 line(s) matching "go" with their parents:\n[1] window\n  [3] button "Go"');
    await call({ action: "stop" });
  });

  it("runs several steps in one call and shows the screen once", async () => {
    const { call } = load();
    await call({ action: "start", app: "TextEdit" });
    const r = await call({ action: "act", steps: [{ kind: "set-value", ref: 2, value: "hi" }, { kind: "click", ref: 3 }] });
    expect(text(r)).toBe('1. set-value [2]: done, screen changed\n2. click [3] “Go”: done, screen changed\nscreen h3: unchanged since h1');
    const bad = await call({ action: "act", steps: [{ kind: "click", ref: 40 }] });
    expect(bad.isError).toBe(true);
    expect(text(bad)).toMatch(/^1\. click failed: Element \[40\] is not on the current screen/);
    await expect(call({ action: "act", input: { kind: "click", ref: 3 }, steps: [] })).rejects.toThrow("not both");
    await call({ action: "stop" });
  });

  it("fails closed on an invalid evaluation mode", async () => {
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", "secret-invalid-mode");
    const { call } = load();
    await expect(call({ action: "start", app: "TextEdit" })).rejects.toThrow("Invalid computer evaluation configuration");
  });

  it("serializes overlapping calls", async () => {
    const { call } = load();
    const starting = call({ action: "start", app: "TextEdit" });
    await expect(call({ action: "observe" })).rejects.toThrow("in progress");
    await starting;
    await call({ action: "stop" });
  });

  it("stops the helper on session shutdown", async () => {
    const { call, hooks } = load();
    await call({ action: "start", app: "TextEdit" });
    await hooks.get("session_shutdown")!();
    await expect(call({ action: "observe" })).rejects.toThrow("in progress");
  });
});

describe("computer tool: the desktop pet's hands", () => {
  const calls: any[] = [];
  let ok = true;
  let seat: any = { show: true, color: 2, beside: [] };
  let opened: any = null;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => { calls.push({ token: req.headers["x-token"], ...JSON.parse(body) }); const what = calls.at(-1).args.do; res.end(JSON.stringify(what === "join" ? seat : what === "opened" ? opened : { ok })); });
  });
  beforeEach(async () => {
    calls.length = 0;
    ok = true;
    seat = { show: true, color: 2, beside: [] };
    opened = null;
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    vi.stubEnv("ONDRA_BRIDGE", `http://127.0.0.1:${(server.address() as { port: number }).port}/call`);
    vi.stubEnv("ONDRA_BRIDGE_TOKEN", "t");
    vi.stubEnv("ONDRA_COMPUTER_HOST", "1");
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", fakeHelperBin());
    vi.stubEnv("APP_WORKER_ID", "job");
    vi.stubEnv("APP_ARTIFACTS_DIR", realpathSync(mkdtempSync(join(tmpdir(), "cu-art-"))));
    vi.stubEnv("ONDRA_COMPUTER_EVALUATION_MODE", undefined);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const did = () => calls.map((c) => c.args.do);

  it("opens the app on screen, passes each spot on and lets go at the end", async () => {
    const { call } = load();
    expect(text(await call({ action: "start", app: "Fixture" }))).toContain("on the user's screen");
    await call({ action: "stop" });
    await vi.waitFor(() => expect(did()).toEqual(["join", "take", "move", "opened", "release", "leave"]));
    expect(calls[2]).toMatchObject({ token: "t", op: "pet-hands", args: { hand: { x: 10, y: 20, press: false } } });
  });
  it("reacts live in the app it shows, and says so when it can't", async () => {
    const { call } = load();
    const out = text(await call({ action: "start", app: "Fixture", live: { buttons: ["Go"] } }));
    expect(out).toContain('"actions":["Go"]');
    await call({ action: "stop" });
    await vi.waitFor(() => expect(calls.map((c) => c.args.do)).toEqual(["join", "take", "move", "opened", "release", "leave"]));
    expect(text(await call({ action: "start", app: "Fixture" }))).toContain("Live control works there too");
    await call({ action: "stop" });
    const other = text(await call({ action: "start", app: "Other", live: { buttons: ["Go"] } }));
    expect(other).toContain("No input sent");
    await call({ action: "stop" });
    await vi.waitFor(() => expect(did().filter((d) => d === "leave")).toHaveLength(3));
  });
  it("works with its own cursor when the pet is busy or off", async () => {
    const { call } = load();
    ok = false;
    expect(text(await call({ action: "start", app: "Fixture", title: "메일 정리" }))).toContain("your own cursor works there");
    expect(calls[0].args).toMatchObject({ do: "join", app: "fixture", title: "메일 정리" });
    await call({ action: "stop" });
    await vi.waitFor(() => expect(did()).toEqual(["join", "take", "opened", "leave"]));
  });
  it("keeps two jobs out of the same app", async () => {
    const { call } = load();
    seat = { busy: "예산표" };
    await expect(call({ action: "start", app: "/Applications/Mail.app" })).rejects.toThrow(/Invalid app|APP_BUSY.*예산표/);
    await expect(call({ action: "start", app: "Fixture" })).rejects.toThrow(/APP_BUSY.*예산표/);
    seat = { show: true, color: 0 };
    opened = { busy: "예산표" };
    await expect(call({ action: "start", app: "com.fixture.app" })).rejects.toThrow(/APP_BUSY.*예산표/);
    opened = null;
    expect(text(await call({ action: "start", app: "Fixture" }))).toContain("on the user's screen");
    await call({ action: "stop" });
  });
  it("draws over the app, says what it is doing, and checks what it is given", async () => {
    const bin = fakeHelperBin();
    vi.stubEnv("ONDRA_COMPUTER_HOST_BIN", bin);
    const { call } = load();
    await call({ action: "start", app: "Fixture", say: "앱 여는 중" });
    const out = text(await call({ action: "mark", say: "여기예요", seconds: 20, marks: [{ kind: "circle", ref: 2, text: "이걸 눌러요" }, { kind: "arrow", x: 4, y: 5, width: 30, height: 20 }] }));
    expect(out).toContain("20 s");
    const sent = readFileSync(`${bin}.log`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(sent.map((r) => r.text ?? r.op)).toEqual(["앱 여는 중", "여기예요", "mark"]);
    expect(sent[2]).toMatchObject({ pid: 4242, seconds: 20, marks: [{ kind: "circle", ref: expect.any(String), text: "이걸 눌러요" }, { kind: "arrow", x: 4, y: 5, width: 30, height: 20 }] });
    await expect(call({ action: "mark", marks: [{ kind: "circle" }] })).rejects.toThrow("ref");
    await expect(call({ action: "mark", marks: [{ kind: "star", ref: 1 }] })).rejects.toThrow("kind");
    await expect(call({ action: "mark", seconds: 90, marks: [] })).rejects.toThrow("seconds");
    expect(text(await call({ action: "mark", marks: [] }))).toContain("gone");
    await call({ action: "stop" });
  });
  it("keeps to the background when asked, when the app can't answer, and for private live control", async () => {
    const { call } = load();
    expect(text(await call({ action: "start", app: "Fixture", show: false }))).toContain("in the background");
    await call({ action: "stop" });
    seat = {};
    expect(text(await call({ action: "start", app: "Fixture" }))).toContain("in the background");
    await call({ action: "stop" });
    calls.length = 0;
    await call({ action: "start", app: "Fixture", liveOnly: true });
    await call({ action: "stop" });
    expect(calls).toEqual([]);
  });
});
