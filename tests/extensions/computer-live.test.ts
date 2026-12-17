import { describe, expect, it, vi } from "vitest";
import { checkLive, meterFromGoal, runLive, type LiveHost, type LiveModel, type FrameModel } from "../../extensions/lib/computer-live";
import { ComputerHostSession, HostHelperError, HostObservation } from "../../extensions/lib/computer-host";

const buttons = ["Circle", "Square"];
const sample = (n: number) => ({ ticket: String(n), revision: n, available: [buttons[n % 2]], data: "image" + n });
const host = (): LiveHost => ({ sample: vi.fn(async () => sample(1)), act: vi.fn(async () => false), end: vi.fn(async () => {}) });
const model = (): LiveModel => ({
  open: vi.fn(async () => {}), close: vi.fn(), start: vi.fn(async () => {}), update: vi.fn(async () => true),
  answer: () => ({ frame: 1, choice: 2 }),
});

describe("live control", () => {
  it("updates the same active decision with new frames and ignores superseded input", async () => {
    const m = model(), h = host();
    let n = 0, sent = 0;
    h.sample = async () => sample(Math.min(3, ++n));
    m.update = vi.fn(async s => { sent = s.revision; return true; });
    m.answer = () => sent ? { frame: sent, choice: 2 } : undefined;
    const result = await runLive({ goal: "Select", buttons }, h, m);
    expect(result).toMatchObject({ turns: 1, updates: 1, frames: 3, actions: ["Square"] });
    expect(m.start).toHaveBeenCalledTimes(1);
    expect(m.update).toHaveBeenCalledWith(sample(3));
    expect(h.act).toHaveBeenCalledWith(sample(3), "Square", false, expect.any(AbortSignal));
    expect(h.end).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
  });

  it("discards a late answer and rechecks the newest image", async () => {
    const m = model(), h = host();
    let reads = 0, turns = 0;
    h.sample = async () => sample(++reads === 1 ? 1 : 2);
    m.start = async () => { turns++; };
    m.answer = () => turns === 1 ? { frame: 1, choice: 2 } : { frame: 2, choice: 1 };
    expect(await runLive({ goal: "Select", buttons }, h, m)).toMatchObject({ discarded: 1, actions: ["Circle"] });
    expect(h.act).toHaveBeenCalledOnce();
  });

  it("does not execute model output outside the allowed choices", async () => {
    const m = model(), h = host();
    m.answer = () => ({ frame: 1, choice: 11 });
    expect((await runLive({ goal: "Select", buttons }, h, m)).actions).toEqual([]);
    expect(h.act).not.toHaveBeenCalled();
    expect(() => checkLive({ buttons, limit: 9 })).toThrow();
    expect(() => checkLive({ arrows: true, buttons, goal: "Select" })).toThrow();
    expect(() => checkLive({ buttons: ["X", "X"] })).toThrow();
  });

  it("cancels an in-flight decision and releases both resources", async () => {
    const m = model(), h = host(), cancel = new AbortController();
    m.start = async () => { cancel.abort(); };
    await expect(runLive({ goal: "Select", buttons }, h, m, cancel.signal)).rejects.toThrow();
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
  });

  it("does not repeat a held button and drops tickets rejected by the helper", async () => {
    const h = host();
    let n = 0;
    h.sample = async () => sample([1, 2, 4, 5][n++]);
    h.act = vi.fn(async s => { if (s.revision === 1) throw new HostHelperError("LIVE_CHANGED", "expired"); return false; });
    expect(await runLive({ buttons, limit: 2 }, h)).toMatchObject({ discarded: 1, actions: ["Circle", "Square"] });
    expect(h.act).toHaveBeenCalledTimes(3);
  });

  it("fails closed when an old helper cannot attest isolation", async () => {
    const calls: string[] = [];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op) { calls.push(op); return { pid: 42 }; },
    });
    await expect(session.start("Fixture", undefined, true)).rejects.toThrow("verify an isolated");
    expect(calls).toEqual(["launch-live"]);
    await session.stop();
  });

  it("keeps all standard actions and approval targets out of an isolated session", async () => {
    const calls: string[] = [];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op) {
        calls.push(op);
        if (op === "launch-live") return { pid: 42, liveOnly: true };
        return { tree: { id: "w", role: "AXWindow" } };
      },
    });
    await session.start("Fixture", undefined, true);
    for (const fn of [() => session.targets("A"), () => session.selectTarget("a"), () => session.resume(),
      () => session.act({ kind: "click", ref: 1 }), () => session.steps([{ kind: "click", ref: 1 }])]) {
      await expect(fn()).rejects.toThrow("isolated session");
    }
    await session.stop();
    expect(calls).toEqual(["launch-live", "observe", "release"]);
  });

  it("accepts named radio tabs with AXPress and rejects ambiguity even across roles", () => {
    const obs = new HostObservation();
    const tab = { id: "r", role: "AXRadioButton", title: "Audio", actions: ["AXPress"] };
    const button = { ...tab, id: "b", role: "AXButton" };
    const tree = { id: "w", role: "AXWindow" };
    obs.accept({ ...tree, children: [tab, { ...button, enabled: false }] }, true);
    expect(obs.expect(obs.liveButton("Audio"), true)).toEqual({ role: tab.role, name: tab.title });
    obs.accept({ ...tree, children: [tab, button] }, true);
    expect(() => obs.liveButton("Audio")).toThrow("Ambiguous");
    for (const node of [{ ...tab, role: "AXLink" }, { ...tab, enabled: false }, { ...tab, offscreen: true }, { ...tab, actions: [] }]) {
      obs.accept({ ...tree, children: [node] }, true);
      expect(obs.liveButton("Audio")).toBeUndefined();
    }
  });

  it("passes the same verified ticket through both native checks and refuses final steps", async () => {
    const tree = { id: "w", role: "AXWindow", children: [{ id: "fresh", role: "AXButton", title: "Circle", actions: ["AXPress"] }] };
    const calls: string[] = [];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op, params) {
        calls.push(op);
        if (op === "launch") return { pid: 42 };
        if (op === "live-frame") { expect(params?.pixels).toBe(false); return { tree, ticket: "a", revision: 1 }; }
        if (op === "act" || op === "prepare") expect(params?.action).toMatchObject({ kind: "press-action", ref: "fresh", liveTicket: "a" });
        return { tree };
      },
    });
    await session.start("Fixture");
    for (const sensitive of ["Send", "Post and pay", "메시지 전송", "영구 삭제", "Allow access", "Ｓｅｎｄ", "De\u200blete all", "全部删除"]) {
      await expect(session.live({ buttons: [sensitive] })).rejects.toThrow("send or pay");
    }
    expect((await session.live({ buttons })).actions).toEqual(["Circle"]);
    expect(calls).toEqual(["launch", "observe", "live-frame", "prepare", "act", "end-feed"]);
    await session.stop();
  });
});

describe("local text recognition", () => {
  it("uses the matched line without uploading pixels, then stops if focus changed", async () => {
    const tree = { id: "w", role: "AXWindow", children: buttons.map((title, i) => ({ id: "b" + i, role: "AXButton", title, actions: ["AXPress"] })) };
    const cues = ["Find circle", "Find square"];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op, params) {
        if (op === "launch") return { pid: 42 };
        if (op === "live-frame") {
          expect(params).toMatchObject({ pixels: false, cues });
          return { tree, ticket: "v", revision: 1, cue: 1 };
        }
        if (op === "act") {
          expect(params?.action).toMatchObject({ ref: "b1", liveTicket: "v" });
          return { tree, backgroundPreserved: false, liveFocusChanged: true };
        }
        return { tree };
      },
    });
    await session.start("Fixture");
    expect(await session.live({ buttons, cues, limit: 3 })).toMatchObject({ actions: ["Square"], reason: "window changed" });
    await session.stop();
  });
  it("accepts only exact numbered controls and safe mutually exclusive statuses", () => {
    const plain = { buttons: ["1", "11", "21"], numbered: { match: "Next", others: ["Skip"] } };
    expect(() => checkLive(plain)).not.toThrow();
    for (const invalid of [
      { buttons: ["Next", "1"] }, { buttons: ["1"] }, { goal: "Next" }, { cues: ["A", "B", "C"] },
      { numbered: { match: "Next", others: ["Next"] } }, { numbered: { match: "Next", others: [] } },
      { numbered: { match: "Send", others: ["Hold"] } }, { numbered: { match: "N.*", others: ["Skip"] } },
    ]) expect(() => checkLive({ ...plain, ...invalid })).toThrow();
  });
  it("requires exact row labels, an entire table region and one unambiguous rule", () => {
    const box = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
    const withTable = { buttons, region: box };
    expect(() => checkLive({ ...withTable, row: { match: "Free", others: ["Busy"] } })).not.toThrow();
    expect(() => checkLive({ ...withTable, row: { highlight: "blue" } })).not.toThrow();
    expect(() => checkLive({ buttons, row: { highlight: "blue" } })).toThrow();
    expect(() => checkLive({ ...withTable, goal: "Find", row: { highlight: "green" } })).toThrow();
    expect(() => checkLive({ ...withTable, row: { match: "Free", others: ["Free"] } })).toThrow();
    expect(() => checkLive({ ...withTable, row: { match: "Circle", others: ["Busy"] } })).toThrow();
    expect(() => checkLive({ ...withTable, row: { highlight: "blue", match: "Free", others: ["Busy"] } })).toThrow();
    expect(() => checkLive({ ...withTable, row: { match: "Free", others: [] } })).toThrow();
  });

  it("rejects incomplete and conflicting choices", () => {
    expect(() => checkLive({ buttons, cues: ["X"] })).toThrow();
    expect(() => checkLive({ buttons, cues: ["X", "Y"], goal: "select" })).toThrow();
    expect(() => checkLive({ arrows: true, cues: ["L", "R", "U", "D"] })).not.toThrow();
  });
});

const region = { x: 0.1, y: 0.2, width: 0.8, height: 0.6 };
const localGoal = { engine: "local" as const, buttons, goal: "Select the shape in the picture" };
function local(): FrameModel {
  return {
    open: vi.fn(async () => {}), close: vi.fn(),
    predict: vi.fn(async frame => ({ frame: frame.revision, choice: 1 + frame.revision % 2, score: 0.98, ms: 82 })),
  };
}

describe("on-device live decisions", () => {
  it("starts capture during local warmup and rechecks the latest image before inference", async () => {
    const h = host(), m = local();
    let n = 0, started = false;
    let ready!: () => void;
    m.needsWarmup = () => true;
    m.open = () => new Promise(resolve => { started = true; ready = resolve; });
    h.sample = async () => {
      expect(started).toBe(true);
      if (++n === 1) { ready(); return sample(1); }
      return sample(4);
    };
    const report = await runLive(localGoal, h, m);
    expect(report).toMatchObject({ frames: 2, actions: ["Circle"], firstFrameMs: expect.any(Number), startupMs: expect.any(Number) });
    expect(m.predict).toHaveBeenCalledExactlyOnceWith(sample(4), undefined);
    expect(h.end).toHaveBeenCalledOnce();
  });

  it("cancels the overlapping capture if the worker fails to open", async () => {
    const h = host(), m = local();
    const stopped = vi.fn();
    m.needsWarmup = () => true;
    m.open = async () => { throw new Error("Unavailable"); };
    h.sample = (_ticket, _pixels, signal) => new Promise(resolve => {
      signal.addEventListener("abort", () => { stopped(); resolve(undefined); });
    });
    await expect(runLive(localGoal, h, m)).rejects.toThrow("Unavailable");
    expect(stopped).toHaveBeenCalledOnce();
    expect(h.end).toHaveBeenCalledOnce();
    expect(h.act).not.toHaveBeenCalled();
  });

  it("rejects a regressing revision or a ticket attached to changed pixels", async () => {
    for (const changed of [sample(1), { ...sample(3), ticket: "2" }, { ...sample(2), ticket: "3" }]) {
      const h = host();
      let n = 0;
      h.sample = async () => [sample(2), changed][n++];
      await expect(runLive(localGoal, h, local())).rejects.toThrow("frame identity");
      expect(h.act).not.toHaveBeenCalled();
      expect(h.end).toHaveBeenCalledOnce();
    }
  });

  it("drops superseded predictions and reads only the latest distinct image", async () => {
    const h = host(), m = local();
    let n = 0;
    h.sample = async () => [sample(1), sample(8), undefined, undefined][n++];
    const report = await runLive(localGoal, h, m);
    expect(report).toMatchObject({ engine: "local", frames: 2, turns: 2, inferenceMs: [82, 82], discarded: 1, actions: ["Circle"] });
    expect(m.predict).toHaveBeenNthCalledWith(2, sample(8), undefined);
    expect(h.act).toHaveBeenCalledTimes(1);
    expect(h.act).toHaveBeenCalledWith(sample(8), "Circle", false, expect.any(AbortSignal));
    expect(h.end).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
  });

  it("skips a gap in motion, revalidates consecutive pictures and sends a single plain arrow", async () => {
    const h = host(), m = local();
    let n = 0;
    h.sample = async () => [sample(1), sample(1), sample(3), sample(4), undefined][n++];
    expect(await runLive({ motion: "follow", arrows: true, region }, h, m)).toMatchObject({ frames: 3, actions: ["left"] });
    expect(m.predict).toHaveBeenCalledExactlyOnceWith(sample(4), sample(3));
    expect(h.act).toHaveBeenCalledExactlyOnceWith(sample(4), "left", true, expect.any(AbortSignal));
  });

  it("starts a new comparison after each input and never uses a pre-action reference twice", async () => {
    const h = host(), m = local();
    let n = 0;
    h.sample = async () => [sample(1), sample(2), undefined, sample(3), sample(5), undefined][n++];
    expect(await runLive({ ...localGoal, compare: true, limit: 2 }, h, m)).toMatchObject({ actions: ["Circle", "Square"] });
    expect(m.predict).toHaveBeenNthCalledWith(1, sample(2), sample(1));
    expect(m.predict).toHaveBeenNthCalledWith(2, sample(5), sample(3));
  });

  it.each([0, 0.919, NaN, Infinity, undefined])("keeps weak or missing scores out of input (%s)", async score => {
    const m = local(), h = host();
    m.predict = async () => ({ frame: 1, choice: 2, score });
    expect(await runLive(localGoal, h, m)).toMatchObject({ reason: "no confident choice", actions: [] });
    expect(h.act).not.toHaveBeenCalled();
  });

  it("stops on a duplicate button even when the picture keeps changing", async () => {
    const m = local(), h = host();
    let n = 0;
    h.sample = async () => sample(++n < 3 ? 1 : 3);
    expect(await runLive({ ...localGoal, limit: 2 }, h, m)).toMatchObject({ reason: "same target", actions: ["Square"] });
    expect(h.act).toHaveBeenCalledTimes(1);
  });

  it("stops on a local worker failure without falling back to a cloud session", async () => {
    const h = host(), m = local();
    m.predict = async () => { throw new Error("Worker offline"); };
    await expect(runLive(localGoal, h, m)).rejects.toThrow("Worker offline");
    await expect(runLive(localGoal, h, model())).rejects.toThrow();
    expect(h.end).toHaveBeenCalledOnce();
    expect(h.act).not.toHaveBeenCalled();
    expect(m.close).toHaveBeenCalledOnce();
  });

  it("never commits a reply that arrived after cancellation", async () => {
    const h = host(), m = local(), controller = new AbortController();
    m.predict = async () => {
      controller.abort(new Error("Stop now"));
      return { frame: 1, choice: 2, score: 1 };
    };
    await expect(runLive(localGoal, h, m, controller.signal)).rejects.toThrow("Stop now");
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
    expect(m.close).toHaveBeenCalledOnce();
  });

  it("turns only complete positive range instructions into a local numeric decision", () => {
    const options = { region, buttons: ["Wait", "Ready", "Pause"] };
    expect(meterFromGoal({ ...options, goal: "Pick Pause over 84%, Wait below 9.2%, Ready otherwise." })).toEqual({
      options: { ...options, meter: { cuts: [9.2, 84], unit: "%" } }, equalBelow: [false, true],
    });
    expect(meterFromGoal({ region, buttons: ["따뜻", "적정", "한파"], goal: "26°C 이상이면 따뜻, 그 외에는 적정, -3.5°C 이하면 한파." })).toMatchObject({
      options: { buttons: ["한파", "적정", "따뜻"], meter: { cuts: [-3.5, 26], unit: "°C" } }, equalBelow: [true, false],
    });
    expect(meterFromGoal({ region, buttons, goal: "Square >= 0px, otherwise Circle" })).toMatchObject({
      options: { buttons, meter: { cuts: [0], unit: "px" } }, equalBelow: [false],
    });
    const goal = "Wait under 5%, Pause at least 75%, Ready otherwise";
    for (const invalid of [
      goal + " and click", goal.replace("75%", "75px"), goal.replace("75%", "5%"), goal.replace("Pause", "Wait"),
      goal.replace("Pause", "Skip"), goal.replace("5%", "five"), goal.replace("under", "not under"),
    ]) expect(meterFromGoal({ ...options, goal: invalid })).toBeUndefined();
    expect(meterFromGoal({ ...options, goal, engine: "codex" })).toBeUndefined();
    expect(meterFromGoal({ ...options, goal, compare: true })).toBeUndefined();
    expect(meterFromGoal({ ...options, goal, region: undefined })).toBeUndefined();
  });

  it("keeps tile analysis local and rejects competing rules, missing bounds and invalid grids", () => {
    const tile = { tiles: 4, arrows: true, region, engine: "local" } as const;
    expect(() => checkLive(tile)).not.toThrow();
    for (const tiles of [0, 2, 3.5, 7, NaN, Infinity]) expect(() => checkLive({ ...tile, tiles })).toThrow();
    for (const bad of [
      { engine: "codex" as const }, { buttons }, { arrows: false }, { region: undefined }, { goal: "Other" },
      { compare: true }, { motion: "follow" as const }, { cues: ["a", "b", "c", "d"] }, { meter: { cuts: [1, 2, 3] } },
    ]) expect(() => checkLive({ ...tile, ...bad })).toThrow();
  });

  it("waits for a steady grid and commits only a prediction that reached its own frame", async () => {
    const h = host(), m = local();
    const input = [sample(1), sample(2), sample(2), undefined, sample(3), sample(3), undefined, undefined];
    h.waitOnFrame = true;
    h.sample = vi.fn(async () => input.shift());
    m.acted = vi.fn();
    const report = await runLive({ tiles: 4, arrows: true, region }, h, m);
    expect(report).toMatchObject({ actions: ["right"], discarded: 2, frames: 3, turns: 2 });
    expect(m.predict).toHaveBeenCalledTimes(2);
    expect(m.acted).toHaveBeenCalledExactlyOnceWith(sample(3));
    expect(h.act).toHaveBeenCalledExactlyOnceWith(sample(3), "right", true, expect.any(AbortSignal));
  });

  it("validates bounded crops, time order, local-only controls and numeric intervals", () => {
    expect(() => checkLive({ ...localGoal, region, limit: 8 })).not.toThrow();
    expect(() => checkLive({ ...localGoal, engine: "codex", limit: 4 })).toThrow();
    for (const r of [{ x: -0.1 }, { width: 0 }, { height: 0.81 }, { y: NaN }, { x: Infinity }, { extra: 1 }]) {
      expect(() => checkLive({ ...localGoal, region: { ...region, ...r } })).toThrow();
    }
    expect(() => checkLive({ buttons, region })).toThrow();
    expect(() => checkLive({ ...localGoal, compare: true, engine: "codex" })).toThrow();
    expect(() => checkLive({ motion: "follow", region, arrows: true, goal: "Move" })).toThrow();
    expect(() => checkLive({ motion: "opposite", arrows: true })).toThrow();
    expect(() => checkLive({ motion: "opposite", arrows: true, region, engine: "codex" })).toThrow();
    expect(() => checkLive({ region, buttons, meter: { cuts: [20], unit: "%" } })).not.toThrow();
    expect(() => checkLive({ ...localGoal, region, meter: { cuts: [20] } })).toThrow();
    expect(() => checkLive({ buttons, meter: { cuts: [20] } })).toThrow();
    for (const cuts of [[30, 20], [20, 20], [], [22, NaN], [20]]) {
      expect(() => checkLive({ region, buttons: [...buttons, "Triangle"], meter: { cuts } })).toThrow();
    }
  });

  it.each([undefined, "dense", "labels", "tiles"] as const)("asks for %s local detail and propagates the native dispatch clock", async detail => {
    const tree = { id: "w", role: "AXWindow", children: buttons.map(title => ({ id: "ref" + title, role: "AXButton", title, actions: ["AXPress"] })) };
    const calls: string[] = [];
    const session = new ComputerHostSession({
      start() {}, stop() {}, async takeSecret() {},
      async request(op, params) {
        calls.push(op);
        if (op === "launch") return { pid: 44 };
        if (op === "live-frame") {
          expect(params).toMatchObject({ pixels: true, compact: true, region });
          expect(params?.detail).toBe(detail);
          if (params?.previous) return { unchanged: true };
          return { ...sample(1), tree };
        }
        if (op === "prepare" || op === "act") {
          expect(params?.action).toMatchObject({ action: "AXPress", liveTicket: "1", ref: "refSquare" });
        }
        return { tree, dispatchMs: 104.7 };
      },
    });
    await session.start("Fixture");
    expect(await session.live({ ...localGoal, region }, undefined, { ...local(), detail: () => detail })).toMatchObject({ actions: ["Square"], dispatchMs: [104.7] });
    expect(calls).toEqual(["launch", "observe", "live-frame", "live-frame", "prepare", "act", "end-feed"]);
    await session.stop();
  });
});
