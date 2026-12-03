// The browser tool's read-back after `fill` (src-tauri/helpers/browser/Checks.swift, fieldJS;
// the Rust build runs the same script): what a field shows after typing is judged by meaning,
// never loosely. A field may add a currency sign; regrouped digits may mean another amount, so
// they are only "unsure"; a moved point, a lost sign or a number inside a longer one is wrong.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const swift = readFileSync(new URL("../src-tauri/helpers/browser/Checks.swift", import.meta.url), "utf8");
const source = swift.match(/let fieldJS = #"""\n([\s\S]*?)\n"""#/)![1];
const fieldJS = new Function(`return (${source})`)() as (this: object, typed: string, set: boolean) => { verdict: string };

/** the verdict for a plain text input that shows `shown` after `typed` was typed */
function verdict(typed: string, shown: string, type = "text") {
  (globalThis as { document?: unknown }).document = { activeElement: null };
  const input = {
    isConnected: true, isContentEditable: false, tagName: "INPUT", type, value: shown, readOnly: false, disabled: false,
    getAttribute: () => null, matches: () => false, closest: () => null,
  };
  return fieldJS.call(input, typed, false).verdict;
}

describe("fill read-back", () => {
  it.each([
    ["1250", "1250"], ["1250", "$1250"], ["1250", "1250.00"], ["1250", "€ 1250,00"], ["1250", "USD 1250"],
    ["12.50", "$12.50"], ["-5", "-5.00"], ["Seoul", "seoul"], ["김철수", "김철수"], ["a  b", "a b"],
  ])("takes %j shown as %j", (typed, shown) => expect(verdict(typed, shown)).toBe("ok"));

  it.each([
    ["174250", "$174,250"], ["1250", "1.250"], ["1250", "KWD 1.250"], ["1250", "1 250"], ["1", "1,000"],
    ["1250", "AB1250"], ["1250", "#1250.00"], ["01012345678", "010-1234-5678"], ["Seo", "Seoul, South Korea"],
  ])("is unsure of %j shown as %j", (typed, shown) => expect(verdict(typed, shown)).toBe("unsure"));

  it.each([
    ["1250", "12.50"], ["12,50", "1,250"], ["12.50", "112.50"], ["-5", "5"], ["5", "(5)"], ["5", "-5"],
    ["1250", "AB12500"], ["1250", ""], ["", "old"], ["Seoul", "Busan"], ["2026-12-03", "12/03/2026"],
  ])("refuses %j shown as %j", (typed, shown) => expect(verdict(typed, shown)).toBe("bad"));

  it("reads a hyphen after letters as a code, not a minus", () => expect(verdict("SKU-1234", "SKU-1234")).toBe("ok"));
  it("compares a password exactly", () => expect(verdict("Secret", "secret", "password")).toBe("bad"));
});
