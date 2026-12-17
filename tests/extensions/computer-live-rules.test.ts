import { describe, expect, it } from "vitest";
import { LiveRules, motion, tileMove } from "../../extensions/lib/computer-live-rules";

const picture = (x: number, y: number, w = 96) => {
  const data = Buffer.alloc(w * 96 * 4, 255);
  for (let j = y; j < y + 14; j++) {
    for (let i = x; i < x + 14; i++) data.fill(0, (j * w + i) * 4, (j * w + i) * 4 + 3);
  }
  return Buffer.concat([Buffer.from("RGBX"), Buffer.from([w / 32, 3]), data]).toString("base64");
};

const region = { x: 0, y: 0, width: 1, height: 1 };
const example = [1, 1, 2, 0, 0, 2, 1, 0, 3];

describe("live motion without a model", () => {
  const start = picture(39, 39);
  it.each([[20, 39, 1], [52, 39, 2], [39, 22, 3], [39, 58, 4]])("tracks a change to (%i,%i) in either direction", (x, y, expected) => {
    const next = picture(x, y);
    expect(motion(start, next, false)).toBe(expected);
    expect(motion(start, next, true)).toBe(motion(next, start, false));
    expect(motion(start, next, true)).not.toBe(expected);
  });
  it("abstains for malformed and ambiguous frames and nonconsecutive samples", async () => {
    for (const other of [undefined, "RGBX", start, picture(40, 40), picture(12, 12), picture(9, 39, 64)]) {
      expect(motion(start, other, false)).toBe(0);
    }
    const rule = new LiveRules();
    await rule.open({ arrows: true, region, motion: "follow" }, new AbortController().signal);
    expect((await rule.predict({ ticket: "3", revision: 3, available: [], data: picture(20, 39) },
      { ticket: "1", revision: 1, available: [], data: start })).choice).toBe(0);
    rule.close();
  });
});

describe("numeric grid control without a model", () => {
  it("requires an exact board and a possible action", () => {
    for (const invalid of [[], [255], Array(9).fill(0), [1, 2, 1, 2, 1, 2, 1, 2, 1], [17, ...example.slice(1)]]) {
      expect(tileMove(invalid, 3)).toBeUndefined();
    }
    expect(tileMove(example, 3)?.choice).toBeGreaterThan(0);
    expect(tileMove(example, 3, example)).toBeUndefined();
    expect(tileMove(example, 3, [0, 0, ...example.slice(2)])).toBeUndefined();
    expect(tileMove(example, 3, [0, ...example.slice(1)])).toBeDefined();
  });
  it("commits only the observed transition, resetting at close", async () => {
    const rule = new LiveRules();
    const options = { arrows: true, region, tiles: 3 };
    const current = { ticket: "1", revision: 1, available: [], data: Buffer.from(example).toString("base64") };
    await rule.open(options, new AbortController().signal);
    expect((await rule.predict(current)).choice).not.toBe(0);
    expect(() => rule.acted({ ...current, revision: 2 })).toThrow();
    rule.acted(current);
    expect((await rule.predict({ ...current, revision: 2 })).choice).toBe(0);
    rule.close();
    await rule.open(options, new AbortController().signal);
    expect((await rule.predict(current)).choice).not.toBe(0);
  });
});
