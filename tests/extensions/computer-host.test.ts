import { mkdtempSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { envelope, backgroundPreserved, HostObservation, HostHelperError, ComputerHostHelper, ComputerHostSession, type HostNode } from "../../extensions/lib/computer-host";

const env = (pid: number, win = "W", x = 1, y = 2) => ({ frontmostApp: "app", frontmostPid: pid, frontmostKeyWindow: win, mouse: { x, y } });

describe("host envelope", () => {
  it("accepts a valid ok envelope and extracts the result", () => {
    expect(envelope({ version: 1, id: "7", ok: true, result: { a: 1 } })).toEqual({ id: "7", result: { a: 1 } });
  });
  it("rejects malformed envelopes and surfaces errors as a typed code, not raw text", () => {
    expect(() => envelope({ version: 2, ok: true, result: {} })).toThrow("Malformed host envelope");
    expect(() => envelope({ version: 1, ok: true })).toThrow("Malformed host result");
    try { envelope({ version: 1, ok: false, error: { code: "NO_WINDOW", message: "secret path /x" } }); expect.unreachable(); }
    catch (e) { expect(e).toBeInstanceOf(HostHelperError); expect((e as HostHelperError).code).toBe("NO_WINDOW"); }
  });
});

describe("background invariant", () => {
  it("is preserved only when frontmost pid, key window and mouse all match", () => {
    expect(backgroundPreserved(env(1), env(1))).toBe(true);
    expect(backgroundPreserved(env(1), env(2))).toBe(false);
    expect(backgroundPreserved(env(1, "A"), env(1, "B"))).toBe(false);
    expect(backgroundPreserved(env(1, "A", 1, 2), env(1, "A", 1, 3))).toBe(false);
    expect(backgroundPreserved(undefined, env(1))).toBe(false);
  });
  it("compares the key window by id when both snapshots have one, so an animating title is not a focus change", () => {
    expect(backgroundPreserved({ ...env(1, "◐ build"), frontmostWindowId: 7 }, { ...env(1, "◑ build"), frontmostWindowId: 7 })).toBe(true);
    expect(backgroundPreserved({ ...env(1, "A"), frontmostWindowId: 7 }, { ...env(1, "A"), frontmostWindowId: 8 })).toBe(false);
  });
});

const tree = (value: string): HostNode => ({
  id: "w", role: "AXWindow", children: [
    { id: "w/AXTextField#entry", role: "AXTextField", value, settable: true },
    { id: "w/AXButton#go", role: "AXButton", title: "Go", actions: ["AXPress"] },
  ],
});

describe("HostObservation", () => {
  it("shows the whole screen as numbered lines, then only what changed, then unchanged", () => {
    const obs = new HostObservation();
    const first = obs.accept(tree("a"), false);
    expect(first.kind).toBe("full");
    expect(first.text).toBe('[1] window\n  [2] textfield = "a"\n  [3] button "Go"');
    const second = obs.accept(tree("b"), false);
    expect(second).toMatchObject({ kind: "delta", base_epoch: first.epoch, text: '~ [2] textfield = "b"', changed: true });
    const third = obs.accept(tree("b"), false);
    expect(third).toMatchObject({ kind: "unchanged", changed: false });
  });
  it("says what appeared and what went, under which parent", () => {
    const obs = new HostObservation();
    const big = (extra: HostNode[]) => ({ id: "w", role: "AXWindow", children: [
      { id: "list", role: "AXList", children: [{ id: "r0", role: "AXStaticText", value: "one" }, { id: "r1", role: "AXStaticText", value: "two" }, ...extra] },
      { id: "a", role: "AXButton", title: "A" }, { id: "b", role: "AXButton", title: "B" }, { id: "c", role: "AXButton", title: "C" },
      { id: "d", role: "AXButton", title: "D" }, { id: "x", role: "AXButton", title: "Cancel" },
    ] });
    obs.accept(big([]), false);
    const grown = obs.accept({ ...big([{ id: "r2", role: "AXStaticText", value: "three" }]), children: big([{ id: "r2", role: "AXStaticText", value: "three" }]).children!.slice(0, -1) }, false);
    expect(grown.kind).toBe("delta");
    expect(grown.text).toBe('- [9] button "Cancel"\n+ [10] text "three" (in [2])');
  });
  it("keeps the model's view across hidden intermediate states and filtered looks", () => {
    const obs = new HostObservation();
    obs.accept(tree("a"), false);
    expect(obs.accept(tree("b"), { show: false }).changed).toBe(true);
    expect(obs.accept(tree("c"), { query: "go" })).toMatchObject({ kind: "query", matches: 1, text: '[1] window\n  [3] button "Go"' });
    expect(obs.accept(tree("c"), false).text).toBe('~ [2] textfield = "c"');
  });
  it("hides empty containers and labels that repeat their parent", () => {
    const obs = new HostObservation();
    const out = obs.accept({ id: "w", role: "AXWindow", title: "Doc", children: [
      { id: "g", role: "AXGroup", children: [{ id: "b", role: "AXButton", title: "Save", children: [{ id: "t", role: "AXStaticText", value: "Save" }] }] },
      { id: "c", role: "AXCheckBox", title: "Bold", value: "1" },
      { id: "s", role: "AXSlider", value: "40", settable: true, actions: ["AXIncrement", "AXDecrement"] },
    ] }, true);
    expect(out.text).toBe('[1] window "Doc"\n  [3] button "Save"\n  [5] checkbox "Bold" checked\n  [6] slider = "40" settable actions=Increment,Decrement');
  });
  it("resolves numbers to elements on the current screen only", () => {
    const obs = new HostObservation();
    obs.accept(tree("a"), false);
    expect(obs.resolve(3)).toBe("w/AXButton#go");
    expect(obs.resolve("[3]")).toBe("w/AXButton#go");
    expect(() => obs.resolve(9)).toThrow("not on the current screen");
    obs.accept({ id: "w", role: "AXWindow", children: [] }, false);
    expect(() => obs.resolve(3)).toThrow("not on the current screen");
    obs.invalidate();
    expect(() => obs.resolve(1)).toThrow("observe first");
  });
  it("force-full re-sends the whole screen even when it could diff", () => {
    const obs = new HostObservation();
    obs.accept(tree("a"), false);
    expect(obs.accept(tree("b"), true).kind).toBe("full");
  });
  it("rejects a malformed tree node", () => {
    const obs = new HostObservation();
    expect(() => obs.accept({ role: "AXWindow" }, false)).toThrow("Malformed host node");
  });
});

describe("ComputerHostHelper transport", () => {
  function fakeHelper(): string {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-fake-"));
    const path = join(dir, "fake.mjs");
    writeFileSync(path, `
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => {
  buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    if (req.op === "live-frame" && req.watch) {
      const id = req.early ? req.id : String(Number(req.id) - 1);
      process.stdout.write(JSON.stringify({ event: "live-change", id }) + "\\n");
      process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result: { watching: true } }) + "\\n");
      continue;
    }
    if (req.op === "boom") process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: false, error: { code: "NO_WINDOW", message: "x" } }) + "\\n");
    else process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result: { echoed: req.op, env: { frontmostApp: "a", frontmostPid: 1, frontmostKeyWindow: "W", mouse: { x: 1, y: 2 } } } }) + "\\n");
  }
});
`);
    return path;
  }
  it("associates frame changes with their own request even if they arrive before the response", async () => {
    const helper = new ComputerHostHelper(process.execPath, [fakeHelper()]);
    helper.start();
    try {
      const early = await helper.request("live-frame", { watch: true, early: true });
      expect((early.stale as AbortSignal).aborted).toBe(true);
      const next = await helper.request("live-frame", { watch: true });
      expect((next.stale as AbortSignal).aborted).toBe(false);
      await expect(helper.request("observe")).resolves.toMatchObject({ echoed: "observe" });
      await expect(helper.request("boom")).rejects.toBeInstanceOf(HostHelperError);
    } finally {
      helper.stop();
    }
  });

  it("interrupts a pending visual decision when the host shuts down", async () => {
    const helper = new ComputerHostHelper(process.execPath, [fakeHelper()]);
    helper.start();
    try {
      const capture = await helper.request("live-frame", { watch: true });
      const signal = capture.stale as AbortSignal;
      expect(signal.aborted).toBe(false);
      helper.stop();
      expect(signal.aborted).toBe(true);
    } finally {
      helper.stop();
    }
  });

  it("matches responses to requests by id and serializes one in flight", async () => {
    const helper = new ComputerHostHelper(process.execPath, [fakeHelper()]);
    helper.start();
    const r = await helper.request("frontmost");
    expect(r.echoed).toBe("frontmost");
    await expect(helper.request("boom")).rejects.toBeInstanceOf(HostHelperError);
    helper.stop();
  });

  it("releases request listeners when a batch shares one stop signal", async () => {
    const helper = new ComputerHostHelper(process.execPath, [fakeHelper()]);
    const { signal } = new AbortController();
    const remove = vi.spyOn(signal, "removeEventListener");
    helper.start();
    try {
      for (let i = 0; i < 20; i++) await helper.request("frontmost", {}, signal);
      await expect(helper.request("boom", {}, signal)).rejects.toBeInstanceOf(HostHelperError);
      expect(remove).toHaveBeenCalledTimes(21);
    } finally {
      helper.stop();
    }
  });

  it("does not let a cancelled request's late reply consume the next approval response", async () => {
    const helper = new ComputerHostHelper(process.execPath, [fakeHelper()]);
    helper.start();
    const controller = new AbortController();
    const pending = helper.request("frontmost", {}, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("Aborted");
    await expect(helper.request("prepare")).rejects.toThrow("busy");
    await vi.waitFor(async () => {
      expect((await helper.request("frontmost")).echoed).toBe("frontmost");
    });
    helper.stop();
  });
});

describe("rapid input", () => {
  it.each([false, true])("stops between preparation and input, including held approvals (%s)", async required => {
    const stop = new AbortController();
    const calls: string[] = [];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op) {
        calls.push(op);
        if (op === "launch") return { pid: 42 };
        if (op === "prepare") {
          stop.abort();
          return { required, approval: "held", summary: "OK" };
        }
        return { tree: tree("ready") };
      },
    });
    await session.start("Fixture");
    const approve = vi.fn(async () => true);
    await expect(session.steps([{ kind: "click", ref: 3 }, { kind: "click", ref: 3 }], stop.signal, approve)).rejects.toThrow("cancelled");
    expect(approve).not.toHaveBeenCalled();
    expect(calls).toEqual(["launch", "observe", "prepare", ...(required ? ["cancel-approval"] : [])]);
    await session.stop();
  });

  it("resolves changing buttons locally, including updates without a notification", async () => {
    const intervals: number[] = [];
    const sent: string[] = [];
    let available = false;
    const screen = () => ({ id: "w", role: "AXWindow", children: available ? [{ id: "fresh", role: "AXButton", title: "Continue" }] : [] });
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op, params) {
        if (op === "launch") return { pid: 42 };
        if (op === "changes") {
          intervals.push(Number(params?.ms));
          available = true;
          return { changed: false };
        }
        if (op === "act") sent.push((params?.action as { ref: string }).ref);
        return { tree: screen() };
      },
    });
    await session.start("Fixture");
    await session.steps([{ kind: "click", find: "Continue" }]);
    expect(intervals).toEqual([120]);
    expect(sent).toEqual(["fresh"]);
    await session.stop();
  });
});

describe("a cancelled request", () => {
  it("tells the helper, which stops waiting and answers it at once, so the next request is not held up", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-cancel-"));
    const path = join(dir, "h.mjs");
    writeFileSync(path, `
let buf = "", slow;
const answer = (id, result) => process.stdout.write(JSON.stringify({ version: 1, id, ok: true, result }) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line);
    if (req.op === "cancel") { if (slow && req.target === slow.id) { clearTimeout(slow.t); answer(slow.id, { changed: false }); slow = undefined; } continue; }
    if (req.op === "changes") { const id = req.id; slow = { id, t: setTimeout(() => answer(id, { changed: false }), 5000) }; continue; }
    answer(req.id, { echoed: req.op });
  }
});
`);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const controller = new AbortController();
    const t0 = Date.now();
    const waiting = helper.request("changes", { pid: 1, ms: 2000 }, controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(waiting).rejects.toThrow("Aborted");
    expect(await helper.request("end-feed")).toMatchObject({ echoed: "end-feed" });
    await vi.waitFor(async () => { expect((await helper.request("frontmost")).echoed).toBe("frontmost"); }, { timeout: 2000, interval: 20 });
    expect(Date.now() - t0).toBeLessThan(2000);
    helper.stop();
  });
});

describe("ComputerHostSession actions", () => {
  function recordingHelper(): { path: string; log: string } {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-rec-"));
    const path = join(dir, "rec.mjs"), log = join(dir, "acts.jsonl");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let report = "idle", buf = "";
const tree = () => ({ id: "w", role: "AXWindow", children: [
  { id: "e1", role: "AXStaticText", value: report },
  { id: "e2", role: "AXGroup", desc: "pad" }, { id: "e3", role: "AXGroup", desc: "bin" } ] });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => {
  buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      if (req.action.kind === "drag" && req.action.from.x !== 0) report = "dragged";
      result = { tree: tree(), env, envBefore: env, backgroundPreserved: true, actionMs: 3, dragMs: 90 };
      if (req.action.kind === "press-action") {
        report = req.action.ref;
        result = { ...result, via: req.action.count === 2 ? "pointer" : "ax" };
        if (req.action.ref === "e2") result = { ...result, selfActivated: true, restored: true };
        if (req.action.ref === "e3") result = { ...result, backgroundPreserved: false, userInput: true };
        if (req.action.ref === "e1") result = { ...result, backgroundPreserved: false, selfActivated: true, restored: false };
      }
      if (req.action.kind === "menu") result = { ...result, via: "menu", raisedOverUser: true, orderRestored: true };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    return { path, log };
  }
  const acts = (log: string) => readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));

  it("translates drag to pixel ends or resolved refs, and reports whether the tree changed", async () => {
    const { path, log } = recordingHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const moved = await session.act({ kind: "drag", from: { x: 40, y: 100 }, to: { x: 300, y: 220 } }) as Record<string, any>;
    expect(moved.action.effect).toBe("changed");
    expect(moved.dragMs).toBe(90);
    const same = await session.act({ kind: "drag", from: { ref: 3 }, to: { ref: 4 } }) as Record<string, any>;
    expect(same.action.effect).toBe("no_change");
    expect(acts(log)).toEqual([
      { kind: "drag", from: { x: 40, y: 100 }, to: { x: 300, y: 220 } },
      { kind: "drag", from: { ref: "e2", expect: { role: "AXGroup", name: "pad" } }, to: { ref: "e3", expect: { role: "AXGroup", name: "bin" } } },
    ]);
    await session.stop();
  });

  it("refuses mixed, fractional or unknown drag ends before anything is sent", async () => {
    const { path, log } = recordingHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    await expect(session.act({ kind: "drag", from: { ref: 3 }, to: { x: 1, y: 2 } })).rejects.toThrow("same kind");
    await expect(session.act({ kind: "drag", from: { x: 1.5, y: 2 }, to: { x: 3, y: 4 } })).rejects.toThrow("non-negative integer");
    await expect(session.act({ kind: "drag", from: { ref: 99 }, to: { ref: 4 } })).rejects.toThrow("not on the current screen");
    await expect(session.act({ kind: "drag", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } })).resolves.toBeDefined();
    await expect(session.act({ kind: "scroll", ref: 3, direction: "down" })).resolves.toBeDefined();
    expect(acts(log)).toEqual([
      { kind: "drag", from: { x: 1, y: 2 }, to: { x: 3, y: 4 } },
      { kind: "scroll", ref: "e2", expect: { role: "AXGroup", name: "pad" }, direction: "down", amount: 3 },
    ]);
    await session.stop();
  });

  it("never raises the target window over the user's, whatever the action is called", async () => {
    const { path, log } = recordingHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    for (const name of ["Raise", "AXRaise", " Raise "]) {
      await expect(session.act({ kind: "action", ref: 3, name })).rejects.toThrow("in front of the user's");
    }
    await expect(session.act({ kind: "action", ref: 3, name: "Increment" })).resolves.toBeDefined();
    expect(acts(log).map(a => a.action)).toEqual(["AXIncrement"]);
    await session.stop();
  });

  it("clicks fall back to a pointer click, and an app that comes forward or the user's own input is not a failure", async () => {
    const { path, log } = recordingHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const forward = await session.act({ kind: "click", ref: 3, count: 2 }) as Record<string, any>;
    expect(forward.action).toMatchObject({ via: "pointer", selfActivated: true, restored: true });
    const mine = await session.act({ kind: "click", ref: 4, button: "right" }) as Record<string, any>;
    expect(mine.action.ok).toBe(true);
    await expect(session.act({ kind: "click", ref: 2 })).rejects.toThrow("brought itself to the front");
    expect(acts(log).map(a => [a.kind, a.ref, a.count, a.button, a.fallbackClick])).toEqual([
      ["press-action", "e2", 2, "left", true],
      ["press-action", "e3", 1, "right", true],
      ["press-action", "e1", 1, "left", true],
    ]);
    await session.stop();
  });

  it("says a button is back after the prompt its press brought up, so the press may have been swallowed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-swallow-"));
    const path = join(dir, "h.mjs");
    writeFileSync(path, `
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let stage = 0, buf = "";
const kids = () => stage === 1 ? [{ id: "r", role: "AXButton", title: "Reject" }] : [{ id: "s", role: "AXButton", title: "Sign up" }, { id: "t", role: "AXStaticText", value: "form " + stage }];
const tree = () => ({ id: "w", role: "AXWindow", children: kids() });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => {
  buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "act") { stage += 1; result = { tree: tree(), env, envBefore: env, backgroundPreserved: true, via: "ax" }; }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const signUp = await session.act({ kind: "click", ref: 2 }) as Record<string, any>;
    expect(signUp.action.pressAgain).toBeUndefined();
    const reject = await session.act({ kind: "click", ref: 4 }) as Record<string, any>;
    expect(reject.action.pressAgain).toBe("Sign up");
    await session.stop();
  });

  it("sends a trimmed menu path, refuses an empty or long one, and reports a window lifted over the user's", async () => {
    const { path, log } = recordingHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const r = await session.act({ kind: "menu", path: [" Sheet ", "Navigate", "To Next Sheet"] }) as Record<string, any>;
    expect(r.action).toMatchObject({ via: "menu", raisedOverUser: true, orderRestored: true });
    await expect(session.act({ kind: "menu", path: [] })).rejects.toThrow("menu needs path");
    await expect(session.act({ kind: "menu", path: ["a", "b", "c", "d", "e", "f", "g"] })).rejects.toThrow("menu needs path");
    await session.act({ kind: "press", key: "s", modifiers: ["cmd"] });
    expect(acts(log)).toEqual([{ kind: "menu", path: ["Sheet", "Navigate", "To Next Sheet"], window: "w" }, { kind: "press", key: "s", modifiers: ["cmd"], window: "w" }]);
    await session.stop();
  });
});

describe("ComputerHostSession steps", () => {
  it("runs steps in order, shows the screen once, and stops at the first failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-steps-"));
    const path = join(dir, "steps.mjs"), log = join(dir, "acts.jsonl");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let value = "", buf = "";
const tree = () => ({ id: "w", role: "AXWindow", children: [
  { id: "f", role: "AXTextField", value, settable: true }, { id: "go", role: "AXButton", title: "Go" } ] });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line); let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      if (req.action.kind === "set-value") value = req.action.value;
      result = { tree: tree(), env, backgroundPreserved: true, via: "ax" };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const ok = await session.steps([{ kind: "set-value", ref: 2, value: "hi" }, { kind: "click", ref: 3 }]) as Record<string, any>;
    expect(ok.steps.map((s: any) => s.action.effect)).toEqual(["changed", "no_change"]);
    expect(ok.observation).toMatchObject({ kind: "delta", text: '~ [2] textfield = "hi"' });
    const bad = await session.steps([{ kind: "set-value", ref: 2, value: "yo" }, { kind: "click", ref: 77 }, { kind: "press", key: "return" }]) as Record<string, any>;
    expect(bad).toMatchObject({ failed: { step: 2 }, skipped: 1, observation: { text: '~ [2] textfield = "yo"' } });
    expect(readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l).kind)).toEqual(["set-value", "press-action", "set-value"]);
    await session.stop();
  });
});

describe("ComputerHostSession.stop", () => {
  it("waits for a slow release (an app that has to be killed) before stopping the helper", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-release-"));
    const path = join(dir, "slow.mjs"), log = join(dir, "ops.log");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let buf = "";
process.on("SIGTERM", () => { appendFileSync(${JSON.stringify(log)}, "SIGTERM\\n"); process.exit(0); });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => {
  buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    const answer = (result) => process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
    if (req.op === "launch") answer({ pid: 42, env, backgroundPreserved: true });
    else if (req.op === "observe") answer({ tree: { id: "w", role: "AXWindow" }, env });
    // the helper's worst case: the quit grace, then a kill
    else if (req.op === "release") setTimeout(() => { appendFileSync(${JSON.stringify(log)}, "released\\n"); answer({ released: true }); }, 2600);
  }
});
`);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Test");
    const t0 = Date.now();
    await session.stop();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2500);
    await new Promise((r) => setTimeout(r, 200));
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["released", "SIGTERM"]);
  }, 10_000);
});

describe("HostObservation.label", () => {
  it("names an element by its own title or description, else the first text inside it", () => {
    const obs = new HostObservation();
    obs.accept({ id: "w", role: "AXWindow", children: [
      { id: "b1", role: "AXButton", desc: "보내기" },
      { id: "b2", role: "AXButton", children: [{ id: "g", role: "AXGroup", children: [{ id: "t", role: "AXStaticText", value: "  지수민\n님 " }] }] },
      { id: "b3", role: "AXButton" },
    ] }, true);
    expect(obs.label("b1")).toBe("보내기");
    expect(obs.label("b2")).toBe("지수민 님");
    expect(obs.label("b3")).toBeUndefined();
    expect(obs.label("nope")).toBeUndefined();
  });
});

describe("HostObservation.screen", () => {
  it("says which screen: the window title, with the first heading when it adds something", () => {
    const obs = new HostObservation();
    expect(obs.screen()).toBeUndefined();
    obs.accept({ id: "a", role: "AXApplication", children: [{ id: "w", role: "AXWindow", title: "Instagram", children: [
      { id: "h", role: "AXHeading", children: [{ id: "t", role: "AXStaticText", value: "받은  메시지함" }] },
      { id: "h2", role: "AXHeading", title: "추천" },
    ] }] }, true);
    expect(obs.screen()).toBe("Instagram · 받은 메시지함");
    obs.accept({ id: "w", role: "AXWindow", title: "메모 — 장보기", children: [{ id: "h", role: "AXHeading", title: "장보기" }] }, true);
    expect(obs.screen()).toBe("메모 — 장보기");
  });
});

describe("ComputerHostSession steps a person would chain", () => {
  function chatHelper(): { path: string; log: string } {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-chat-"));
    const path = join(dir, "chat.mjs"), log = join(dir, "acts.jsonl");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let opening = -1, sending = -1, draft = "", sent = [], buf = "";
const room = () => opening === 0;
const tree = () => ({ id: "w", role: "AXWindow", title: "Chat", children: [
  { id: "r1", role: "AXRow", children: [{ id: "r1t", role: "AXStaticText", value: "행동대장들" }] },
  { id: "r2", role: "AXRow", children: [{ id: "r2t", role: "AXStaticText", value: "가족" }] },
  { id: "dup1", role: "AXButton", title: "더보기" }, { id: "dup2", role: "AXButton", title: "더보기" },
  ...(room() ? [
    { id: "in", role: "AXTextArea", value: draft, placeholder: "메시지 입력", settable: true },
    { id: "send", role: "AXButton", children: [{ id: "sendt", role: "AXStaticText", value: "전송" }] },
    ...sent.map((m, i) => ({ id: "m" + i, role: "AXStaticText", value: m })),
  ] : []) ] });
const tick = () => { if (opening > 0) opening--; if (sending > 0 && --sending === 0) { sent.push(draft); draft = ""; } };
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line); let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") { tick(); result = { tree: tree(), env }; }
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      if (req.action.ref === "r1") opening = 2;
      if (req.action.kind === "set-value") draft = req.action.value;
      if (req.action.ref === "send") sending = 2;
      result = { tree: tree(), env, backgroundPreserved: true, via: "ax" };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    return { path, log };
  }
  const open = async () => {
    const { path, log } = chatHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Chat");
    return { session, log };
  };

  it("opens a chat, waits for its field, types, sends and waits for the message, in one call", async () => {
    const { session, log } = await open();
    const confirm = vi.fn(async () => true);
    const r = await session.steps([
      { kind: "click", find: "행동대장들" },
      { kind: "wait", for: "전송" },
      { kind: "set-value", find: "메시지", value: "지금 감" },
      { kind: "click", find: "전송" },
      { kind: "wait", for: "지금 감" },
    ], undefined, confirm) as Record<string, any>;
    expect(r.failed).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]).toEqual(["Chat · Chat: 「전송」 누르기\n보낼 글: “지금 감” (then: wait)", undefined, "보내거나 결제할까요?"]);
    expect(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).map((a) => [a.kind, a.ref])).toEqual([["press-action", "r1"], ["set-value", "in"], ["press-action", "send"]]);
    expect(r.steps.filter((s: any) => s.kind === "wait").map((s: any) => s.wait.for)).toEqual(["전송", "지금 감"]);
    expect(r.observation.text).toContain('text "지금 감"');
    await session.stop();
  });

  it("stops at a name that fits several, or that never comes, saying which", async () => {
    const { session } = await open();
    const two = await session.steps([{ kind: "click", find: "더보기" }]) as Record<string, any>;
    expect(two.failed.error).toMatch(/^FIND_AMBIGUOUS: “더보기” fits 2: \[\d+\] button "더보기"; \[\d+\] button "더보기"/);
    const t0 = Date.now();
    const none = await session.steps([{ kind: "wait", for: "없는 글자", seconds: 0.4 }, { kind: "click", find: "가족" }]) as Record<string, any>;
    expect(none).toMatchObject({ failed: { step: 1 }, skipped: 1 });
    expect(none.failed.error).toMatch(/^WAIT_TIMEOUT: “없는 글자” not on screen after 0.4 s/);
    expect(Date.now() - t0).toBeLessThan(2000);
    await session.stop();
  });

  it("pauses on a wait with seconds alone, and the steps after it go on", async () => {
    const { session } = await open();
    const t0 = Date.now();
    const r = await session.steps([{ kind: "wait", seconds: 0.4 }, { kind: "click", find: "가족" }]) as Record<string, any>;
    expect(r.failed).toBeUndefined();
    expect(r.steps[0]).toMatchObject({ kind: "wait", wait: { paused: true } });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
    await session.stop();
  });
});

describe("a ref names the element the model saw", () => {
  const list = (first: string): HostNode => ({ id: "w", role: "AXWindow", children: [
    { id: "r1", role: "AXRow", children: [{ id: "r1t", role: "AXStaticText", value: first }] },
    { id: "b", role: "AXButton", title: "Delete", actions: ["AXPress"] },
  ] });

  it("sends how the element looked, and refuses a ref whose element now shows something else", () => {
    const obs = new HostObservation();
    obs.accept(list("엄마"), true);
    expect(obs.expect(2)).toEqual({ role: "AXRow", name: "엄마" });
    expect(obs.expect(4)).toEqual({ role: "AXButton", name: "Delete" });
    obs.accept(list("회사 단톡"), { show: false });
    expect(() => obs.expect(2)).toThrow(/^REF_CHANGED: \[2\] was row “엄마” when you saw it and is row “회사 단톡” now/);
    expect(obs.expect(4)).toEqual({ role: "AXButton", name: "Delete" });
    expect(obs.expect(2, true)).toEqual({ role: "AXRow", name: "회사 단톡" });
    obs.accept(list("회사 단톡"), false);
    expect(obs.expect(2)).toEqual({ role: "AXRow", name: "회사 단톡" });
  });

  it("a batch stops at a step whose ref moved under it, before it is sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-moved-"));
    const path = join(dir, "h.mjs"), log = join(dir, "acts.jsonl");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let rows = ["엄마", "아빠"], buf = "";
const tree = () => ({ id: "w", role: "AXWindow", children: [
  ...rows.map((r, i) => ({ id: "r" + i, role: "AXRow", children: [{ id: "t" + i, role: "AXStaticText", value: r }] })),
  { id: "new", role: "AXButton", title: "New chat", actions: ["AXPress"] } ] });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line); let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      // a new chat goes on top, and the app's (structural) ids stay with the places
      if (req.action.ref === "new") rows = ["새 대화", ...rows];
      result = { tree: tree(), env, backgroundPreserved: true, via: "ax" };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Chat");
    const r = await session.steps([{ kind: "click", ref: 6 }, { kind: "click", ref: 2 }, { kind: "click", ref: 4 }]) as Record<string, any>;
    expect(r).toMatchObject({ failed: { step: 2 }, skipped: 1 });
    expect(r.failed.error).toMatch(/^REF_CHANGED: \[2\] was row “엄마” when you saw it and is row “새 대화” now/);
    const sent = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(sent).toEqual([{ kind: "press-action", ref: "new", expect: { role: "AXButton", name: "New chat" }, action: "AXPress", fallbackClick: true, count: 1, button: "left" }]);
    const again = await session.steps([{ kind: "click", find: "엄마" }]) as Record<string, any>;
    expect(again.failed).toBeUndefined();
    expect(JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1)!)).toMatchObject({ ref: "r1", expect: { role: "AXRow", name: "엄마" } });
    await session.stop();
  });
});

describe("windows an action brought up", () => {
  function sheetHelper(): { path: string; log: string } {
    const dir = mkdtempSync(join(tmpdir(), "cuhost-sheet-"));
    const path = join(dir, "h.mjs"), log = join(dir, "acts.jsonl");
    writeFileSync(path, `
import { appendFileSync } from "node:fs";
const env = { frontmostApp: "a", frontmostPid: 1, frontmostWindowId: 5, mouse: { x: 1, y: 2 } };
let sheet = false, buf = "";
const tree = () => ({ id: "w", role: "AXWindow", title: "Doc", children: [
  { id: "close", role: "AXButton", title: "Close", actions: ["AXPress"] },
  { id: "title", role: "AXTextField", title: "Title", value: "", settable: true },
  ...(sheet ? [{ id: "sh", role: "AXSheet", children: [
    { id: "save", role: "AXButton", title: "Save", actions: ["AXPress"] }, { id: "dont", role: "AXButton", title: "Don't Save", actions: ["AXPress"] } ] }] : []) ] });
process.stdin.setEncoding("utf8");
process.stdin.on("data", c => { buf += c; let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (!line.trim()) continue;
    const req = JSON.parse(line); let result = { env };
    if (req.op === "launch") result = { pid: 42, env, backgroundPreserved: true };
    if (req.op === "observe") result = { tree: tree(), env };
    if (req.op === "act") {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify(req.action) + "\\n");
      const opens = req.action.ref === "close" && !sheet;
      if (opens) sheet = true;
      if (req.action.ref === "dont") sheet = false;
      result = { tree: tree(), env, backgroundPreserved: true, via: "ax",
        ...(opens ? { openedWindows: [{ kind: "sheet", title: "Save changes?", buttons: ["Save", "Don't Save"] }] } : {}) };
    }
    process.stdout.write(JSON.stringify({ version: 1, id: req.id, ok: true, result }) + "\\n");
  }
});
`);
    return { path, log };
  }

  it("names it with its buttons, and stops the steps that named elements of the screen before it", async () => {
    const { path, log } = sheetHelper();
    const helper = new ComputerHostHelper(process.execPath, [path]);
    helper.start();
    const session = new ComputerHostSession(helper);
    await session.start("Doc");
    const r = await session.steps([{ kind: "click", ref: 2 }, { kind: "set-value", ref: 3, value: "x" }]) as Record<string, any>;
    expect(r.steps[0].action.opened).toEqual([{ kind: "sheet", title: "Save changes?", buttons: ["Save", "Don't Save"] }]);
    expect(r).toMatchObject({ halted: { step: 1 }, skipped: 1 });
    expect(r.halted.why).toBe("a sheet “Save changes?” came up, and the steps after it named elements of the screen before it");
    expect(r.observation.text).toContain('button "Don\'t Save"');
    expect(readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).ref)).toEqual(["close"]);
    await session.steps([{ kind: "click", find: "Don't Save" }]);
    const on = await session.steps([{ kind: "click", ref: 2 }, { kind: "click", find: "Don't Save" }]) as Record<string, any>;
    expect(on.halted).toBeUndefined();
    expect(on.failed).toBeUndefined();
    await session.stop();
  });
});

describe("tooltips", () => {
  it("are shown as the element's tip, and find an icon button by them", () => {
    const obs = new HostObservation();
    const out = obs.accept({ id: "w", role: "AXWindow", children: [
      { id: "trash", role: "AXButton", desc: "trash", help: "Delete everything", actions: ["AXPress"] },
      { id: "ins", role: "AXButton", title: "Insert Row", help: "Adds a row at the top", actions: ["AXPress"] },
    ] }, true);
    expect(out.text).toBe('[1] window\n  [2] button "trash" tip "Delete everything"\n  [3] button "Insert Row" tip "Adds a row at the top"');
    expect(obs.locate("delete everything")).toEqual({ id: "trash", tied: [] });
  });
});
