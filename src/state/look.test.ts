import { expect, it } from "vitest";
import { checkedLook, sentLook } from "./look";

it("carries a look over the wire, cleared parts too", () => {
  const wire = JSON.parse(JSON.stringify(sentLook({ icon: undefined, emoji: "🐙", colors: [{ h: 200, c: 0.1 }], theme: 40 })));
  const look = checkedLook(wire)!;
  expect(look).toEqual({ icon: undefined, emoji: "🐙", colors: [{ h: 200, c: 0.1 }], theme: 40 });
  expect("icon" in look).toBe(true);
});

it("refuses what the look popovers can't make", () => {
  for (const bad of [null, [], { name: "" }, { name: null }, { hue: 40 }, { theme: 101 }, { colors: [] }, { colors: [{ h: 1 }] }, { id: "x" }, { __proto__x: 1 }]) expect(checkedLook(bad)).toBeUndefined();
});
