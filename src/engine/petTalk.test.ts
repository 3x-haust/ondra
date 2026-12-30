import { beforeEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({ events: new Map<string, (v: unknown) => void>(), petCall: vi.fn(async () => ({ kind: "call", phase: "starting" })), throwThought: vi.fn(() => "r1") }));
vi.mock("../lib/native", async (real) => ({ ...(await real<object>()), petCall: hooks.petCall, onEvent: async (name: string, fn: (v: unknown) => void) => (hooks.events.set(name, fn), () => {}) }));
vi.mock("./captain", () => ({ throwThought: hooks.throwThought, AGENT_CHAT: "agent", onMainSaid: () => () => {} }));
vi.mock("./discord", () => ({ sayOf: (m: { reply?: string }) => m.reply ?? "" }));

import { createRoot } from "solid-js";
import { setState } from "../state/store";
import { listen, pressTalk, readBack, setMic, startTalk, talkerName } from "./petTalk";

const actions = () => hooks.petCall.mock.calls.map((c) => (c as unknown as [{ action: string }])[0].action);
const call = (over: object) => hooks.events.get("pet-call")!({ kind: "call", ...over });
createRoot(() => startTalk());

beforeEach(async () => {
  setState("settings", "pet", { on: true, size: 88, talk: false });
  await new Promise((r) => setTimeout(r));
  hooks.events.get("pet-call")!({ kind: "call", phase: "offline" });
  setState("settings", "pet", { on: true, size: 88, talk: true });
  await vi.waitFor(() => expect(actions().pop()).toBe("start"));
  hooks.petCall.mockClear();
  hooks.throwThought.mockClear();
});

it("listens for the pet's name by itself while the setting is on", async () => {
  setState("settings", "pet", "talk", false);
  await vi.waitFor(() => expect(actions()).toContain("stop"));
  hooks.petCall.mockClear();
  call({ phase: "offline" });
  await listen();
  await pressTalk();
  expect(actions()).toEqual([]);
  setState("settings", "pet", "talk", true);
  await vi.waitFor(() => expect(hooks.petCall).toHaveBeenCalledWith(expect.objectContaining({ action: "start", name: "온디" })));
});

it("comes back by itself after trouble, but not after the owner turned the microphone off", async () => {
  vi.useFakeTimers();
  try {
    call({ phase: "failed", error: "microphone" });
    await vi.advanceTimersByTimeAsync(5_100);
    expect(actions()).toEqual(["start"]);
    await setMic(false);
    call({ phase: "offline" });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(actions()).toEqual(["start", "stop"]);
    await pressTalk();
    expect(actions()).toEqual(["start", "stop", "start"]);
  } finally {
    vi.useRealTimers();
  }
});

it("a press calls it, and another press ends the talk", async () => {
  call({ phase: "ready", ready: true, awake: false });
  await pressTalk();
  call({ phase: "ready", ready: true, awake: true });
  await pressTalk();
  expect(hooks.petCall.mock.calls).toEqual([[{ action: "wake", approved: true }], [{ action: "wake", approved: false }]]);
});

it("answers to the name the owner gave it", async () => {
  expect(await talkerName("default", { default: "초코" })).toBe("초코");
  expect(await talkerName()).toBe("온디");
});

it("reads the app's answer to a long job aloud, and the job's end too", async () => {
  hooks.events.get("pet-call")!({ kind: "call", phase: "ready" });
  hooks.events.get("pet-call")!({ kind: "turn", id: "voice-1", text: "보고서 써 줘", recent: [] });
  await vi.waitFor(() => expect(hooks.throwThought).toHaveBeenCalled());
  setState("captain", [
    { id: "r1", at: 1, space: "work", from: "captain", reply: "써 볼게", routes: [{ kind: "new", taskId: "t1" }] },
    { id: "r2", at: 2, space: "work", from: "captain", reply: "다 썼어", after: "t1" },
    { id: "r3", at: 3, space: "work", from: "captain", reply: "딴 얘기" },
  ] as never);
  for (const id of ["r1", "r2", "r3"]) await readBack(id);
  expect(hooks.petCall.mock.calls).toEqual([
    [{ action: "say", id: "voice-1", question: "보고서 써 줘", said: "써 볼게" }],
    [{ action: "say", id: "voice-1", question: "보고서 써 줘", said: "다 썼어" }],
  ]);
});
