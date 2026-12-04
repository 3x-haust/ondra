import { describe, expect, it } from "vitest";
import { answerFor, sessionFile } from "./browser-gate";

describe("browser gate", () => {
  it("names the session file the way the browser does", () => {
    expect(sessionFile("w-tmx8a8b6kxhxj-52668")).toBe("w-tmx8a8b6kxhxj-52668");
    expect(sessionFile("w-a/b c")).toBe("w-a_b_c");
  });
  it("asks only when it can show a card", () => {
    expect(answerFor(true, undefined)).toBe("yes");
    expect(answerFor(false, undefined)).toBe("none");
    expect(answerFor(false, { hasUI: true, ui: { confirm: async () => true } })).toBe("ask");
    expect(answerFor(false, { hasUI: false, ui: { confirm: async () => true } })).toBe("none");
  });
});
