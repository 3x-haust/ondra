// Typing is judged by what the field holds afterwards: text goes in at the caret through the
// field's selected text (no keys, no focus to win), line breaks and tabs that go as keys are the
// real Return and Tab keys, and a value write is read back (a web field reports late).
import { describe, expect, it } from "vitest";
import { CUHOST, decl, hasSwift, runSwift } from "./cuhost-swift";

const body = (fn: string) => decl(`func ${fn}(`);

describe("typing in the helper", () => {
  it("inserts at the caret first, keys after, and never writes text into LibreOffice by accessibility", () => {
    const act = body("performAction");
    const type = act.slice(act.indexOf('case "type":'), act.indexOf('case "press":'));
    expect(type).toContain("let axText = !takesNoAXText(pid)");
    expect(type.indexOf("insertAtCaret(el, text)")).toBeLessThan(type.indexOf("typeKeys(pid: pid, text, field: el)"));
    expect(body("insertAtCaret")).toContain("kAXSelectedTextAttribute as CFString, text as CFTypeRef");
    expect(body("takesNoAXText")).toContain('hasPrefix("org.libreoffice")');
  });

  it("sends line breaks and tabs as the Return and Tab keys, and stops when the field loses the keyboard", () => {
    const keys = body("typeKeys");
    expect(keys).toContain("postKey(pid: pid, keyCode: tab ? 48 : 36, flags: [])");
    expect(keys).toContain('"TYPE_INTERRUPTED"');
    expect(keys).toContain("focusIsOn(f, pid: pid)");
  });

  it.skipIf(!hasSwift)("judges what typing did from the field before and after", () => {
    const out = runSwift(`func nowMs() -> Double { 0 }
${decl("func plain(")}
func redacted(_ s: String) -> String { s }
${decl("struct FieldState")}
${decl("func replacing(")}
${decl("func typedOutcome(")}
${decl("func valueMatches(")}
let caret = { (at: Int, len: Int) in CFRange(location: at, length: len) }
let before = FieldState(value: "hello world", caret: caret(5, 0), count: 11)
print(typedOutcome(" big", before: before, after: FieldState(value: "hello big world", caret: caret(9, 0), count: 15)))
// over a selection
let sel = FieldState(value: "hello world", caret: caret(6, 5), count: 11)
print(typedOutcome("모두", before: sel, after: FieldState(value: "hello 모두", caret: caret(8, 0), count: 8)))
print(typedOutcome("x", before: before, after: before))
print(typedOutcome("x", before: before, after: FieldState(value: "something", caret: caret(0, 0), count: 9)))
// a field that reads back no caret, only its text
print(typedOutcome("abc", before: FieldState(value: "", caret: caret(0, 0), count: 0), after: FieldState(value: "abc", caret: nil, count: nil)))
// the text already there, selected: nothing to change
print(replacing("hi", caret(0, 2), with: "hi") == "hi")
print(valueMatches("1,000", "1000"), valueMatches("Apr 3", "Apr  3"), valueMatches("7.00 kg", "7"), valueMatches("17", "7"), valueMatches(nil, ""))
`);
    expect(out).toEqual(["complete", "complete", "unchanged", "changed", "complete", "true", "true true true false false"]);
  }, 120_000);

  it("reads a written value back for longer after a refusal", () => {
    const act = body("performAction");
    const set = act.slice(act.indexOf('case "set-value":'), act.indexOf('case "focus":'));
    expect(set).toContain("set == .success ? 600 : 2000");
    expect(set).toContain('"verified": matched');
    expect(CUHOST).toContain("func callerGone() -> Bool");
  });
});
