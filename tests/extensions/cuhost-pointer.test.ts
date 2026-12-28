import { describe, expect, it } from "vitest";
import { CUHOST, decl, hasSwift, runSwift } from "./cuhost-swift";

describe("a pointer left on the off-screen display with no event to say so", () => {
  it.skipIf(!hasSwift)("comes back to where it was on the user's screen, and waits while the lid is closed", () => {
    const arrow = CUHOST.match(/^let arrowRoom = .*$/m)![0];
    const out = runSwift(`${arrow}
${decl("func nearestUserPoint(")}
${decl("func rescued(")}
let mac = CGRect(x: 0, y: 0, width: 1728, height: 1117)
let ours = CGRect(x: 1728, y: -1200, width: 1920, height: 1200)
let alone = CGRect(x: 0, y: 0, width: 1920, height: 1200)
func show(_ p: CGPoint?) { print(p.map { "\\(Int($0.x)),\\(Int($0.y))" } ?? "stay") }
show(rescued(CGPoint(x: 2600, y: -600), home: CGPoint(x: 300, y: 700), off: [ours], screens: [mac]))
show(rescued(CGPoint(x: 2600, y: -600), home: nil, off: [ours], screens: [mac]))
show(rescued(CGPoint(x: 2600, y: -600), home: CGPoint(x: -900, y: 40), off: [ours], screens: [mac]))
show(rescued(CGPoint(x: 900, y: 600), home: CGPoint(x: 300, y: 700), off: [alone], screens: []))
show(rescued(CGPoint(x: 900, y: 600), home: CGPoint(x: 300, y: 700), off: [ours], screens: [mac]))`);
    expect(out).toEqual(["300,700", "1704,0", "1704,0", "stay", "stay"]);
  }, 60_000);

  it("is looked for on a timer, not only when the mouse moves", () => {
    const keeper = CUHOST.slice(CUHOST.indexOf("func keepUserOffBackdrop()"), CUHOST.indexOf("var keeperTap"));
    expect(keeper).toMatch(/Timer\(timeInterval: 0\.25, repeats: true\) \{ _ in rescuePointer\(\) \}/);
    expect(keeper).toContain("RunLoop.main.add(rescue, forMode: .common)");
    expect(decl("func rescuePointer()")).toContain("CGEvent.tapEnable(tap: t, enable: true)");
  });
});
