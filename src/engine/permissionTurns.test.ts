import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { setState, state, taskById } from "../state/store";
import { testState } from "../state/testing";
import type { Task } from "../state/types";
import { startRpc } from "./rpc";
import { askMerge, pauseTask, setTaskPermission, startTask } from "./tasks";

const job = (over: Partial<Task> = {}): Task => ({
  id: "job", space: "home", topic: "Orbit", title: "Convert files", ask: "Build it.", cwd: "/workspace/orbit", status: "queued",
  priority: 2, weight: "light", accountId: "default", createdAt: 1, permission: "full",
  now: "", plan: [], legs: [{ startedAt: 1 }], entries: [], shells: [], inbox: [], isolate: false, answer: true, ...over,
});
const prompts = () => vi.mocked(native.agentSend).mock.calls.filter(([, c]) => c.type === "prompt").map(([, c]) => String(c.message));
let refuse: string[] = [];

beforeEach(async () => {
  refuse = [];
  setState(reconcile(testState()));
  const events = new Map<string, (payload: unknown) => void>();
  vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => {
    events.set(name, fn as (payload: unknown) => void);
    return () => { events.delete(name); };
  });
  vi.spyOn(native, "agentSpawn").mockResolvedValue();
  vi.spyOn(native, "agentSend").mockImplementation(async (id, command) => {
    const no = refuse.some((r) => String(command.message ?? "").endsWith(r));
    const ev = { id: command.id, type: "response", success: !no, ...(no ? { error: "no" } : { data: command.type === "clear_queue" ? { steering: [], followUp: [] } : {} }) };
    setTimeout(() => events.get("agent:event")?.({ id, ev }));
  });
  await startRpc();
  setState("tasks", [job()]);
});
afterEach(() => {
  for (const t of state.tasks) pauseTask(t.id);
  vi.restoreAllMocks();
});

it("a permission changed while the job is starting reaches the engine before the first request", async () => {
  vi.mocked(native.agentSpawn).mockImplementation(async () => setTaskPermission("job", "ask"));
  await startTask("job");
  await vi.waitFor(() => expect(prompts().length).toBeGreaterThan(1));
  expect(prompts()[0]).toBe("/ondra-permission ask");
});

it("shows what the engine really holds after changes in a row are refused", async () => {
  await startTask("job");
  await vi.waitFor(() => expect(prompts()).toHaveLength(1));
  refuse = ["auto", "ask"];
  await Promise.all([setTaskPermission("job", "auto"), setTaskPermission("job", "ask")]);
  expect(taskById("job")!.permission).toBe("full");
  refuse = ["ask"];
  await Promise.all([setTaskPermission("job", "auto"), setTaskPermission("job", "ask")]);
  expect(taskById("job")!.permission).toBe("auto");
});

it("does not ask to merge a job that went back to work while git was being read", async () => {
  setState("tasks", [job({ status: "done", worktree: { state: "open", path: "/w", repo: "/r", branch: "b", base: "main" } as Task["worktree"] })]);
  vi.spyOn(native, "gitChanges").mockResolvedValue({ isRepo: true, branch: "main", files: [{ path: "a" }] } as never);
  vi.spyOn(native, "gitOnGithub").mockImplementation(async () => (setState("tasks", 0, "status", "running"), true));
  await askMerge("job");
  expect(state.decisions).toHaveLength(0);
  setState("tasks", 0, "status", "done");
  vi.mocked(native.gitOnGithub).mockResolvedValue(true);
  await askMerge("job");
  expect(state.decisions).toHaveLength(1);
});
