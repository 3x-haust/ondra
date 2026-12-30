import { describe, expect, it, vi } from "vitest";
import { applyEdits, route, type Build } from "./edit";
import { inRange } from "./kit";
import { listScene, troubles } from "./look";
import { blank, mergeScenes, parseScene, sameScene, sceneText, type El, type Scene } from "./scene";
import { keepInStep, type Sheet } from "./sync";

const box = (id: string, x = 0, y = 0, more: Partial<El> = {}): El => ({ id, type: "rectangle", x, y, width: 100, height: 60, version: 1, ...more });
const scene = (...elements: El[]): Scene => ({ ...blank(), elements });
const ids = (s: Scene) => s.elements.map((e) => e.id);
const at = (s: Scene, id: string) => s.elements.find((e) => e.id === id)!;

const build: Build = (list) =>
  list.flatMap((s: any) => {
    const { label, ...e } = s;
    const body = { width: 100, height: 60, boundElements: null, ...e } as El;
    if (e.type === "text") return [{ ...body, width: e.text.length * 10, height: 20, originalText: e.text }];
    if (!label) return [body];
    const width = label.text.length * 10;
    return [body, { ...label, type: "text", originalText: label.text, containerId: e.id, width, height: 20, x: e.x + (body.width - width) / 2, y: e.y + (body.height - 20) / 2 } as El];
  });
let made = 0;
const edit = (s: Scene, edits: Parameters<typeof applyEdits>[1]) => applyEdits(s, edits, build, () => `new${++made}`);

describe("a drawing file", () => {
  it("reads back what it writes, and an empty file is a blank drawing", () => {
    const s = scene(box("a"), box("b", 200));
    expect(parseScene(sceneText(s))).toEqual(s);
    expect(parseScene(" ")).toEqual(blank());
    expect(() => parseScene("[]")).toThrow();
    expect(() => parseScene("{")).toThrow();
  });

  it("keeps both sides' changes, and mine where both changed one shape", () => {
    const base = scene(box("a"), box("b"), box("c"), box("d"));
    const mine = scene(box("a", 5), box("b"), box("d", 9), box("mine"));
    const theirs = scene(box("a", 7), box("b", 8), box("c"), box("theirs"));
    const out = mergeScenes(base, mine, theirs);
    expect(ids(out).sort()).toEqual(["a", "b", "d", "mine", "theirs"]);
    expect(at(out, "a").x).toBe(5);
    expect(at(out, "b").x).toBe(8);
    expect(at(out, "d").x).toBe(9);
  });

  it("keeps my stacking and does not take a version bump for a change", () => {
    const base = scene(box("a"), box("b"));
    expect(ids(mergeScenes(base, scene(box("b"), box("a")), scene(box("a"), box("b"), box("c"))))).toEqual(["b", "a", "c"]);
    expect(sameScene(base, scene(box("a", 0, 0, { version: 9, index: "a1" }), box("b")))).toBe(true);
    expect(sameScene(base, scene(box("b"), box("a")))).toBe(false);
  });
});

describe("drawing by an agent", () => {
  it("knows which font parts a text needs", () => {
    expect(inRange("U+20-7e, U+ac00-ac10", ["각".codePointAt(0)!])).toBe(true);
    expect(inRange("U+20-7e,U+b9??", ["각".codePointAt(0)!])).toBe(false);
    expect(inRange("U+ac??", ["각".codePointAt(0)!])).toBe(true);
  });

  it("joins boxes with arrows that stop at their edges and belong to both", () => {
    const { scene: s } = edit(blank(), { add: [{ id: "a", x: 0, y: 0, text: "one" }, { id: "b", x: 300, y: 0, text: "two" }, { id: "go", type: "arrow", from: "a", to: "b", text: "next" }] });
    const go = at(s, "go");
    expect([go.x, go.y, go.points]).toEqual([166, 40, [[0, 0], [128, 0]]]);
    expect([go.startBinding?.elementId, go.endBinding?.elementId]).toEqual(["a", "b"]);
    expect(at(s, "a").boundElements).toContainEqual({ id: "go", type: "arrow" });
    expect(listScene(s)).toContain('go arrow a -> b at 166,40 size 128x0 "next"');
    expect(troubles(s)).toEqual([]);
  });

  it("takes the text and the arrows along when a box moves", () => {
    const first = edit(blank(), { add: [{ id: "a", x: 0, y: 0, text: "one" }, { id: "b", x: 300, y: 0 }, { id: "go", type: "arrow", from: "a", to: "b" }] }).scene;
    const { scene: s } = edit(first, { change: [{ id: "b", x: 0, y: 300, text: "two" }] });
    expect(at(s, "go").points).toEqual([[0, 0], [0, 208]]);
    expect(s.elements.filter((e) => e.containerId === "b").map((e) => e.originalText)).toEqual(["two"]);
    expect(at(s, "b").boundElements).toHaveLength(2);
    expect(at(s, "b").version).toBeGreaterThan(at(first, "b").version ?? 1);
    expect(s.elements.filter((e) => e.containerId === "a")).toHaveLength(1);
  });

  it("removes a box with its text and its arrows, and says which arrows went", () => {
    const first = edit(blank(), { add: [{ id: "a", x: 0, y: 0, text: "one" }, { id: "b", x: 300, y: 0 }, { id: "go", type: "arrow", from: "a", to: "b", text: "x" }] }).scene;
    const out = edit(first, { remove: ["a"] });
    expect(ids(out.scene)).toEqual(["b"]);
    expect(out.dropped).toEqual(["go"]);
    expect(at(out.scene, "b").boundElements).toEqual([]);
  });

  it("points an arrow somewhere else and lets go of the old box", () => {
    const first = edit(blank(), { add: [{ id: "a", x: 0, y: 0 }, { id: "b", x: 300, y: 0 }, { id: "c", x: 0, y: 300 }, { id: "go", type: "arrow", from: "a", to: "b" }] }).scene;
    const { scene: s } = edit(first, { change: [{ id: "go", to: "c" }] });
    expect(at(s, "go").endBinding?.elementId).toBe("c");
    expect(at(s, "b").boundElements).toEqual([]);
    expect(at(s, "c").boundElements).toEqual([{ id: "go", type: "arrow" }]);
  });

  it("changes nothing when one edit is wrong, and names every fault", () => {
    const s = scene(box("a"));
    expect(() => edit(s, { add: [{ id: "a", x: 0, y: 0 }, { type: "arrow", from: "a", to: "zz" }, { type: "star", x: 0, y: 0 }], remove: ["no"] })).toThrow(/no "no"[\s\S]*is taken[\s\S]*"star"[\s\S]*"zz"/);
    expect(ids(s)).toEqual(["a"]);
  });

  it("goes around by via", () => {
    expect(route(box("a"), box("b", 300), [[50, 200], [350, 200]])).toEqual([[50, 66], [50, 200], [350, 200], [350, 66]]);
  });

  it("sees overlaps, an arrow through a box and an arrow too short for its words", () => {
    const { scene: s } = edit(blank(), {
      add: [
        { id: "a", x: 0, y: 0 }, { id: "mid", x: 200, y: 0 }, { id: "b", x: 400, y: 0 }, { id: "on", x: 430, y: 30 },
        { id: "go", type: "arrow", from: "a", to: "b" }, { id: "short", type: "arrow", from: "a", to: "mid", text: "too long" },
      ],
    });
    const out = troubles(s).join("\n");
    expect(out).toContain("rectangle b and rectangle on overlap");
    expect(out).toContain("arrow go runs through rectangle mid");
    expect(out).toContain("too short for its text");
  });
});

describe("one file, two hands", () => {
  function desk(start: Scene) {
    const file = { text: sceneText(start), modified: 1 };
    let shown = start;
    let busy = false;
    const sheet: Sheet = { now: () => shown, clean: (s) => s, put: (s) => void (shown = s), busy: () => busy };
    const failed = vi.fn();
    const sync = keepInStep(
      {
        stat: async () => file.modified,
        read: async () => ({ ...file }),
        write: async (text, expect) => {
          if (expect !== file.modified) throw "CHANGED";
          file.text = text;
          return ++file.modified;
        },
      },
      sheet,
      failed,
    );
    return {
      sync, failed,
      agent: (s: Scene | string) => ((file.text = typeof s === "string" ? s : sceneText(s)), file.modified++),
      me: (s: Scene) => (sync.touch(), (shown = s)),
      hold: (on: boolean) => (busy = on),
      live: (id: string) => at(shown, id),
      shown: () => ids(shown),
      saved: () => ids(parseScene(file.text)),
      modified: () => file.modified,
    };
  }

  it("does not write a file that is only looked at", async () => {
    const d = desk(scene(box("a")));
    await d.sync.open();
    await d.sync.step();
    expect(d.modified()).toBe(1);
  });

  it("saves a shape that is changed in place again after a save, mine or the agent's", async () => {
    const d = desk(scene(box("a")));
    await d.sync.open();
    d.agent(scene(box("a"), box("agent")));
    await d.sync.step();
    d.sync.touch();
    for (const id of ["a", "agent", "a"]) {
      const was = d.modified();
      d.live(id).x += 5;
      await d.sync.step();
      expect(d.modified()).toBe(was + 1);
    }
  });

  it("shows what the agent drew and saves what I drew", async () => {
    const d = desk(scene(box("a")));
    await d.sync.open();
    d.agent(scene(box("a"), box("agent")));
    await d.sync.step();
    expect(d.shown()).toEqual(["a", "agent"]);
    d.me(scene(box("a"), box("agent"), box("me")));
    await d.sync.step();
    expect(d.saved()).toEqual(["a", "agent", "me"]);
  });

  it("loses neither when both draw at once, also when it closes", async () => {
    const d = desk(scene(box("a")));
    await d.sync.open();
    d.me(scene(box("a"), box("me")));
    d.agent(scene(box("a"), box("agent")));
    await d.sync.flush();
    expect(d.saved().sort()).toEqual(["a", "agent", "me"]);
    expect(d.failed).not.toHaveBeenCalled();
  });

  it("waits while a shape is in hand, and past a half-written file", async () => {
    const d = desk(scene(box("a")));
    await d.sync.open();
    d.hold(true);
    d.agent(scene(box("a"), box("agent")));
    await d.sync.step();
    expect(d.shown()).toEqual(["a"]);
    d.hold(false);
    d.agent('{"type": "excali');
    await d.sync.step();
    expect(d.shown()).toEqual(["a"]);
    d.me(scene(box("a"), box("me")));
    await d.sync.step();
    d.agent(scene(box("a"), box("agent")));
    await d.sync.step();
    expect(d.saved().sort()).toEqual(["a", "agent", "me"]);
  });
});
