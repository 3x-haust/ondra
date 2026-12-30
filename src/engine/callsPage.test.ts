import { beforeEach, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import { freshState, setState, state } from "../state/store";
import { setAgentShared } from "./appSettings";
import type { CallsNow } from "./callsPage";
import { runNow } from "./farRuns";
import * as discord from "./discord";

vi.mock("@tauri-apps/api/core", async (orig) => ({ ...(await orig<object>()), invoke: vi.fn() }));
const native = vi.mocked(invoke);
const op = (v: unknown) => setAgentShared("agent.call", v);

beforeEach(() => {
  setState(reconcile(freshState()));
  native.mockReset();
  native.mockImplementation(async (cmd: string, a?: unknown) => {
    const action = (a as { action?: string } | undefined)?.action;
    if (cmd === "call_support") return { runtime: true, connected: true };
    if (cmd === "phone_call" && action === "test") return { ok: false, error: "silence" };
    if (cmd === "call_account") throw "peer";
    return { phase: "offline" };
  });
});

it("tells a connected device what the calls section here would show", async () => {
  setState("settings", { phoneCalls: true, voiceImages: false });
  expect((await op({ op: "now" })) as CallsNow).toMatchObject({
    on: { voiceLab: false, phoneCalls: true, voiceLiveCamera: true, voiceImages: false, voiceComputer: true },
    support: { runtime: true, connected: true, slack: false },
    phone: { phase: "offline" },
  });
});

it("turns calls on and off as the switches here do", async () => {
  const sync = vi.spyOn(discord, "syncDiscord").mockResolvedValue();
  setState("settings", "agent", { on: true, name: "온드라" } as never);
  await op({ op: "set", key: "voiceLab", on: true });
  expect(state.settings.voiceLab).toBe(true);
  expect(sync).toHaveBeenCalledOnce();
  await op({ op: "set", key: "voiceComputer", on: false });
  expect(state.settings.voiceComputer).toBe(false);
  await op({ op: "set", key: "phoneCalls", on: false });
  expect(native).toHaveBeenCalledWith("phone_call", expect.objectContaining({ action: "stop" }));
  await expect(op({ op: "set", key: "telemetry", on: false })).rejects.toThrow("bad request");
  await expect(op({ op: "dial" })).rejects.toThrow("bad request");
});

it("runs the audio check and the account link behind, with the same outcomes", async () => {
  const test = (await op({ op: "test" })) as { run: string };
  const link = (await op({ op: "link", remove: false })) as { run: string };
  await new Promise((f) => setTimeout(f, 0));
  expect(runNow(test.run).end).toEqual({ ok: { ok: false, error: "silence" } });
  expect(runNow(link.run).end).toEqual({ error: "peer" });
});
