import { describe, expect, it } from "vitest";
import { fitWays } from "./agentWays";
import { openHow } from "./captain";

describe("the agent's ways", () => {
  it("are read whole at the length people really write them", () => {
    const text = Array.from({ length: 60 }, (_, i) => `- ${i}번째 방식: ${"가".repeat(90)}`).join("\n");
    expect(text.length).toBeGreaterThan(5000);
    expect(fitWays(text)).toBe(text);
  });

  it("past the limit lose the oldest whole lines, never the newest", () => {
    const lines = Array.from({ length: 10 }, (_, i) => `- ${i} ${"x".repeat(20)}`);
    expect(fitWays(lines.join("\n"), 80)).toBe(lines.slice(-3).join("\n"));
  });
});

describe("how a job shows where it was asked", () => {
  it("is quiet on Telegram unless asked to show, and as told elsewhere", () => {
    expect(openHow({}, "tg:-1001~2")).toEqual({ quiet: true, shots: false, flat: true, checklist: false });
    expect(openHow({ quiet: false, thread: true, shots: true, checklist: true }, "tg:-1001~2")).toEqual({});
    expect(openHow({ thread: false }, "1575415328895148085")).toEqual({ flat: true });
    expect(openHow({}, "1575415328895148085")).toEqual({});
  });

  it("takes a room of any messenger", () => {
    expect(openHow({ room: "tg:-1001~2" }, "1575415328895148085")).toMatchObject({ room: "tg:-1001~2", quiet: true });
    expect(openHow({ room: "<#1575417718494990337>" }, "tg:-1001~2")).toEqual({ room: "1575417718494990337" });
    expect(openHow({ room: "일반" }, "1575415328895148085")).toEqual({});
  });
});
