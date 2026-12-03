// After an action the helper waits until the app is done: its notifications have gone quiet and
// nothing the user would see (key window, focus, window count, title, the focused value) moves.
// After Return or a menu command it waits longer (a form sends, a dialog comes up). Windows and
// sheets the action brought up are named with their buttons.
import { describe, expect, it } from "vitest";
import { decl } from "./cuhost-swift";

describe("the helper's settle", () => {
  it("waits on notifications and on what the user would see, longer after Return or a menu", () => {
    const settle = decl("func settle(pid: pid_t, long: Bool = false)");
    expect(settle).toContain("settleFingerprint(pid)");
    expect(settle).toContain("now - looksAt >= 60");
    expect(settle).toContain("long ? 2000 : 800");
    expect(settle).toContain("!callerGone()");
    const print = decl("func settleFingerprint(");
    for (const attr of ["kAXFocusedWindowAttribute", "kAXFocusedUIElementAttribute", "kAXWindowsAttribute", "kAXTitleAttribute", "kAXValueAttribute"]) expect(print).toContain(attr);
    // a password field's value is never read, not even to compare
    expect(print).toContain("!elementIsSecure(f)");
    const observer = decl("func observer(for pid: pid_t)");
    for (const n of ["AXLiveRegionChanged", "AXExpandedChanged", "AXLoadComplete", "kAXSheetCreatedNotification"]) expect(observer).toContain(n);
  });

  it("reports the windows and sheets an action brought up, with their buttons", () => {
    const act = decl("func handle(");
    expect(act).toContain("let windowsBefore = windowsAndSheets(pid_t(pidN))");
    expect(act).toContain('info["openedWindows"] = opened');
    expect(act.indexOf("settle(pid: pid_t(pidN), long: long)")).toBeLessThan(act.indexOf("openedWindows(pid_t(pidN), before: windowsBefore)"));
    expect(decl("func buttonNames(")).toContain('"AXCloseButton", "AXMinimizeButton", "AXZoomButton"');
  });
});
