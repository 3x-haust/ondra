import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { setState, state } from "../state/store";
import { testState } from "../state/testing";
import { mainStep, mainTools, throwThought } from "./captain";
import { markDead, startRpc } from "./rpc";

beforeEach(() => setState(reconcile(testState())));
afterEach(() => {
  markDead("captain:home");
  vi.restoreAllMocks();
});

describe("codemode in main", () => {
  it("is on next to the other tools when its extension is there, with the line that says what a script called", async () => {
    vi.spyOn(native, "workerExtensions").mockResolvedValue(["/extensions/lazy-core.ts", "/extensions/use.ts", "/extensions/codemode.ts"]);
    const args = await mainTools();
    expect(args).toContain("/extensions/codemode.ts");
    expect(args.slice(args.indexOf("--tools"), args.indexOf("--tools") + 2)).toEqual(["--tools", "+codemode"]);
    // an older copy of the extensions without it: as before
    vi.mocked(native.workerExtensions).mockResolvedValue(["/extensions/lazy-core.ts", "/extensions/use.ts"]);
    expect(await mainTools()).not.toContain("--tools");
  });

  it("shows a script running as one step", () => {
    expect(mainStep("codemode", { code: "…" }, false)).toBe("여러 단계 한 번에 하는 중");
    expect(mainStep("codemode", { code: "…" }, true)).toBe("여러 단계 한 번에 함");
  });

  /** main answering one message: `calls` are the tool events it sends before it answers */
  async function answer(calls: Record<string, unknown>[]) {
    const events = new Map<string, (payload: unknown) => void>();
    vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => {
      events.set(name, fn as (payload: unknown) => void);
      return () => void events.delete(name);
    });
    vi.spyOn(native, "agentSpawn").mockResolvedValue();
    vi.spyOn(native, "agentKill").mockImplementation(async (id) => events.get("agent:exit")?.({ id, code: 0 }));
    vi.spyOn(native, "workerExtensions").mockResolvedValue(["/extensions/lazy-core.ts", "/extensions/codemode.ts"]);
    vi.spyOn(native, "agentSend").mockImplementation(async (id, command) => {
      const emit = (ev: unknown) => events.get("agent:event")?.({ id, ev });
      emit({ id: command.id, type: "response", success: true, data: {} });
      if (command.type === "prompt") {
        for (const c of calls) emit(c);
        emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "다 봤어요." }] } });
        emit({ type: "agent_settled" });
      }
    });
    await startRpc();
    const reply = throwThought("파일 다 훑어 봐", "home");
    await vi.waitFor(() => expect(state.captain.find((m) => m.id === reply)?.pending).toBe(false));
    return vi.mocked(native.agentSend).mock.calls.filter(([, c]) => c.type === "steer");
  }
  const call = (id: string, toolName: string, parent?: string) => [
    { type: "tool_execution_start", toolCallId: id, toolName, args: { path: `/r/${id}` }, ...(parent ? { parentToolCallId: parent } : {}) },
    { type: "tool_execution_end", toolCallId: id, toolName, isError: false, ...(parent ? { parentToolCallId: parent } : {}) },
  ];

  it("counts a script as one call: its many reads don't make main wrap up", async () => {
    const nested = Array.from({ length: 30 }, (_, i) => call(`s/${i}`, "read", "s")).flat();
    const [start, end] = call("s", "codemode");
    expect(await answer([start, ...nested, end])).toHaveLength(0);
  });

  it("still tells main to wrap up after that many calls of its own", async () => {
    expect(await answer(Array.from({ length: 30 }, (_, i) => call(`c${i}`, "read")).flat())).toHaveLength(1);
  });
});
