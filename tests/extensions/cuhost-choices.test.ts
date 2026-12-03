// A pop-up's menu takes the keyboard from the user's app when it opens, so in the background a
// choice is made without opening it: the items of a menu read once keep answering a press with the
// menu closed, a closed web select lists its options, and a focused web select takes the option's
// title typed. Each is checked by what the control shows; only then is the menu refused.
import { describe, expect, it } from "vitest";
import { decl, hasSwift, runSwift } from "./cuhost-swift";

describe("pop-up choices in the background", () => {
  it("tries every way without a menu before refusing to open one", () => {
    const act = decl("func performAction(");
    const set = act.slice(act.indexOf('case "set-value":'), act.indexOf('case "focus":'));
    expect(set.indexOf("chooseWithoutMenu(el, value, pid: pid)")).toBeGreaterThan(-1);
    expect(set.indexOf("chooseWithoutMenu(el, value, pid: pid)")).toBeLessThan(set.indexOf("refuseMenuInBackground(pid)"));
    const choose = decl("func chooseWithoutMenu(");
    // kept items are pressed with the menu closed, and only count once the control shows the choice
    expect(choose).toContain("keptChoices.first { CFEqual($0.control, control) }");
    expect(choose).toMatch(/kAXPressAction as CFString\) == \.success[^\n]*\n\s+awaitChoice\(control, title\)/);
    // typing goes only to a web select that has the keyboard, never while the user works in the app
    expect(choose).toContain("inWebArea(control)");
    expect(choose).toContain("axBool(control, kAXFocusedAttribute) == true");
    expect(choose.indexOf("userActive(in: pid)")).toBeLessThan(choose.indexOf("typeText(pid: pid, text: value)"));
    // a menu read in front is remembered for the next choice
    expect(decl("func pickFromMenu(")).toContain("keepChoices(control,");
  });

  it.skipIf(!hasSwift)("matches the item by its whole title, else by how it starts, case aside", () => {
    const out = runSwift(`func redacted(_ s: String) -> String { s }
${decl("func plain(")}
${decl("func matchChoice(")}
let e = AXUIElementCreateApplication(1)
let items: [(String, AXUIElement)] = [("Medium", e), ("Medium Large", e), ("Large", e)]
print(matchChoice(items, "medium")?.0 ?? "-", matchChoice(items, "lar")?.0 ?? "-", matchChoice(items, " medium  large ")?.0 ?? "-", matchChoice(items, "x")?.0 ?? "-", matchChoice(items, "")?.0 ?? "-")
`);
    expect(out).toEqual(["Medium Large Medium Large - -"]);
  }, 120_000);
});
