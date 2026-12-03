// An element ref names the element the model saw, not whatever sits in its place later: the
// helper keeps an id with its element (a row inserted above a list shifts nothing), and the ref
// is checked against how the element looked when the model saw it before anything is sent.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(join(__dirname, "../../src-tauri/helpers/cuhost.swift"), "utf8");
const body = (fn: string) => {
  const at = SOURCE.indexOf(`func ${fn}(`);
  expect(at, fn).toBeGreaterThan(-1);
  return SOURCE.slice(at, SOURCE.indexOf("\n}\n", at));
};

const hasSwift = (() => {
  if (process.platform !== "darwin") return false;
  try { execFileSync("xcrun", ["--find", "swiftc"], { stdio: "ignore" }); return true; } catch { return false; }
})();

describe("the helper's element ids", () => {
  it("are kept by element identity, and a child's key starts from its parent's id", () => {
    expect(body("elementNode")).toContain('map.id(for: el, key: "\\(parentKey)/\\(a.role)#\\(a.ident ?? "")", look: lookOf(a))');
    expect(body("elementNode")).toContain('key: "\\(id)[\\(i)]"');
    // a new read keeps the ids; only a new target forgets them
    expect(body("observeTree")).toContain("map.begin()");
    expect(body("observeTree")).not.toContain("map.clear()");
  });

  it("every action checks that its ref still names what the caller saw", () => {
    const act = body("performAction");
    expect(act.indexOf("try checkExpected(action, map: map)")).toBeGreaterThan(-1);
    expect(act.indexOf("try checkExpected(action, map: map)")).toBeLessThan(act.indexOf("switch kind {"));
    expect(body("checkExpected")).toContain('"REF_CHANGED"');
  });

  // The id logic itself, run: the map's code from the helper with a few stand-in elements
  // (application elements of made-up pids: distinct, comparable, never touched).
  it.skipIf(!hasSwift)("keeps ids across a list shift, never gives one to an element that looks different, and follows place in apps that hand out new objects", () => {
    const start = SOURCE.indexOf("final class AXMap {");
    const end = SOURCE.indexOf("/// Text as the caller compares it");
    const dir = mkdtempSync(join(tmpdir(), "cuhost-ids-"));
    const file = join(dir, "main.swift");
    writeFileSync(file, `import ApplicationServices
import Foundation
${SOURCE.slice(start, end)}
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
    execFileSync("xcrun", ["swiftc", "-o", join(dir, "ids"), file], { stdio: "ignore" });
    const out = execFileSync(join(dir, "ids"), { encoding: "utf8" });
    expect(out.trim().split("\n")).toEqual(["shift true true", "removed true", "other true", "place true true", "look true"]);
  }, 120_000);
});
