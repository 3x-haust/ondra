import { beforeEach, describe, expect, it } from "vitest";
import { reconcile } from "solid-js/store";
import { freshState, setState, state } from "../state/store";
import { autoServices } from "../state/autoPick";
import { checked } from "./appSettings";
import { agentAccount, autoRouted, chooseAccount, createTask, pickFor, spareAccount } from "./tasks";

beforeEach(() => {
  setState(reconcile(freshState()));
  setState("spaces", [{ id: "home", label: "개인" } as never]);
  setState("accounts", [
    { id: "c1", label: "Claude 1", space: "home", providers: ["anthropic"], model: "" } as never,
    { id: "c2", label: "Claude 2", space: "home", providers: ["anthropic"], model: "" } as never,
    { id: "g1", label: "GPT 1", space: "home", providers: ["openai-codex"], model: "" } as never,
    { id: "g2", label: "GPT 2", space: "home", providers: ["openai-codex"], model: "" } as never,
  ]);
});

describe("auto among one service's accounts", () => {
  it("offers a service only when it has two accounts and is not every account", () => {
    expect(autoServices([["Claude"], ["Claude"], ["ChatGPT"], ["ChatGPT"]])).toEqual(["Claude", "ChatGPT"]);
    expect(autoServices([["Claude"], ["Claude"], ["ChatGPT"]])).toEqual(["Claude"]);
    expect(autoServices([["Claude"], ["Claude"]])).toEqual([]);
  });

  it("a workspace set to Claude-only auto picks and moves only among Claude accounts", () => {
    setState("accountPick", { home: "auto:Claude" });
    expect(["c1", "c2"]).toContain(chooseAccount("home", "x"));
    setState("accountPick", { home: "auto:ChatGPT" });
    expect(["g1", "g2"]).toContain(chooseAccount("home", "x"));
    const id = createTask({ space: "home", title: "일", topic: "x", ask: "x" });
    const t = state.tasks.find((x) => x.id === id)!;
    expect(autoRouted(t)).toBe(true);
    const other = t.accountId === "g1" ? "g2" : "g1";
    expect(spareAccount("home", t.accountId)).toBe(other);
  });

  it("falls back to every account when that service has none left", () => {
    setState("accountPick", { home: "auto:Gemini" });
    expect(["c1", "c2", "g1", "g2"]).toContain(chooseAccount("home", "x"));
  });

  it("the agent, or one of its channels, can be set to one service's auto", () => {
    setState("accountPick", { home: "auto" });
    setState("settings", "agent", { on: true, name: "메타몽", space: "home", account: "auto:ChatGPT", places: [{ channel: "c-claude", account: "auto:Claude" }] });
    expect(["g1", "g2"]).toContain(agentAccount("home"));
    expect(["c1", "c2"]).toContain(agentAccount("home", "c-claude"));
    const bot = createTask({ space: "home", title: "봇 일", topic: "x", ask: "x", agent: { channel: "c-claude" } });
    const t = state.tasks.find((x) => x.id === bot)!;
    expect(["c1", "c2"]).toContain(t.accountId);
    expect(autoRouted(t)).toBe(true);
    expect(spareAccount("home", t.accountId, pickFor(t))).toBe(t.accountId === "c1" ? "c2" : "c1");
    expect(checked("agent.account", "auto:Claude")).toEqual({ ok: true, value: "auto:Claude" });
    expect(checked("agent.account", "auto:Nope").ok).toBe(false);
  });
});
