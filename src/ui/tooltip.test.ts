import { describe, expect, it } from "vitest";
import { placeTip, repeats, splitKeys } from "./tooltip";

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
const view = { width: 800, height: 600 };

describe("where a tip goes", () => {
  it("centred under the element", () => {
    expect(placeTip(rect(100, 100, 40, 20), { width: 80, height: 24 }, view)).toEqual({ left: 80, top: 126, above: false });
  });
  it("over it when there's no room below", () => {
    expect(placeTip(rect(100, 570, 40, 20), { width: 80, height: 24 }, view)).toEqual({ left: 80, top: 540, above: true });
  });
  it("kept inside the window at either side", () => {
    expect(placeTip(rect(0, 100, 20, 20), { width: 200, height: 24 }, view).left).toBe(8);
    expect(placeTip(rect(780, 100, 20, 20), { width: 200, height: 24 }, view).left).toBe(592);
  });
});

describe("where the tip would cover what you read", () => {
  it("goes beside the rail and over the input", () => {
    expect(placeTip(rect(10, 100, 34, 34), { width: 80, height: 24 }, view, "right")).toEqual({ left: 50, top: 105, above: false });
    expect(placeTip(rect(100, 400, 40, 20), { width: 80, height: 24 }, view, "above")).toEqual({ left: 80, top: 370, above: true });
  });
});

describe("keys in a tip", () => {
  it("stand apart from the name", () => {
    expect(splitKeys("새 대화 (⌘T)")).toEqual({ label: "새 대화", keys: "⌘T" });
    expect(splitKeys("메모리 ⇧⌘M")).toEqual({ label: "메모리", keys: "⇧⌘M" });
    expect(splitKeys("패널 (Ctrl+Shift+B)")).toEqual({ label: "패널", keys: "Ctrl+Shift+B" });
    expect(splitKeys("닫기 esc")).toEqual({ label: "닫기", keys: "Esc" });
    expect(splitKeys("보내기 (↵)")).toEqual({ label: "보내기", keys: "↵" });
  });
  it("leave other text alone", () => {
    expect(splitKeys("src/app (copy)")).toEqual({ label: "src/app (copy)", keys: "" });
    expect(splitKeys("⌘2")).toEqual({ label: "⌘2", keys: "" });
  });
});

describe("when a tip has nothing to add", () => {
  it("is what the button already says", () => {
    expect(repeats("자동", "자동")).toBe(true);
    expect(repeats("blog / 4월 회고 초안", "4월 회고 초안")).toBe(true);
    expect(repeats("4월 회고 초안\nblog", "4월 회고 초안 · blog")).toBe(true);
  });
  it("still says what isn't there", () => {
    expect(repeats("acme", "~/acme")).toBe(false);
    expect(repeats("", "검색 ⌘K")).toBe(false);
    expect(repeats("변경 8파일", "변경 사항 에디터 (⌥⌘G)")).toBe(false);
  });
});
