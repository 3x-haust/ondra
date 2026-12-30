import { expect, it } from "vitest";
import { labOn, labPatch } from "./pet";

const cfg = { on: false, ids: ["default"], size: 88 };

it("turns the whole feature on and off with one switch", () => {
  expect(labPatch("hands", true)).toEqual({ hands: true, talk: true, on: true });
  expect(labPatch("hands", false)).toEqual({ hands: false, talk: false });
  expect(labPatch("talk", false)).toEqual({ talk: false });
});

it("shows it as off while the pet is off, and the microphone as off with it", () => {
  expect(labOn({ ...cfg, hands: true, talk: true }, "hands")).toBe(false);
  expect(labOn({ ...cfg, on: true, talk: true }, "talk")).toBe(false);
  expect(labOn({ ...cfg, on: true, hands: true }, "hands")).toBe(true);
  expect(labOn({ ...cfg, on: true, hands: true, talk: true }, "talk")).toBe(true);
});
