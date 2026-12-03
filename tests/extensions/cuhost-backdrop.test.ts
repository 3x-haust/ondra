import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");
const swift = read("src-tauri/helpers/cuhost.swift");
const lib = read("src-tauri/src/lib.rs");

function body(source: string, decl: string): string {
  const start = source.indexOf(decl);
  expect(start, `${decl} is missing`).toBeGreaterThan(-1);
  const rest = source.slice(start + decl.length);
  const end = rest.search(/\n    (?:\/\/\/|var |static |func |private )|\n\}/);
  return rest.slice(0, end === -1 ? undefined : end);
}

describe("computer-use off-screen display", () => {
  it("a job's helper uses the app's display before it would make its own", () => {
    const ensure = body(swift, "func ensure(hold: Bool = false) -> Bool {");
    const shared = ensure.indexOf("Backdrop.heldSerial");
    const made = ensure.indexOf("CGVirtualDisplay(descriptor:");
    expect(shared, "ensure() must look for the display the app holds").toBeGreaterThan(-1);
    expect(made, "ensure() still makes a display when the app holds none").toBeGreaterThan(-1);
    expect(shared).toBeLessThan(made);
  });

  it("the app holds the display for as long as it runs", () => {
    expect(lib).toMatch(/tools::hold_display\(\)/);
    expect(body(lib, "fn kill_children(app: &AppHandle) {")).toMatch(/tools::release_display\(\)/);
    expect(read("src-tauri/src/tools.rs")).toMatch(/arg\("--hold-display"\)[\s\S]{0,80}Stdio::piped\(\)/);
  });

  it("the holder keeps the user's pointer and windows off it", () => {
    const hold = swift.slice(swift.indexOf('if CommandLine.arguments.contains("--hold-display")'));
    expect(hold.slice(0, 400)).toMatch(/keepUserOffBackdrop\(\)/);
    const keeper = swift.slice(swift.indexOf("func keepUserOffBackdrop() -> Never"), swift.indexOf("func pullBackWindows("));
    expect(keeper).toMatch(/CGWarpMouseCursorPosition/);
    expect(keeper).toMatch(/pullBackWindows\(of:/);
  });

  it("comes up beside the user's screens, never mirrored with one, at their own resolution", () => {
    const ensure = body(swift, "func ensure(hold: Bool = false) -> Bool {");
    const made = ensure.indexOf("CGVirtualDisplay(descriptor:");
    const before = ensure.indexOf("CGDisplayCopyDisplayMode");
    expect(before, "ensure() must note the user's screen modes before it attaches the display").toBeGreaterThan(-1);
    expect(before).toBeLessThan(made);
    const after = ensure.slice(made);
    expect(after).toMatch(/CGConfigureDisplayMirrorOfDisplay\(cfg, \w+, kCGNullDirectDisplay\)/);
    expect(after).toMatch(/CGConfigureDisplayWithDisplayMode\(cfg, \w+, \w+, nil\)/);
    expect(after.indexOf("kCGNullDirectDisplay")).toBeLessThan(after.indexOf("var corner"));
  });

  it("sits above the user's screens, where no window reaches, and no app sees the pointer on it", () => {
    const ensure = body(swift, "func ensure(hold: Bool = false) -> Bool {");
    expect(ensure).toMatch(/var corner = CGPoint\(x: screens\.map\(\\\.maxX\)\.max\(\)!, y: screens\.map\(\\\.minY\)\.min\(\)! - /);
    const keeper = swift.slice(swift.indexOf("func keepUserOffBackdrop() -> Never"), swift.indexOf("func pullBackWindows("));
    expect(keeper).toMatch(/tapCreate\(tap: \.cghidEventTap, place: \.headInsertEventTap, options: \.defaultTap/);
    expect(keeper).toMatch(/event\.location = back/);
  });
});
