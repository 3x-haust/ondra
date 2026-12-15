import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SOURCE = join(__dirname, "../../src-tauri/helpers/cuhost.swift");

const FRONT = [
  /(?<!NSLayoutConstraint)\.activate\s*\(/, /activateWithOptions/, /activateIgnoringOtherApps/, /\bNSApp\.activate/,
  /PerformAction\s*\([^)]*(kAXRaiseAction|"AXRaise")/, /(kAXFrontmostAttribute|"AXFrontmost")/, /(kAXMainAttribute|"AXMain")\b/,
  /SetFrontProcess/, /\bactivates\s*=\s*true/, /makeKeyAndOrderFront/, /\/usr\/bin\/open|"open"/, /NSAppleScript|osascript/,
];
const GIVES_BACK = new Set(["giveFrontBack", "keepUserWindowOnTop"]);

export function frontCalls(source: string): string[] {
  const out: string[] = [];
  let fn = "";
  source.split("\n").forEach((line, i) => {
    const decl = line.match(/^(?:@\w+\s+)*(?:(?:private|fileprivate|static|public)\s+)*func\s+(\w+)/);
    if (decl) fn = decl[1];
    else if (/^\S/.test(line) && !/^\}/.test(line)) fn = "";
    const code = line.replace(/\/\/.*$/, "");
    if (FRONT.some((re) => re.test(code)) && !GIVES_BACK.has(fn)) out.push(`cuhost.swift:${i + 1} (${fn || "top level"}): ${line.trim()}`);
  });
  return out;
}

describe("computer-use helper keeps the target behind the user's windows", () => {
  it("brings nothing to the front except the user's own app, given back", () => {
    const found = frontCalls(readFileSync(SOURCE, "utf8"));
    expect(found, "the target app is driven in the background: drop the activation or raise and act through AX actions or pid-addressed events; only giveFrontBack/keepUserWindowOnTop may bring the user's own app back").toEqual([]);
  });

  it("catches an activation or a raise anywhere else", () => {
    const bad = [
      "func openTarget(pid: pid_t) {",
      "    NSRunningApplication(processIdentifier: pid)?.activate(options: [])",
      "    _ = AXUIElementPerformAction(win, kAXRaiseAction as CFString)",
      "    cfg.activates = true",
      "}",
      "func giveFrontBack(to pid: pid_t) {",
      "    _ = prev.activate(options: [])",
      "}",
    ].join("\n");
    expect(frontCalls(bad)).toEqual([
      "cuhost.swift:2 (openTarget): NSRunningApplication(processIdentifier: pid)?.activate(options: [])",
      "cuhost.swift:3 (openTarget): _ = AXUIElementPerformAction(win, kAXRaiseAction as CFString)",
      "cuhost.swift:4 (openTarget): cfg.activates = true",
    ]);
  });

  it("the off-screen display's keeper never pulls a job's copy onto the user's screen", () => {
    const src = readFileSync(SOURCE, "utf8");
    const body = src.slice(src.indexOf("func pullBackWindows("), src.indexOf("extension CGRect { var area"));
    expect(body).toMatch(/^func pullBackWindows\(of pid: pid_t\) \{\n\s+guard !isJobCopy\(pid\) else \{ return \}/);
  });

  it("the apps a job runs are muted while they are the job's", () => {
    const src = readFileSync(SOURCE, "utf8");
    const keeper = src.slice(src.indexOf("func startWindowKeeper()"), src.indexOf("enum JobSound"));
    expect(keeper).toContain("JobSound.keepQuiet(Set(pids).union(real))");
    const sound = src.slice(src.indexOf("enum JobSound"), src.indexOf("static func audioClients()"));
    expect(sound).toContain("d.muteBehavior = .muted");
    expect(sound).toContain("d.isPrivate = true");
    expect(sound).toContain("kAudioAggregateDeviceTapListKey: [[kAudioSubTapUIDKey: d.uuid.uuidString]]");
    expect(sound).toMatch(/where !clients\.contains\(object\) \{\n\s+AudioHardwareDestroyAggregateDevice\(held\.device\)\n\s+AudioHardwareDestroyProcessTap\(held\.tap\)/);
    expect(readFileSync(join(__dirname, "../../src-tauri/Info.plist"), "utf8")).toContain("NSAudioCaptureUsageDescription");
  });

  it("the pointer put back off the off-screen display lands where its arrow shows", () => {
    const src = readFileSync(SOURCE, "utf8");
    const back = src.slice(src.indexOf("let arrowRoom"), src.indexOf("func clearedOrigin("));
    expect(back).toContain("s.maxX - min(arrowRoom.width");
    expect(back).toContain("s.maxY - min(arrowRoom.height");
  });

  it("the pointer that reaches the off-screen display stops at the edge of the screen it was on", () => {
    const src = readFileSync(SOURCE, "utf8");
    const keeper = src.slice(src.indexOf("func keepUserOffBackdrop()"), src.indexOf("var keeperTap"));
    expect(keeper).toContain("let back = putBack(p, last: fresh, screens: userDisplayBounds())");
    expect(keeper).toContain("keeperLast = (p, now)");
    const back = src.slice(src.indexOf("func putBack("), src.indexOf("func clearedOrigin("));
    expect(back).toContain("x: min(max(p.x, s.minX), s.maxX - 1), y: min(max(p.y, s.minY), s.maxY - 1)");
  });

  it("a pointer pushed on into that corner is moved back each time, not left out of sight", () => {
    const src = readFileSync(SOURCE, "utf8");
    const keeper = src.slice(src.indexOf("func keepUserOffBackdrop()"), src.indexOf("var keeperTap"));
    expect(keeper).toMatch(/CGWarpMouseCursorPosition\([^)]*\)\)?\s+CGWarpMouseCursorPosition\(back\)/);
    expect(keeper).toContain("keeperLast = (back, now)");
  });

  it("no app reads the pointer off the user's screen between the keeper's warps", () => {
    const src = readFileSync(SOURCE, "utf8");
    const keeper = src.slice(src.indexOf("func keepUserOffBackdrop()"), src.indexOf("var keeperTap"));
    expect(keeper).not.toContain("CGWarpMouseCursorPosition(p)");
    expect(keeper).toMatch(/CGWarpMouseCursorPosition\(CGPoint\(x: back\.x - 1, y: back\.y\)\)\s+CGWarpMouseCursorPosition\(back\)/);
  });
});

describe("the user's window stays on top while an action runs", () => {
  it("is watched from before the action until it has settled, not only put back afterwards", () => {
    const src = readFileSync(SOURCE, "utf8");
    const act = src.slice(src.indexOf('case "act", "commit-approval":'), src.indexOf('case "release":'));
    const watch = act.indexOf("let watch = liveTicket == nil ? TopWatch(target: pid_t(pidN), before: aboveBefore) : nil");
    expect(watch).toBeGreaterThan(-1);
    expect(watch).toBeLessThan(act.indexOf("try performAction("));
    expect(act.indexOf("if let w = watch?.stop()")).toBeGreaterThan(act.indexOf("settleMs = settle("));
    expect(act.match(/_ = watch\?\.stop\(\)/g)?.length).toBe(2);
    const keeper = src.slice(src.indexOf("final class TopWatch {"), src.indexOf("func backgroundPreserved(_ a:"));
    expect(keeper).toContain("keepUserWindowOnTop(target, before)");
  });
});
