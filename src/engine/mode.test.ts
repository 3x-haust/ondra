import { beforeEach, describe, expect, it } from "vitest";
import { reconcile } from "solid-js/store";
import { freshState, setState } from "../state/store";
import { effortLevels, modeLists, nearLevel } from "./connections";
import { easier, runMode, withoutPersist } from "./mode";
import { keepLevels, levelsOf } from "./modelLevels";

const five = { low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
beforeEach(() => {
  setState(reconcile(freshState()));
  const acc = (id: string, provider: string) => ({ id, label: id, space: "home", providers: [provider], model: "", badModels: [], stats: {} }) as never;
  setState("accounts", [acc("g", "openai-codex"), acc("c", "anthropic")]);
  keepLevels("g", [{ id: "openai-codex/gpt-6.3-astra", reasoning: true, map: five }, { id: "openai-codex/gpt-6.2-sol", reasoning: true, map: five }]);
  keepLevels("c", [{ id: "anthropic/claude-opus-4-6", reasoning: true, map: { max: "max" } }, { id: "anthropic/claude-haiku-4-5", reasoning: true, map: null }]);
});

describe("the levels a model really takes", () => {
  it("follows the engine's list", () => {
    expect(levelsOf({ id: "a" })).toBeUndefined();
    expect(levelsOf({ id: "a", reasoning: false })).toEqual([]);
    expect(levelsOf({ id: "a", reasoning: true, map: null })).toEqual(["low", "medium", "high"]);
    expect(levelsOf({ id: "a", reasoning: true, map: { low: null, xhigh: "xhigh", max: null } })).toEqual(["medium", "high", "xhigh"]);
    expect(effortLevels("c", "anthropic/claude-opus-4-6")).toEqual(["low", "medium", "high", "max"]);
    expect(effortLevels("g", "openai-codex/gpt-6.3-astra")).toEqual(["low", "medium", "high", "xhigh", "max", "persistent"]);
    expect(effortLevels("g", "openai-codex/unlisted")).toBeUndefined();
  });

  it("lists speeds only for models that have one", () => {
    expect(modeLists("g", ["openai-codex/gpt-6.2-sol"]).speeds).toEqual({ "openai-codex/gpt-6.2-sol": ["fast", "ultrafast"] });
    expect(modeLists("c", ["anthropic/claude-haiku-4-5"])).toEqual({ levels: { "anthropic/claude-haiku-4-5": ["low", "medium", "high"] }, speeds: {} });
  });
});

describe("the mode a job runs with", () => {
  it("fits what was picked to the model", () => {
    expect(runMode("g", "openai-codex/gpt-6.3-astra", "persistent+fast")).toBe("persistent+fast");
    expect(runMode("g", "openai-codex/gpt-6.2-sol", "persistent+fast")).toBe("xhigh+fast");
    expect(runMode("c", "anthropic/claude-haiku-4-5", "max+fast")).toBe("high");
    expect(runMode("c", "anthropic/claude-haiku-4-5", undefined)).toBe("high");
    expect(runMode("c", "anthropic/claude-haiku-4-5", "off")).toBe("off");
    expect(nearLevel(["low", "medium", "high"], "persistent")).toBe("high");
    expect(withoutPersist("persistent+fast")).toBe("xhigh+fast");
  });

  it("drops only what the service refused", () => {
    expect(easier("high+fast", "429 rate limit")).toBe("high");
    expect(easier("persistent+fast", "speed is not supported")).toBe("persistent");
    expect(easier("persistent", "Invalid value: 'disabled'")).toBe("xhigh");
    expect(easier("high", "429 rate limit")).toBeUndefined();
    expect(easier("high+fast", "model_not_found")).toBeUndefined();
  });
});
