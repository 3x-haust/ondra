import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState, state } from "../state/store";
import type { Task } from "../state/types";
import { decide, landBranch, mergeTask, sweepLanded } from "./tasks";

const job = (over: Partial<Task> = {}): Task => ({
  id: "job", space: "home", topic: "Example", title: "Fix login",
  ask: "Fix the login redirect.", cwd: "/repo/.ondra/job", status: "done",
  priority: 2, weight: "light", accountId: "default", createdAt: 1, finishedAt: 5,
  now: "", plan: [], legs: [{ startedAt: 1 }], entries: [], shells: [], inbox: [],
  worktree: { state: "open", repo: "/repo", path: "/repo/.ondra/job", branch: "fix/login", base: "abc", sub: "" },
  ...over,
});

beforeEach(() => {
  setState(reconcile(freshState()));
  vi.spyOn(native, "spaceEnv").mockResolvedValue([]);
  vi.spyOn(native, "worktreeMerge").mockResolvedValue("main");
  vi.spyOn(native, "worktreeRemove").mockResolvedValue();
});
afterEach(() => vi.restoreAllMocks());

describe("mergeTask", () => {
  it("records when it merged and notes it in today's wording", async () => {
    setState("tasks", [job()]);
    const before = Date.now();
    expect(await mergeTask("job")).toBe(true);
    const t = state.tasks[0];
    expect(t.worktree?.state).toBe("merged");
    expect(t.mergedAt).toBeGreaterThanOrEqual(before);
    expect(t.finishedAt).toBe(5);
    expect(t.entries[t.entries.length - 1]).toMatchObject({ kind: "note", text: "main에 병합 · 워크트리 정리" });
  });

  it("finishes a task still running, with 병합 as its fallback summary", async () => {
    setState("tasks", [job({ status: "paused", finishedAt: undefined })]);
    expect(await mergeTask("job")).toBe(true);
    const t = state.tasks[0];
    expect(t.status).toBe("done");
    expect(t.finishedAt).toBe(t.mergedAt);
    expect(t.summary).toBe("main에 병합");
  });

  it("leaves mergedAt unset when the merge fails", async () => {
    vi.mocked(native.worktreeMerge).mockRejectedValue(new Error("CONFLICT (content)"));
    setState("tasks", [job()]);
    expect(await mergeTask("job")).toBe(false);
    expect(state.tasks[0].mergedAt).toBeUndefined();
    expect(state.tasks[0].worktree?.state).toBe("open");
  });
});

describe("worktree cleanup", () => {
  const empty = { isRepo: true, branch: "fix/login", files: [], patch: "" };

  it("removes an empty worktree only once when sweeps overlap", async () => {
    setState("tasks", [job()]);
    vi.spyOn(native, "gitChanges").mockResolvedValue(empty);
    await Promise.all([sweepLanded(), sweepLanded()]);
    expect(native.worktreeRemove).toHaveBeenCalledTimes(1);
    expect(state.tasks[0].worktree).toBeUndefined();
  });

  it("checks again when a new run finishes while the old branch check is pending", async () => {
    setState("tasks", [job()]);
    const changes = vi.spyOn(native, "gitChanges").mockResolvedValue({ ...empty, files: [{ path: "a", status: "M", add: 1, del: 0 }] });
    const landed = vi.spyOn(native, "worktreeLanded").mockResolvedValue(null);
    let next!: Promise<void>;
    landed.mockImplementationOnce(async () => {
      setState("tasks", 0, { status: "running", finishedAt: undefined });
      setState("tasks", 0, { status: "done", finishedAt: 6 });
      next = sweepLanded();
      return "main";
    });
    await sweepLanded();
    await next;
    expect(native.worktreeRemove).not.toHaveBeenCalled();
    expect(changes).toHaveBeenCalledTimes(2);
    expect(landed).toHaveBeenCalledTimes(2);
    expect(state.tasks[0].worktree?.state).toBe("open");
  });

  it("does not remove a replacement worktree with the old one's result", async () => {
    setState("tasks", [job()]);
    vi.spyOn(native, "gitChanges").mockResolvedValue(empty);
    const sweep = sweepLanded();
    setState("tasks", 0, "worktree", "path", "/repo/.ondra/next");
    await sweep;
    expect(native.worktreeRemove).not.toHaveBeenCalled();
    expect(state.tasks[0].worktree?.path).toBe("/repo/.ondra/next");
  });

  it("keeps the new worktree when the old removal finishes", async () => {
    setState("tasks", [job()]);
    vi.spyOn(native, "gitChanges").mockResolvedValue(empty);
    vi.mocked(native.worktreeRemove).mockImplementationOnce(async () => {
      setState("tasks", 0, "worktree", "path", "/repo/.ondra/next");
    });
    await sweepLanded();
    expect(state.tasks[0].worktree?.path).toBe("/repo/.ondra/next");
  });
});

describe("the merge question", () => {
  const changes = { isRepo: true, files: [{ path: "src/a.ts", add: 3, del: 1 }] } as never;
  beforeEach(() => {
    vi.spyOn(native, "gitChanges").mockResolvedValue(changes);
    vi.spyOn(native, "worktreeLanded").mockResolvedValue(null as never);
  });

  const ask = async () => {
    setState("settings", "autoMergeFixes", false);
    await landBranch("job", "fix");
  };

  it("nothing set is asked of a finished job that still holds changes: the job settles it, or the user says", async () => {
    setState("tasks", [job({ finishedAt: Date.now() })]);
    await sweepLanded();
    expect(state.decisions).toHaveLength(0);
  });

  it("when asked, has a PR recommended, then merge and discard", async () => {
    setState("tasks", [job({ finishedAt: Date.now() })]);
    await ask();
    const d = state.decisions.find((x) => x.taskId === "job");
    expect(d?.kind).toBe("merge");
    expect(d?.options.map((o) => o.id)).toEqual(["pr", "merge", "discard"]);
    expect(d?.options.filter((o) => o.primary).map((o) => o.id)).toEqual(["pr"]);
    await ask();
    expect(state.decisions.filter((x) => x.taskId === "job")).toHaveLength(1);
  });

  it("is not asked when the work went into a pull request", async () => {
    setState("tasks", [job({ finishedAt: Date.now(), entries: [{ id: "e", at: 1, kind: "text", text: "https://github.com/a/b/pull/7" } as never] })]);
    vi.spyOn(native, "ghPrState").mockResolvedValue("" as never);
    await sweepLanded();
    expect(state.decisions).toHaveLength(0);
  });

  it("merges or throws the work away on the answer", async () => {
    setState("tasks", [job({ finishedAt: Date.now() })]);
    await ask();
    await decide(state.decisions[0].id, "merge");
    expect(state.tasks[0].worktree?.state).toBe("merged");

    setState("tasks", [job({ finishedAt: Date.now() })]);
    setState("decisions", []);
    await ask();
    await decide(state.decisions[0].id, "discard");
    expect(state.tasks[0].worktree?.state).toBe("discarded");
  });
});
