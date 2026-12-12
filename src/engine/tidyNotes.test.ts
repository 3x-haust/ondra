import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setState } from "../state/store";
import * as absorb from "./absorb";
import { tidyMemory } from "./tidy";

describe("other tools' notes on a memory tidy", () => {
  beforeEach(() => {
    setState("spaces", []);
    setState("projects", []);
    setState("tasks", []);
    setState("memory", []);
    setState("memoryTidy", undefined);
    setState("settings", "learn", true);
  });
  afterEach(() => vi.restoreAllMocks());

  it("brings them in when the setting is on, which it is by default", async () => {
    setState("settings", "absorbNotes", undefined);
    const take = vi.spyOn(absorb, "absorbNotes").mockResolvedValue(0);
    await tidyMemory(true);
    expect(take).toHaveBeenCalledTimes(1);
  });

  it("leaves them alone when the user turned it off", async () => {
    setState("settings", "absorbNotes", false);
    const find = vi.spyOn(absorb, "findNotes").mockResolvedValue([]);
    const take = vi.spyOn(absorb, "absorbNotes").mockResolvedValue(0);
    await tidyMemory(true, "work");
    await tidyMemory(true);
    expect(find).not.toHaveBeenCalled();
    expect(take).not.toHaveBeenCalled();
  });
});
