import { reconcile } from "solid-js/store";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { freshState, setState, state } from "../state/store";
import type { Account } from "../state/types";
import { checked, readSettings, setAgentShared, writeSettings } from "./appSettings";
import { callAccounts, callChoices, callModel, callModelPage, callOptions, callPick, loadCallChoices, setCallModel } from "./callModel";
import { syncVoiceOptions, voiceOptions } from "./discord";
import { readModelList } from "./modelList";
import * as native from "../lib/native";

vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));

const account = (id: string, model: string, patch?: Partial<Account>): Account => ({
  id, label: id, space: "home", providers: [model.split("/")[0]], model, badModels: [],
  stats: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ...patch,
});

function api(baseUrl = "https://models.example.org/v1", preset = "openai") {
  const model = { contextWindow: 128000, maxTokens: 8000, reasoning: false };
  return account("endpoint", "direct-team/demo/text:v1", {
    connection: {
      provider: "direct-team", baseUrl, preset, api: "openai-completions", headers: ["X-Private"], hasKey: true,
      models: [
        { ...model, id: "demo/text:v1", name: "Small", image: false, tools: false },
        { ...model, id: "demo/multi", name: "Vision", image: true, tools: true },
      ],
    },
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset().mockResolvedValue({});
  setState(reconcile(freshState()));
  setState("spaces", (s) => [...s, { ...s[0], id: "work", label: "회사" }]);
  setState("accounts", [
    account("chat", "openai-codex/gpt-6.3-astra"), account("other", "anthropic/claude-opus-4-6"),
    account("elsewhere", "anthropic/company", { space: "work" }), account("gone", "google/hidden", { signedOut: 1 }), api(),
  ]);
  setState("accountPick", { home: "chat" });
  setState("settings", { voiceLab: true, phoneCalls: true, agent: { name: "Ondra", on: true, space: "home", account: "other" } });
});

describe("call model selection", () => {
  it("follows the agent until explicitly changed and keeps personal and agent defaults intact", async () => {
    expect(callPick()).toBe("auto");
    expect((await voiceOptions()).profile).toEqual({ account: "other", model: "anthropic/claude-opus-4-6" });
    const original = JSON.stringify([state.accounts, state.accountPick, state.settings.agent]);
    setCallModel("chat:openai-codex/gpt-6.3-astra");
    expect(callOptions().profile?.account).toBe("chat");
    expect(JSON.stringify([state.accounts, state.accountPick, state.settings.agent])).toBe(original);
    setState("accounts", 0, "model", "openai-codex/gpt-5.6");
    expect(callOptions().profile?.model).toBe("openai-codex/gpt-6.3-astra");
    setCallModel("auto");
    expect(callOptions().profile?.account).toBe("other");
    setState("settings", "agent", "account", "auto:ChatGPT");
    expect(callOptions().profile?.account).toBe("chat");
    setState("settings", "agent", "account", "auto:Claude");
    expect(callOptions().profile?.account).toBe("other");
  });

  it("allows a non-default model from the catalog without choosing a default for the account", async () => {
    setState("accounts", [account("fresh", "", { providers: ["anthropic"] })]);
    const list = vi.spyOn(native, "engineModels").mockResolvedValue([
      "anthropic/claude-a", "anthropic/claude-b", "anthropic/claude-a", "google/hidden", "anthropic/--arg", "anthropic/with space",
    ]);
    await loadCallChoices();
    expect(callChoices().map((m) => m.model)).toEqual(["anthropic/claude-a", "anthropic/claude-b"]);
    expect(state.accounts[0].model).toBe("");
    setCallModel("fresh:anthropic/claude-b");
    expect(callModel()?.model).toBe("anthropic/claude-b");
    list.mockResolvedValue(["anthropic/claude-a"]);
    await readModelList("fresh", true);
    expect(callModel()).toBeUndefined();
    expect(state.accounts[0].model).toBe("");
  });

  it("shows the account default first and the other versions in descending order without exposing a lone email", async () => {
    setState("accounts", [account("sorted", "provider/model-6.3")]);
    vi.spyOn(native, "engineModels").mockResolvedValue(["provider/model-5.6", "provider/model-6.1", "provider/model-6.12", "provider/model-6.3"]);
    await loadCallChoices();
    expect(callChoices().map((m) => m.model)).toEqual(["provider/model-6.3", "provider/model-6.12", "provider/model-6.1", "provider/model-5.6"]);
    const names = () => callModelPage((a, short) => short ? "Provider" : a.id + "@example.org").names;
    expect(names()).toEqual({ sorted: "Provider" });
    setState("accounts", (items) => [...items, account("second", "provider/model-6.3")]);
    expect(names()).toEqual({ sorted: "sorted@example.org", second: "second@example.org" });
  });

  it("binds an explicit choice to its account and workspace and never substitutes another", () => {
    setCallModel("other:anthropic/claude-opus-4-6");
    setState("accounts", 1, "signedOut", 1);
    expect(callOptions()).toEqual({ images: false, camera: false, computer: false });
    setState("settings", "agent", { space: "work", account: "elsewhere" });
    expect(callPick()).toBe("auto");
    expect(callModel()?.account).toBe("elsewhere");
    expect(callAccounts().map((a) => a.id)).toEqual(["elsewhere"]);
    setCallModel("elsewhere:anthropic/company");
    setState("settings", "agent", { space: "home", account: "chat" });
    expect(callPick()).toBe("other:anthropic/claude-opus-4-6");
    expect(callModel()).toBeUndefined();
    setState("accounts", 1, "signedOut", undefined);
    expect(callModel()?.account).toBe("other");
    setState("accounts", 1, "providers", ["google"]);
    expect(callModel()).toBeUndefined();
  });

  it("respects the selected model's capabilities and the owner's switches across model changes", async () => {
    setState("settings", "voiceImages", false);
    setCallModel("endpoint:direct-team/demo/text:v1");
    expect(await voiceOptions()).toEqual({ camera: false, computer: false, images: false, profile: { account: "endpoint", model: "direct-team/demo/text:v1" } });
    setCallModel("endpoint:direct-team/demo/multi");
    expect(callOptions()).toMatchObject({ camera: true, computer: true, images: false });
    expect(callModel()).toMatchObject({ api: true, image: true, name: "Vision" });
    setState("accounts", 4, "connection", "models", (models) => models.slice(0, 1));
    expect(callModel()).toBeUndefined();
  });

  it.each([
    ["http://localhost:1234/v1", "lmstudio"], ["https://intranet.lan/v1", "openai"], ["https://127.0.0.1", "custom"],
    ["https://[::1]", "custom"], ["https://host.example.com", "ollama"], ["https://192.168.1.9", "custom"],
    ["https://a:b@example.org", "custom"], ["invalid", "custom"],
  ])("keeps local or unusable connections out of calls (%s)", (url, preset) => {
    setState("accounts", [api(url, preset)]);
    setState("settings", "agent", "account", "endpoint");
    expect(callModel()).toBeUndefined();
    expect(callChoices()).toEqual([]);
    expect(() => setCallModel("endpoint:direct-team/demo/multi")).toThrow();
  });

  it("sends only profile and feature flags to both enabled call services", async () => {
    setCallModel("endpoint:direct-team/demo/multi");
    await syncVoiceOptions();
    expect(invoke).toHaveBeenCalledWith("lab_call", { action: "configure", options: callOptions() });
    expect(invoke).toHaveBeenCalledWith("phone_call", { action: "configure", options: callOptions() });
    vi.mocked(invoke).mockClear();
    setState("settings", { phoneCalls: false, voiceLab: false });
    await syncVoiceOptions();
    expect(invoke).not.toHaveBeenCalled();
    expect(JSON.stringify(callModelPage((a) => a.label))).not.toMatch(/example.org|X-Private|hasKey|elsewhere|hidden/);
  });

  it("serializes rapid model changes for an active call", async () => {
    setState("settings", "phoneCalls", false);
    let resume!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const first = new Promise<void>((resolve) => { resume = resolve; });
    vi.mocked(invoke).mockImplementationOnce(() => { started(); return first; });
    const applying = syncVoiceOptions();
    await ready;
    setCallModel("chat:openai-codex/gpt-6.3-astra");
    const next = syncVoiceOptions();
    expect(invoke).toHaveBeenCalledTimes(1);
    resume();
    await Promise.all([applying, next]);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke).toHaveBeenLastCalledWith("lab_call", { action: "configure", options: callOptions() });
  });

  it("lets the owner select a valid call model via settings and a paired agent page within the right workspace", async () => {
    const id = "endpoint:direct-team/demo/multi";
    expect(checked("agent.callModel", "elsewhere:anthropic/company").ok).toBe(false);
    expect(checked("agent.callModel", "chat:openai-codex/invented").ok).toBe(false);
    expect(await readSettings("work")).not.toHaveProperty(["agent.callModel"]);
    expect((await writeSettings({ "agent.callModel": id }, "work"))["agent.callModel"]).toMatchObject({ changed: false });
    expect((await writeSettings({ "agent.callModel": id }, "home"))["agent.callModel"]).toEqual({ changed: true, was: "auto", now: id });
    expect(callOptions().profile?.model).toBe("direct-team/demo/multi");
    await expect(setAgentShared("agent.callModel", "gone:google/hidden")).rejects.toThrow();
    expect(await setAgentShared("agent.callModel", "auto")).toBe("auto");
    expect(callOptions().profile?.account).toBe("other");
  });
});
