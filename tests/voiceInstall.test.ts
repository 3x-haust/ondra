import { describe, expect, it } from "vitest";
import { voiceState } from "../src/engine/voice";
import type { ComponentStatus } from "../src/lib/native";
import { voiceNote } from "../src/pet/talk";
import { remoteModel, VOICE_MODELS } from "../scripts/bundle-voice.mjs";
import { plan } from "../scripts/components.mjs";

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

  it("says how much storage is missing", () => {
    const full = { ...part("voice-tts", "failed", 300), error: "space:3500000000" };
    expect(voiceState([part("voice", "failed", 100), full])).toEqual({ state: "failed", percent: 0, size: 400, short: 3_500_000_000 });
    expect(voiceNote(voiceState([full]))).toMatchObject({ bad: true, again: true, text: expect.stringContaining("3.5GB") });
  });

  it("tells the size before it is turned on and the progress after", () => {
    expect(voiceNote(null)).toBeUndefined();
    expect(voiceNote(voiceState([part("voice", "ready", 1)]))).toBeUndefined();
    expect(voiceNote(voiceState([part("voice", "absent", 5_810_000_000)]))?.text).toContain("5.9GB");
    expect(voiceNote(voiceState([part("voice", "downloading", 100, 42)]))?.text).toContain("42%");
  });
});

describe("voice models fetched from where they were published", () => {
  it("pins every file and never asks the release to carry them", () => {
    const models = VOICE_MODELS.map(remoteModel);
    expect(models.map((m: { name: string }) => m.name)).toEqual(["voice-tts", "voice-asr"]);
    for (const m of models) {
      expect(m.url).toMatch(/^https:\/\/huggingface\.co\/[\w./-]+\/resolve\/[0-9a-f]{40}$/);
      expect(m.files.some((f: { path: string }) => f.path === "config.json")).toBe(true);
      for (const f of m.files) expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const { manifest, upload } = plan(models, null, "v9.9.9");
    expect(upload).toEqual([]);
    expect(manifest.components[0]).toMatchObject({ lazy: true, size: 3_080_140_019, url: models[0].url });
    expect(manifest.components[0].files).toHaveLength(13);
  });
});
