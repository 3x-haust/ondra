import { describe, expect, it } from "vitest";
import { decl, hasSwift, runSwift } from "./cuhost-swift";

describe("pop-up choices in the background", () => {
  it("tries every way without a menu before refusing to open one", () => {
    const act = decl("func performAction(");
    const set = act.slice(act.indexOf('case "set-value":'), act.indexOf('case "focus":'));
    expect(set.indexOf("chooseWithoutMenu(el, value, pid: pid)")).toBeGreaterThan(-1);
    expect(set.indexOf("chooseWithoutMenu(el, value, pid: pid)")).toBeLessThan(set.indexOf("refuseMenuInBackground(pid)"));
    const choose = decl("func chooseWithoutMenu(");
    expect(choose).toContain("keptChoices.first { CFEqual($0.control, control) }");
    expect(choose).toMatch(/kAXPressAction as CFString\) == \.success[^\n]*\n\s+awaitChoice\(control, title\)/);
    expect(choose).toContain("inWebArea(control)");
    expect(choose).toContain("axBool(control, kAXFocusedAttribute) == true");
    expect(choose.indexOf("userActive(in: pid)")).toBeLessThan(choose.indexOf("typeText(pid: pid, text: value)"));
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
