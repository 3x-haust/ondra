// Keys follow the user's keyboard layout and are pressed with real modifier keys; system
// shortcuts are never sent; a ⌘ chord runs as the app's menu item for it (a background app
// ignores many posted chords but presses its own item), after checking the command would act
// on the window the caller was looking at.
import { describe, expect, it } from "vitest";
import { constant, decl, hasSwift, runSwift } from "./cuhost-swift";

describe("keys in the helper", () => {
  it("presses the modifiers as keys around the key, and releases them in reverse", () => {
    const post = decl("func postKey(");
    expect(post).toContain("e?.type = .flagsChanged; e?.flags = held");
    expect(post.indexOf("for (flag, code) in modifierKeys where")).toBeLessThan(post.indexOf("down?.postToPid(pid)"));
    expect(post.indexOf("modifierKeys.reversed()")).toBeGreaterThan(post.indexOf("up?.postToPid(pid)"));
  });

  it("refuses system shortcuts before anything is sent, and runs a ⌘ chord as its menu item on the window in view", () => {
    const act = decl("func performAction(");
    const press = act.slice(act.indexOf('case "press":'), act.indexOf('case "click-at":'));
    expect(press.indexOf("systemChord(")).toBeLessThan(press.indexOf("shortcutItem("));
    expect(press.indexOf("try checkMenuAim(pid, action, map: map)")).toBeLessThan(press.indexOf("AXUIElementPerformAction(shortcut.item"));
    expect(press.indexOf("AXUIElementPerformAction(shortcut.item")).toBeLessThan(press.indexOf("postKey("));
    const menu = act.slice(act.indexOf('case "menu":'), act.indexOf('case "type":'));
    expect(menu.indexOf("checkMenuAim")).toBeLessThan(menu.indexOf("pressMenuPath"));
    // editing chords act on the focused text: keys, not the menu
    expect(decl("func shortcutItem(")).toContain('["x", "c", "v", "a", "z"].contains(k)');
    // the Apple menu's items are the system's
    expect(decl("func menuShortcuts(")).toContain("axChildren(b as! AXUIElement).dropFirst()");
  });

  it.skipIf(!hasSwift)("knows the system shortcuts and finds keys on the current layout", () => {
    const out = runSwift(`${constant("let keyCodes: [String: CGKeyCode]")}
${decl("var layoutKeys:").split("\n")[0]}
${decl("func layoutKey(")}
${constant("let keyAliases")}
${decl("func resolveKey(")}
${decl("func modifierName(")}
${decl("func systemChord(")}
let blocked: [(String, Set<String>)] = [("tab", ["cmd"]), ("space", ["cmd"]), ("space", ["ctrl"]), ("right", ["ctrl"]), ("escape", ["cmd", "alt"]),
  ("q", ["cmd", "shift"]), ("4", ["cmd", "shift"]), ("q", ["cmd", "ctrl"]), ("h", ["cmd", "alt"]), ("\`", ["cmd"])]
let allowed: [(String, Set<String>)] = [("s", ["cmd"]), ("w", ["cmd"]), ("q", ["cmd"]), ("tab", []), ("right", ["cmd"]), ("4", ["cmd"]), ("space", []), ("z", ["cmd", "shift"])]
print(blocked.allSatisfy { systemChord($0.0, $0.1) }, allowed.allSatisfy { !systemChord($0.0, $0.1) })
print(resolveKey("return")!.0, resolveKey("PageDown")!.0, resolveKey("pgdn")!.0, resolveKey("esc")!.0, resolveKey("nope") == nil)
let letters = "abcdefghijklmnopqrstuvwxyz".map { resolveKey(String($0)) }
print(letters.allSatisfy { $0 != nil }, Set(letters.map { $0!.0 }).count == 26, resolveKey("A")!.0 == resolveKey("a")!.0)
print(["⌘", "Command", "option", "ctrl", "shift"].compactMap(modifierName), modifierName("hyper") == nil)
`);
    expect(out).toEqual(["true true", "36 121 121 53 true", "true true true", '["cmd", "cmd", "alt", "ctrl", "shift"] true']);
  }, 120_000);
});
