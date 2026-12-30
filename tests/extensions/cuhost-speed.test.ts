import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = readFileSync(join(__dirname, "../../src-tauri/helpers/cuhost.swift"), "utf8");
const body = (fn: string) => {
  const at = SOURCE.indexOf(`func ${fn}(`);
  expect(at, fn).toBeGreaterThan(-1);
  return SOURCE.slice(at, SOURCE.indexOf("\n}\n", at));
};

describe("reading an app's screen stays quick in long lists", () => {
  it("the tree and the password check go through a table's visible rows only", () => {
    expect(body("visibleChildren")).toContain("kAXVisibleRowsAttribute");
    expect(body("elementNode")).toContain("visibleChildren(el, role: a.role, children: a.children)");
    expect(body("windowSensitivity")).toContain("visibleChildren(el, role: role,");
  });

  it("the password check asks role, subrole, modal and children at once", () => {
    expect(body("windowSensitivity")).toContain("axMany(el, [kAXRoleAttribute, kAXSubroleAttribute, kAXModalAttribute, kAXChildrenAttribute])");
  });
});

describe("fast input still checks the live window", () => {
  it("never blocks a click for cursor animation", () => {
    const lead = SOURCE.slice(SOURCE.indexOf("    func lead("), SOURCE.indexOf("    func press() {"));
    expect(lead).toContain("show(at: p");
    expect(lead).not.toMatch(/sleep|wait\(/);
  });

  it("keeps delay for transitions, menus, Return, and unstable controls", () => {
    const settle = body("settle");
    expect(settle).toContain("!long, (update != nil || axFeedback > 0), axTransition == 0");
    expect(settle).toContain("control?.changed() == update");
    expect(settle).toContain("stable && revision == axNotifications");
    expect(settle).toContain("now - looksAt >= 60");
  });

  it("checks the window before and after capture and refuses a different window at the same position", () => {
    const cmd = body("handle");
    const look = cmd.slice(cmd.indexOf('case "look":'), cmd.indexOf('case "act", "commit-approval":'));
    const capture = look.indexOf("captureKeyWindowPNG");
    expect(capture).toBeGreaterThan(0);
    for (const part of [look.slice(0, capture), look.slice(capture)]) {
      expect(part).toContain("inspecting: window");
      expect(part).toContain("!capturesRestricted");
    }
    expect(body("observeTree")).toContain("!CFEqual(inspecting, window)");
    expect(body("resolvePoint")).toContain("CFEqual(current, look.window)");
    expect(body("resolvePoint")).toContain("nearlySame(axNow, look.frame), nearlySame(cgNow, look.frame");
  });
});

describe("visual actions sample only the inspected window", () => {
  it("binds a single silent source and discards late or incomplete samples", () => {
    const feed = SOURCE.slice(SOURCE.indexOf("final class WindowFeed:"), SOURCE.indexOf("var liveWindow:"));
    for (const marker of ["matches.count == 1", "desktopIndependentWindow: window", "cfg.capturesAudio = false",
      "SCFrameStatus.complete", "ticks > fence", "now - ticks", "slot.invalidate()", "source.stopCapture()", "self?.stop()"]) {
      expect(feed).toContain(marker);
    }
    expect(feed).not.toContain("display:");
    expect(feed).toContain("slot.receive(sample");
    const slot = readFileSync(join(__dirname, "../../src-tauri/helpers/window_frames.swift"), "utf8");
    for (const check of ["sample.isValid", "CMSampleBufferDataIsReady", "kCVPixelFormatType_32BGRA",
      "ticks > max(lastTick, cutoff)", "ticks <= mach_absolute_time()", "invalidate()"]) expect(slot).toContain(check);
  });

  it("rejects pre-settle frames, approvals and changed windows", () => {
    const handle = body("handle");
    expect(handle).toContain("visual, !secure, sensitivity == .ordinary, !capturesRestricted, !callerGone()");
    expect(handle.indexOf("liveWindow?.fence = mach_absolute_time()")).toBeGreaterThan(handle.indexOf("settleMs = settle("));
    expect(handle).toContain("if !keepFeed || capturesRestricted || callerGone() { endFeed() }");
    const live = body("livePNG") + body("feedImage");
    for (const marker of ["feed.pid == pid", "CFEqual(origin, window)", "feed.current(after: fence,", "nearlySame(bounds, f)", "== target.windowID"]) {
      expect(live).toContain(marker);
    }
  });
});

describe("live control stays on the isolated Mac display", () => {
  it("requires a private display and never falls through to the current user session", () => {
    const handle = body("handle");
    const launch = handle.split('case "launch", "launch-live":')[1].split("if pid == nil")[0];
    expect(launch).toContain("!alreadyOpen, AXIsProcessTrusted(), CGPreflightScreenCaptureAccess()");
    expect(launch).toContain("Backdrop.shared.useHeldDisplay()");
    expect(launch).toContain('guard let pid else { return fail(id, "LIVE_UNAVAILABLE"');
    expect(launch).toContain("releaseBackground(pid)");
    expect(launch).toContain("liveOnlyPID = pid");
    expect(launch).not.toContain("restoreUserStage");
    const app = body("launchBackground");
    const suspended = app.slice(app.indexOf("let space = bd.spaceID"), app.indexOf("kill(pid, SIGCONT)"));
    for (const gate of ["space != 0", "bd.useHeldDisplay()", "bd.displayID == initialDisplay", "bd.assign(pid, to: space)", "return nil"]) {
      expect(suspended).toContain(gate);
    }
    expect(handle).toContain("if let pid = liveOnlyPID");
    expect(handle).toContain('return fail(id, "LIVE_ONLY"');
  });

  it("keeps compact grids for images and caps the longer side of numbered screens", () => {
    const pixels = body("livePixels");
    expect(pixels).toContain('detail == "dense" ? 70.0 : 40.0');
    expect(pixels).toContain("960.0 / Double(max(image.width, image.height))");
    expect(pixels).toContain('detail == "labels" || detail == "tiles"');
    expect(pixels).toContain('if (raw || detail == "motion") && !text');
    expect(pixels).toContain("GridDigits.read(image, side: side) ?? Data([255])");
  });

  it("keeps an OCR retry on the same buffer and deadline and accepts a negative match", () => {
    const reader = SOURCE.split("final class CueReader:")[1].split("private func readRow")[0];
    expect(reader).toContain("if let choice = attempt(until: until, cancelled: cancelled) { return choice }");
    expect(reader).toContain("guard !cancelled(), DispatchTime.now() < until else");
    expect(reader).toContain("return CueReader(buffer, crop: crop, rule: rule, retry: true, boxes: boxes).attempt(until: until, cancelled: cancelled)");
    expect(reader).toContain("return cancelled() || DispatchTime.now() >= until ? nil : result");
    expect(reader).toContain("self.request.cancel()");
  });

  it("keeps a live button reference only after checking the window, ticket and membership", () => {
    const prepare = body("handle").split('case "prepare":')[1].split('case "cancel-approval":')[0];
    const fast = prepare.split("if let token = liveTicket {")[1].split("return ok(id,")[0];
    expect(prepare.indexOf("let sensitivity = windowSensitivity(")).toBeGreaterThan(-1);
    expect(prepare.indexOf("let sensitivity = windowSensitivity(")).toBeLessThan(prepare.indexOf("if let token = liveTicket {"));
    expect(fast).toContain("!secure, sensitivity == .ordinary, liveControl?.ready(pid, token) == true");
    expect(fast).toContain('kind == "press-action", action["action"] as? String == kAXPressAction');
    expect(fast).toContain("guard let oldElement, containsElement(window, oldElement)");
    expect(fast).not.toContain("observeTree(");
    const action = body("performAction").split('if let token = action["liveTicket"]')[0];
    expect(action).toContain("try checkExpected(action, map: map)");
    expect(action).toContain("windowSensitivity(pid: pid, window: $0)");
    expect(action).toContain("guard sensitivity != .unknown");
    expect(body("ready")).toContain("values[1].value as? String == text");
  });

  it("uses only an enabled AXPress or a pair of unmodified pid-scoped arrow events", () => {
    const path = body("performAction").split('if let token = action["liveTicket"]')[1].split("switch kind")[0];
    for (const key of ["liveTargetInPlace(pid, control.frame)", "!userActive(in: pid)", "ageForInput", "containsElement(window, el)",
      "liveTexts(el).first == expected", "kAXEnabledAttribute", "kAXButtonRole", "kAXRadioButtonRole", "AXUIElementPerformAction(el, kAXPressAction",
      "down.flags = []", "up.flags = []", "down.postToPid(pid)", "up.postToPid(pid)"]) expect(path).toContain(key);
    expect(path).not.toMatch(/VirtualCursor|WarpMouse|\.post\(|\.activate\(|restoreUserStage/);
  });

  it("allows the user's screen only for the app the pet was given, whole on one screen", () => {
    const place = body("liveTargetInPlace");
    expect(place).toContain("if shownApps.contains(pid) { return userDisplayBounds().contains { $0.contains(frame) } && drawnInPlace(pid, frame) }");
    expect(place).toContain("return isolatedLiveTarget(pid, frame)");
    expect(SOURCE.split("shownApps.insert(").length).toBe(2);
    const launch = body("handle").split('case "launch", "launch-live":')[1].split("shownApps.insert(p)")[0];
    expect(launch).toContain('let show = req["show"] as? Bool == true && !requireLive');
    expect(launch.trimEnd().endsWith("if show {")).toBe(true);
    const path = body("performAction").split('if let token = action["liveTicket"]')[1].split("switch kind")[0];
    expect(path.indexOf("showLivePress(pid, ref)")).toBeGreaterThan(path.indexOf("AXUIElementPerformAction(el, kAXPressAction"));
    expect(body("showLivePress")).toContain("guard shownApps.contains(pid)");
  });

  it("checks the private display before reading or acting and leaves focus changes alone", () => {
    const isolation = body("isolatedLiveTarget");
    for (const guard of ["bgApp(pid) != nil", "Backdrop.isOurs(display)", "CGDisplayIsInMirrorSet(display) == 0",
      "CGDisplayBounds(display).contains(frame)", "frontmostApplication?.processIdentifier != pid", "!userDisplayBounds()"]) expect(isolation).toContain(guard);
    expect(body("liveSample")).toContain("liveTargetInPlace(pid, frame)");
    expect(body("matches")).toContain("liveTargetInPlace(pid, f)");
    const act = body("handle").split('case "act", "commit-approval":')[1].split('case "release":')[0];
    expect(act).toContain("liveTicket == nil ? TopWatch");
    expect(act).toContain("if liveTicket == nil, let was");
    expect(act).toContain("else if liveTicket == nil, let r = restoreUserStage");
    expect(act).toContain('extra["liveFocusChanged"] = true');
    expect(body("performAction")).toContain("liveControl?.ready(pid, token) == true");
  });
});
