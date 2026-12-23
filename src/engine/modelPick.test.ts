import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";

const LISTS: Record<string, string[]> = {
  c1: ["anthropic/claude-a", "anthropic/claude-b"],
  c2: ["anthropic/claude-a"],
  g1: ["openai-codex/gpt-a", "openai-codex/gpt-b"],
};
vi.mock("../lib/native", async (real) => ({ ...(await real<object>()), engineModels: async (id: string) => LISTS[id] ?? [] }));

const { accountById, freshState, setState, state, taskById } = await import("../state/store");
const { refreshModels } = await import("./modelList");
const { chooseAccount, createTask, markLimited, modelPool, pickSpaceModel, setTaskModel } = await import("./tasks");

beforeEach(async () => {
  setState(reconcile(freshState()));
  setState("spaces", [{ id: "home", label: "개인" } as never]);
  const acc = (id: string, provider: string, model: string) => ({ id, label: id, space: "home", providers: [provider], model, badModels: [], stats: {} }) as never;
  setState("accounts", [acc("c1", "anthropic", "anthropic/claude-a"), acc("c2", "anthropic", "anthropic/claude-a"), acc("g1", "openai-codex", "openai-codex/gpt-a")]);
  await Promise.all(["c1", "c2", "g1"].map((id) => refreshModels(id)));
});

describe("picking a model while the account is on auto", () => {
  it("offers every connected account, or one service's when auto is limited to it", () => {
    expect(modelPool("home")).toEqual(["c1", "c2", "g1"]);
    setState("accountPick", { home: "auto:Claude" });
    expect(modelPool("home")).toEqual(["c1", "c2"]);
  });

  it("moves auto to an account that has the model", () => {
    pickSpaceModel("home", "c1", "openai-codex/gpt-b", "high");
    expect(chooseAccount("home", "x")).toBe("g1");
    expect(accountById("g1")?.model).toBe("openai-codex/gpt-b");
    expect(accountById("c1")?.model).toBe("anthropic/claude-a");
    pickSpaceModel("home", "g1", "anthropic/claude-b", "high");
    expect(chooseAccount("home", "x")).toBe("c1");
  });

  it("only changes the chosen account when the account is fixed", () => {
    setState("accountPick", { home: "c2" });
    pickSpaceModel("home", "c2", "anthropic/claude-a", "low");
    expect(state.modelPick).toBeUndefined();
    expect(chooseAccount("home", "x")).toBe("c2");
  });

  it("moves an idle task to an account with the model and stays on auto", async () => {
    const id = createTask({ space: "home", title: "일", topic: "x", ask: "x", accountId: "c1" });
    setState("tasks", (t) => t.id === id, "status", "done");
    await setTaskModel(id, "openai-codex/gpt-b", "high");
    expect(taskById(id)).toMatchObject({ accountId: "g1", model: "openai-codex/gpt-b" });
    expect(taskById(id)?.accountPinned).toBeUndefined();
  });

  it("goes on with another service when every account with the model is used up", () => {
    pickSpaceModel("home", "c1", "openai-codex/gpt-b", "high");
    markLimited("g1");
    expect(["c1", "c2"]).toContain(chooseAccount("home", "x"));
  });
});
