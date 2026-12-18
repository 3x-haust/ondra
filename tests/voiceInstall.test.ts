import { describe, expect, it } from "vitest";
import { voiceState } from "../src/engine/voice";
import type { ComponentStatus } from "../src/lib/native";

const part = (name: string, state: ComponentStatus["state"], size: number, percent = 0): ComponentStatus => ({ name, version: "1", state, percent, size, error: null });

describe("voice component install state", () => {
  it("is missing when this build offers no voice parts", () => {
    expect(voiceState([])).toBeNull();
    expect(voiceState([part("voice", "absent", 1), undefined])).toBeNull();
  });

  it("waits to be asked, then reports progress weighted by size", () => {
    expect(voiceState([part("voice", "absent", 100), part("voice-tts", "absent", 300)])).toEqual({ state: "absent", percent: 0, size: 400 });
    expect(voiceState([part("voice", "ready", 100, 100), part("voice-tts", "downloading", 300, 50)])).toEqual({ state: "coming", percent: 62, size: 400 });
    expect(voiceState([part("voice", "ready", 100, 100), part("voice-tts", "queued", 300)])?.state).toBe("coming");
    expect(voiceState([part("voice", "ready", 100, 100), part("voice-tts", "ready", 300, 100)])).toEqual({ state: "ready", percent: 100, size: 400 });
  });

  it("asks again for parts that never came, and shows a failure only once nothing is left to fetch", () => {
    expect(voiceState([part("voice", "failed", 100), part("voice-tts", "absent", 300)])?.state).toBe("absent");
    expect(voiceState([part("voice", "failed", 100), part("voice-tts", "ready", 300, 100)])?.state).toBe("failed");
    expect(voiceState([part("voice", "failed", 100), part("voice-tts", "downloading", 300, 10)])?.state).toBe("coming");
  });
});
