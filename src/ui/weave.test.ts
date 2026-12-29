import { describe, expect, it } from "vitest";
import { editsOf, weave } from "./weave";

const read = (before: string, after: string) => editsOf(before, after).map((e) => [e.old, after.slice(e.from, e.to)]);

describe("the words that changed in a line", () => {
  it("puts the old word on the new one", () => {
    expect(read("    let postage = 3_000 + rest;", "    let postage = 4_000 + rest;")).toEqual([["3_000", "4_000"]]);
  });
  it("keeps a renamed word and an added argument apart", () => {
    expect(read("pub fn quote(weight_grams: u32, service: Service) -> Quote {", "pub fn quote_v2(weight_grams: u32, service: Service, destination: Destination) -> Quote {")).toEqual([
      ["quote", "quote_v2"],
      ["", ", destination: Destination"],
    ]);
  });
  it("says what went when nothing took its place", () => {
    expect(read("call(first, second)", "call(first)")).toEqual([[", second", ""]]);
  });
  it("joins changes whose old words would run into each other", () => {
    expect(read("a.someVeryLongName + other.anotherName;", "a.b + other.c;")).toEqual([["someVeryLongName + other.anotherName", "b + other.c"]]);
  });
  it("marks nothing when only the indent changed", () => {
    expect(read("  return x;", "      return x;")).toEqual([]);
  });
});

describe("lines woven together", () => {
  it("keeps a line whose words changed as one line", () => {
    const w = weave(["let postage = 3_000 + rest;"], ["let postage = 4_000 + rest;", "log(postage);"]);
    expect(w.lines).toEqual([[{ from: 14, to: 19, old: "3_000" }], "new"]);
    expect(w.gone).toEqual([]);
  });
  it("shows a line that changed shape whole, before all that took its place", () => {
    const w = weave(["  restore: () => load(),"], ["  restore() {", "    return restoring;", "  },"]);
    expect(w).toEqual({ lines: ["new", "new", "new"], gone: [{ before: 0, lines: ["  restore: () => load(),"] }] });
  });
  it("keeps old lines together instead of old, new, old, new", () => {
    const w = weave(["alpha: () => one(),", "gamma: () => two(),"], ["alpha() { one(); }", "gamma() { two(); }"]);
    expect(w).toEqual({ lines: ["new", "new"], gone: [{ before: 0, lines: ["alpha: () => one(),", "gamma: () => two(),"] }] });
  });
  it("swaps one sign for another in place", () => {
    expect(weave(["if (count === limit) stop();"], ["if (count >= limit) stop();"]).gone).toEqual([]);
  });
  it("keeps a line nothing replaced, where it was", () => {
    expect(weave(["one();", "drop(everything);", "two();"], ["one();", "two();"])).toEqual({ lines: [[], []], gone: [{ before: 1, lines: ["drop(everything);"] }] });
  });
  it("does not force unlike lines together", () => {
    expect(weave(["import x from 'y';"], ["const total = 1 + 2;"])).toEqual({ lines: ["new"], gone: [{ before: 0, lines: ["import x from 'y';"] }] });
  });
  it("shows a very large rewrite as old then new", () => {
    const w = weave(Array.from({ length: 200 }, (_, i) => `a${i}`), Array.from({ length: 200 }, (_, i) => `a${i}!`));
    expect(w.gone[0].lines).toHaveLength(200);
    expect(w.lines.every((l) => l === "new")).toBe(true);
  });
});
