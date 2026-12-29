import { describe, expect, it } from "vitest";
import { inPinOrder, placedAt } from "./pins";

describe("pins", () => {
  it("keeps the chosen order and puts new pins last", () => {
    expect(inPinOrder([{ id: "new" }, { id: "b" }, { id: "a" }], ["a", "b", "gone"]).map((x) => x.id)).toEqual(["a", "b", "new"]);
  });
  it("moves a pin or inserts one where it was dropped", () => {
    expect(placedAt(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
    expect(placedAt(["a", "b"], "x", 1)).toEqual(["a", "x", "b"]);
    expect(placedAt(["a"], "x", 9)).toEqual(["a", "x"]);
  });
});
