import { describe, expect, it } from "vitest";
import { appNote, DEFAULT_VOICE, defaultVoice } from "./agentVoice";

describe("a note for what is typed in the app", () => {
  it("keeps the agent's voice and stays in the app", () => {
    const n = appNote("메타몽", { voice: "", ways: "짧게", known: "- 민지: 디자인" });
    expect(n).toContain(DEFAULT_VOICE);
    expect(n).toContain("not in a messenger");
    expect(n).toContain("짧게");
    expect(n).toContain("- 민지: 디자인");
    expect(appNote("메타몽", { voice: "존댓말로" })).not.toContain(DEFAULT_VOICE);
  });
  it("leaves the voice to the device that has it", () => {
    expect(appNote("메타몽")).not.toContain(DEFAULT_VOICE);
  });
});

describe("the default voice", () => {
  it("follows the agent's name", () => {
    expect(DEFAULT_VOICE.startsWith("넌 메타몽이야. ")).toBe(true);
    expect(defaultVoice("코코").startsWith("넌 코코야. ")).toBe(true);
    expect(defaultVoice("Kai").startsWith("네 이름은 Kai. ")).toBe(true);
    expect(appNote("코코", { voice: "" })).toContain("넌 코코야.");
    expect(appNote("코코", { voice: "" })).not.toContain("메타몽");
  });
});
