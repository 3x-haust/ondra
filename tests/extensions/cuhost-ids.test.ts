import { describe, expect, it } from "vitest";
import { CUHOST as SOURCE, hasSwift, runSwift } from "./cuhost-swift";
const body = (fn: string) => {
  const at = SOURCE.indexOf(`func ${fn}(`);
  expect(at, fn).toBeGreaterThan(-1);
  return SOURCE.slice(at, SOURCE.indexOf("\n}\n", at));
};

describe("the helper's element ids", () => {
  it("are kept by element identity, and a child's key starts from its parent's id", () => {
    expect(body("elementNode")).toContain('map.id(for: el, key: "\\(parentKey)/\\(a.role)#\\(a.ident ?? "")", look: lookOf(a))');
    expect(body("elementNode")).toContain('key: "\\(id)[\\(i)]"');
    expect(body("observeTree")).toContain("map.begin()");
    expect(body("observeTree")).not.toContain("map.clear()");
  });

  it("every action checks that its ref still names what the caller saw", () => {
    const act = body("performAction");
    expect(act.indexOf("try checkExpected(action, map: map)")).toBeGreaterThan(-1);
    expect(act.indexOf("try checkExpected(action, map: map)")).toBeLessThan(act.indexOf("switch kind {"));
    expect(body("checkExpected")).toContain('"REF_CHANGED"');
  });

  it.skipIf(!hasSwift)("keeps ids across a list shift, never gives one to an element that looks different, and follows place in apps that hand out new objects", () => {
    const start = SOURCE.indexOf("final class AXMap {");
    const end = SOURCE.indexOf("func plain(_ s: String)");
    const out = runSwift(`${SOURCE.slice(start, end)}
var next: pid_t = 2_000_000
func fresh() -> AXUIElement { next += 1; return AXUIElementCreateApplication(next) }
let map = AXMap()
func read(_ rows: [(AXUIElement, String)]) -> [String] {
  map.begin()
  return rows.enumerated().map { i, r in map.id(for: r.0, key: "list[\\(i)]", look: "AXRow|" + r.1) }
}
let a = fresh(), b = fresh(), c = fresh(), x = fresh()
let first = read([(a, "A"), (b, "B"), (c, "C")])
let shifted = read([(x, "X"), (a, "A"), (b, "B"), (c, "C")])
print("shift", shifted[1] == first[0] && shifted[2] == first[1] && shifted[3] == first[2], !first.contains(shifted[0]))
let gone = read([(b, "B"), (c, "C")])
print("removed", gone == [first[1], first[2]])
let other = read([(fresh(), "Z"), (b, "B"), (c, "C")])
print("other", !first.contains(other[0]) && other[0] != shifted[0])
// an app that answers each read with new objects for the same rows
let m2 = AXMap()
func read2(_ looks: [String]) -> [String] {
  func once() -> [String] { m2.begin(); return looks.enumerated().map { i, l in m2.id(for: fresh(), key: "t[\\(i)]", look: "AXRow|" + l) } }
  let ids = once()
  return m2.learnPlaceMatching() ? once() : ids
}
let looks = (0..<10).map { "row \\($0)" }
let r1 = read2(looks), r2 = read2(looks), r3 = read2(looks)
print("place", r2 == r1 || r3 == r2, r3 == r2)
var changed = looks; changed[3] = "something else"
let r4 = read2(changed)
print("look", r4[3] != r2[3] && r4[4] == r2[4])
`);
    expect(out).toEqual(["shift true true", "removed true", "other true", "place true true", "look true"]);
  }, 120_000);
});
