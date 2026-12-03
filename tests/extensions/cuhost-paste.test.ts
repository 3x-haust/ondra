// The paste fallback borrows the user's clipboard: it is saved whole first, the text is written
// only if the user has not copied anything since, and the clipboard is put back afterwards unless
// the user copied something newer meanwhile. Checked on a private pasteboard, never the user's.
import { describe, expect, it } from "vitest";
import { decl, hasSwift, runSwift } from "./cuhost-swift";

describe("pasting through the clipboard", () => {
  it("is only asked for, goes only to the field with the keyboard, never to a password field, never while the user works", () => {
    const act = decl("func performAction(");
    const type = act.slice(act.indexOf('case "type":'), act.indexOf('case "press":'));
    const paste = type.slice(type.indexOf('if action["paste"] as? Bool == true {'), type.indexOf("return try pasteText("));
    expect(paste).toContain("elementIsSecure(f) || wasSecureField(f, pid: pid)");
    expect(paste).toContain('"FOCUS_UNVERIFIED"');
    expect(paste).toContain("userActive(in: pid)");
    expect(decl("func pasteText(")).toContain("pasteboard: .general");
  });

  it.skipIf(!hasSwift)("saves the clipboard whole, writes only when untouched, and puts it back unless the user copied since", () => {
    const out = runSwift(`enum ActError: Error { case message(String, String) }
${decl("func savePasteboard(")}
${decl("func restorePasteboard(")}
${decl("func throughClipboard(")}
let pb = NSPasteboard(name: NSPasteboard.Name("ondra-cuhost-test-\\(UUID().uuidString)"))
defer { pb.releaseGlobally() }
let mine = NSPasteboard.PasteboardType("dev.ondra.test")
pb.clearContents()
let item = NSPasteboardItem(); item.setString("the user's", forType: .string); item.setData(Data([1, 2, 3]), forType: mine)
pb.writeObjects([item])
// pasted, then put back: both types
var seen = ""
let r1 = try! throughClipboard("안녕", pasteboard: pb) { seen = pb.string(forType: .string) ?? ""; return "complete" }
print(seen, r1.typed, r1.restored, pb.string(forType: .string) ?? "-", pb.data(forType: mine) == Data([1, 2, 3]))
// the user copies something while it pastes: theirs is kept
let r2 = try! throughClipboard("x", pasteboard: pb) { pb.clearContents(); pb.setString("newer", forType: .string); return "complete" }
print(r2.restored, pb.string(forType: .string) ?? "-")
// a paste that fails still puts the clipboard back
do { _ = try throughClipboard("y", pasteboard: pb) { throw ActError.message("X", "x") } } catch { print("threw", pb.string(forType: .string) ?? "-") }
`);
    expect(out).toEqual(["안녕 complete true the user's true", "false newer", "threw newer"]);
  }, 120_000);
});
