import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { setState, state } from "../state/store";
import { testState } from "../state/testing";
import { retryMain, stopMain, thoughtOf, throwThought } from "./captain";
import { markDead, startRpc } from "./rpc";

let fire: (name: string, payload: unknown) => void;
const emit = (ev: unknown) => fire("agent:event", { id: "captain:home", ev });
const prompts = () => vi.mocked(native.agentSend).mock.calls.map(([, c]) => c).filter((c) => c.type === "prompt").map((c) => String(c.message));
const reply = () => state.captain.filter((m) => m.from === "captain").slice(-1)[0];
const say = (text: string) => emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
const end = (text: string, error?: string) => {
  emit({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text }], ...(error ? { stopReason: "error", errorMessage: error } : { stopReason: "stop" }) } });
};
const answer = (text: string) => `\`\`\`route\n${JSON.stringify({ reply: "", routes: [{ kind: "answer", text }] })}\n\`\`\``;

beforeEach(async () => {
  setState(reconcile(testState()));
  const events = new Map<string, (payload: unknown) => void>();
  fire = (name, payload) => events.get(name)?.(payload);
  vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => {
    events.set(name, fn as (payload: unknown) => void);
    return () => void events.delete(name);
  });
  vi.spyOn(native, "agentSpawn").mockResolvedValue();
  vi.spyOn(native, "agentKill").mockImplementation(async (id) => fire("agent:exit", { id, code: 0 }));
  vi.spyOn(native, "workerExtensions").mockResolvedValue([]);
  vi.spyOn(native, "workerSkills").mockResolvedValue([]);
  vi.spyOn(native, "globalSkills").mockResolvedValue([]);
  vi.spyOn(native, "agentSend").mockImplementation(async (id, command) => {
    fire("agent:event", { id, ev: { type: "response", id: command.id, success: true, data: {} } });
    if (command.type === "abort") fire("agent:event", { id, ev: { type: "agent_settled" } });
  });
  await startRpc();
});
afterEach(async () => {
  await stopMain("home");
  markDead("captain:home");
  vi.restoreAllMocks();
});

async function broken() {
  throwThought("보고서 정리해줘", "home");
  await vi.waitFor(() => expect(prompts()).toHaveLength(1));
  emit({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "폴더부터 볼게요" } });
  emit({ type: "tool_execution_start", toolName: "jobs_search", toolCallId: "a", args: { query: "보고서" } });
  emit({ type: "tool_execution_end", toolName: "jobs_search", toolCallId: "a" });
  say("절반까지 정리했어요");
  end("절반까지 정리했어요", "Internal server error");
  emit({ type: "agent_settled" });
  await vi.waitFor(() => expect(reply().pending).toBe(false));
}

describe("retrying a main chat answer that broke off", () => {
  it("keeps what was done on screen", async () => {
    await broken();
    expect(reply().error).toContain("Internal server error");
    expect(reply().partial).toBe("절반까지 정리했어요");
    expect(reply().steps).toHaveLength(1);
    expect(thoughtOf("home", reply().id)).toContain("폴더부터 볼게요");
  });

  it("carries on in the same message and session", async () => {
    await broken();
    const id = reply().id;
    const ids = state.captain.map((m) => m.id);
    expect(await retryMain(id)).toBe(true);
    expect(reply()).toMatchObject({ id, pending: true, partial: "절반까지 정리했어요" });
    await vi.waitFor(() => expect(prompts()).toHaveLength(2));
    expect(prompts()[1]).toContain("Carry on from where you stopped");
    expect(prompts()[1]).toContain("«보고서 정리해줘»");
    expect(reply().steps).toHaveLength(1);
    expect(thoughtOf("home", id)).toContain("폴더부터 볼게요");
    end(answer("다 정리했어요"));
    emit({ type: "agent_settled" });
    await vi.waitFor(() => expect(reply().pending).toBe(false));
    expect(state.captain.map((m) => m.id)).toEqual(ids);
    expect(reply().error).toBeUndefined();
    expect(reply().partial).toBeUndefined();
    expect(reply().routes?.[0]).toMatchObject({ kind: "answer", text: "다 정리했어요" });
  });

  it("lets an error the engine got over by itself pass", async () => {
    throwThought("안녕", "home");
    await vi.waitFor(() => expect(prompts()).toHaveLength(1));
    end("", "overloaded");
    end("반가워요");
    emit({ type: "agent_settled" });
    await vi.waitFor(() => expect(reply().pending).toBe(false));
    expect(reply().error).toBeUndefined();
    expect(await retryMain(reply().id)).toBe(false);
  });
});
