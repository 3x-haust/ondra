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

describe("an off-screen display said to lie over the user's own screen after the lid opens", () => {
  it.skipIf(!hasSwift)("holds neither the pointer nor a window there", () => {
    const arrow = CUHOST.match(/^let arrowRoom = .*$/m)![0];
    const out = runSwift(`${arrow}
${decl("func nearestUserPoint(")}
${decl("func apart(")}
${decl("func rescued(")}
${decl("func clearedOrigin(")}
let mac = CGRect(x: 0, y: 0, width: 1728, height: 1117)
let over = CGRect(x: 0, y: 0, width: 1920, height: 1200)
let beside = CGRect(x: 1728, y: -1200, width: 1920, height: 1200)
let below = CGRect(x: 0, y: 1117, width: 1920, height: 1200)
let home = CGPoint(x: 300, y: 700)
func follow(_ ours: CGRect) -> String {
    var p = home
    for _ in 0..<8 {
        p.x += 100
        if let back = rescued(p, home: home, off: apart([ours], from: [mac]), screens: [mac]) { p = back }
    }
    return "\\(Int(p.x)),\\(Int(p.y))"
}
print(follow(over))
print(follow(beside))
let window = CGRect(x: 400, y: 200, width: 800, height: 600)
print(clearedOrigin(window, off: apart([over], from: [mac]), screen: mac) == nil ? "stay" : "moved")
print(apart([over, beside, below], from: [mac]).count)
print(apart([over], from: [over]).count)
print(rescued(CGPoint(x: 2600, y: -600), home: home, off: apart([beside], from: [mac]), screens: [mac]) == home ? "back" : "left")`);
    expect(out).toEqual(["1100,700", "1100,700", "stay", "2", "0", "back"]);
  }, 60_000);

  it("is asked of every place that moves the pointer or a window back", () => {
    const keeper = CUHOST.slice(CUHOST.indexOf("func rescuePointer()"), CUHOST.indexOf("extension CGRect { var area"));
    expect(keeper.match(/let off = /g)).toHaveLength(3);
    expect(keeper.match(/let off = apart\(/g)).toHaveLength(3);
  });
});
