import { describe, expect, it } from "vitest";
import { keyMessages, textMessages } from "./streamKeys";

const k = (key: string, o: Partial<Record<"shiftKey" | "altKey" | "metaKey" | "ctrlKey", boolean>> = {}, code = "") => ({ key, code, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, ...o });

describe("keys typed on a page shown from a stream", () => {
  it("types letters and presses named keys", () => {
    expect(keyMessages(k("A", { shiftKey: true }, "KeyA"), false)).toEqual([
      { type: "input_keyboard", eventType: "keyDown", key: "A", code: "KeyA", keyCode: 65, modifiers: 8, text: "A" },
      { type: "input_keyboard", eventType: "keyUp", key: "A", code: "KeyA", keyCode: 65, modifiers: 8 },
    ]);
    expect(keyMessages(k("Enter", {}, "Enter"), false)![0]).toMatchObject({ keyCode: 13, text: "\r" });
    expect(keyMessages(k("Tab"), false)![0]).toMatchObject({ eventType: "rawKeyDown", keyCode: 9 });
  });

  it("edits with the platform's own keys and leaves the app its shortcuts", () => {
    expect(keyMessages(k("a", { metaKey: true }), true)![0]).toMatchObject({ commands: ["selectAll"] });
    expect(keyMessages(k("ArrowLeft", { altKey: true, shiftKey: true }), false)![0]).toMatchObject({ commands: ["moveWordLeftAndModifySelection"] });
    expect(keyMessages(k("w", { metaKey: true }), true)).toBeUndefined();
    expect(keyMessages(k("F5"), false)).toBeUndefined();
  });

  it("types pasted and composed text one character at a time", () => {
    expect(textMessages("한\r\nb").map((m) => m.text ?? m.eventType)).toEqual(["한", "\r", "keyUp", "b"]);
  });
});
