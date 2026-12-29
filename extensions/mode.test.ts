import { afterEach, describe, expect, it, vi } from "vitest";
import mode from "./mode";
import { applyMode, canPersist, deadlineAt, engineLevel, joinMode, speedsOf, splitMode } from "./lib/modes";

afterEach(() => vi.unstubAllEnvs());
const codex = (id: string) => ({ provider: "openai-codex", id });
const claude = (id: string) => ({ provider: "anthropic", id });

describe("which models have a fast speed and persistent", () => {
  it.each([
    [codex("gpt-6.3-astra"), ["fast"]],
    [codex("gpt-6.2-sol"), ["fast", "ultrafast"]],
    [codex("gpt-5.6-luna"), ["fast"]],
    [codex("gpt-5.5"), []],
    [{ provider: "openai", id: "gpt-6.2-astra" }, ["fast", "ultrafast"]],
    [claude("claude-opus-5-5"), ["fast"]],
    [claude("claude-fable-5-2"), ["fast"]],
    [claude("claude-opus-5-6"), []],
    [claude("claude-opus-5"), []],
    [claude("claude-sonnet-5-6"), []],
    [{ provider: "github-copilot", id: "gpt-6.3-astra" }, []],
    [{ provider: "amazon-bedrock", id: "claude-opus-5-5" }, []],
    [{ provider: "direct-hub", id: "claude-opus-5-5", hub: true }, ["fast"]],
    [{ provider: "direct-x", id: "gpt-6.3-astra" }, []],
  ])("%o → %o", (m, speeds) => expect(speedsOf(m)).toEqual(speeds));

  it("keeps persistent to GPT-6.3 Astra on a ChatGPT sign-in or a hub", () => {
    expect(canPersist(codex("gpt-6.3-astra"))).toBe(true);
    expect(canPersist({ provider: "direct-hub", id: "gpt-6.3-astra", hub: true })).toBe(true);
    expect(canPersist(codex("gpt-6.2-astra"))).toBe(false);
    expect(canPersist({ provider: "github-copilot", id: "gpt-6.3-astra" })).toBe(false);
  });
});

describe("what is sent", () => {
  it("reads and writes the kept value", () => {
    expect(splitMode("high+fast")).toEqual({ effort: "high", speed: "fast" });
    expect(splitMode("max+other")).toEqual({ effort: "max", speed: "" });
    expect(joinMode("low", "")).toBe("low");
    expect([engineLevel("persistent+fast"), engineLevel("low+fast"), engineLevel("")]).toEqual(["max", "low", "high"]);
  });

  it("asks each service for speed in its own way", () => {
    const go = (m: { provider: string; id: string }, v: string) => applyMode({ model: m.id }, m, splitMode(v), 0);
    expect(go(codex("gpt-6.3-astra"), "high+fast")).toEqual({ model: "gpt-6.3-astra", service_tier: "priority" });
    expect(go(codex("gpt-6.2-sol"), "high+ultrafast")).toEqual({ model: "gpt-6.2-sol", service_tier: "ultrafast" });
    expect(go(claude("claude-opus-5-5"), "high+fast")).toEqual({ model: "claude-opus-5-5", speed: "fast" });
    expect(go(claude("claude-opus-5-6"), "high+fast")).toEqual({ model: "claude-opus-5-6" });
  });

  it("sends persistent as the service knows it, with a deadline", () => {
    const sent = applyMode({ model: "gpt-6.3-astra", instructions: "Base", reasoning: { effort: "max", summary: "auto" } }, codex("gpt-6.3-astra"), splitMode("persistent"), Date.UTC(2026, 11, 29));
    expect(sent.reasoning).toEqual({ effort: "disabled", summary: "auto" });
    expect(sent.instructions).toMatch(/^Base\n\n<persistent_mode>[\s\S]*2026-12-29T00:00:00Z/);
    const hub = applyMode({ model: "gpt-6.3-astra", input: [{ role: "developer" }, { role: "user" }] }, { provider: "direct-h", id: "gpt-6.3-astra", hub: true }, splitMode("persistent"), 0);
    expect(hub.input.map((x: { role: string }) => x.role)).toEqual(["developer", "developer", "user"]);
  });

  it("renews the deadline when half of it has passed", () => {
    const h = 3_600_000;
    expect(deadlineAt(0, 0)).toBe(24 * h);
    expect(deadlineAt(11 * h, 24 * h)).toBe(24 * h);
    expect(deadlineAt(13 * h, 24 * h)).toBe(37 * h);
  });

  it("changes while the engine runs", async () => {
    vi.stubEnv("ONDRA_MODE", "high");
    const on = new Map<string, (e: unknown, c: unknown) => unknown>();
    let change!: (a: string) => Promise<void>;
    mode({ registerCommand: (_: string, c: { handler: typeof change }) => (change = c.handler), on: (n: string, f: never) => on.set(n, f) });
    const ask = () => on.get("before_provider_request")!({ payload: { model: "gpt-6.3-astra" } }, { model: codex("gpt-6.3-astra") });
    expect(ask()).toBeUndefined();
    await change("high+fast");
    expect(ask()).toMatchObject({ service_tier: "priority" });
  });
});
