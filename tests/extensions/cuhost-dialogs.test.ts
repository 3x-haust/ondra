import { expect, it } from "vitest";
import { decl, hasSwift, runSwift } from "./cuhost-swift";

it.skipIf(!hasSwift)("asks in real dialogs, not in an app's own main window that calls itself one", () => {
  const out = runSwift(`${decl("func plainMainWindow(")}
print(plainMainWindow(subrole: "AXDialog", modal: false, minimizes: true, answers: false))
print(plainMainWindow(subrole: "AXDialog", modal: false, minimizes: false, answers: false))
print(plainMainWindow(subrole: "AXDialog", modal: false, minimizes: true, answers: true))
print(plainMainWindow(subrole: "AXDialog", modal: true, minimizes: true, answers: false))
print(plainMainWindow(subrole: "AXDialog", modal: nil, minimizes: true, answers: false))
print(plainMainWindow(subrole: "AXSystemDialog", modal: false, minimizes: true, answers: false))
`);
  expect(out).toEqual(["true", "false", "false", "false", "false", "false"]);
}, 120_000);

it("still looks for password fields and sheets inside such a window", () => {
  const scan = decl("func windowSensitivity(");
  expect(scan.indexOf("return .secure")).toBeLessThan(scan.indexOf("isPlainMainWindow(el)"));
  expect(scan.indexOf("isPlainMainWindow(el)")).toBeLessThan(scan.indexOf("scan(child, depth: depth + 1)"));
  expect(scan).toContain("if depth == 0, result == .dialog, role == kAXWindowRole, isPlainMainWindow(el)");
});
