import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../state/types";

const native = vi.hoisted(() => ({
  latest: "0.29.1" as string | null,
  prepared: [] as string[],
  installed: [] as string[],
  checks: 0,
  fetches: true,
}));

vi.mock("../lib/native", () => ({
  checkForUpdate: async () => {
    native.checks++;
    return native.latest ? { version: native.latest } : null;
  },
  prepareUpdate: async () => {
    native.prepared.push(native.latest!);
    return native.fetches;
  },
  installUpdate: async () => {
    native.installed.push(native.latest!);
  },
  onUpdateProgress: () => Promise.resolve(() => {}),
}));

describe("updates go to the newest release", () => {
  beforeEach(() => {
    native.latest = "0.29.1";
    native.prepared = [];
    native.installed = [];
    native.fetches = true;
  });

  it("a package that is ready installs at once, without asking GitHub again first", async () => {
    const u = await import("./update");
    await u.checkUpdate(true);
    expect(u.available()).toBe("0.29.1");
    expect(u.updateReady()).toBe("0.29.1");
    const checks = native.checks;
    await u.installNow();
    expect(native.checks).toBe(checks);
    expect(native.installed).toHaveLength(1);
  });

  it("with nothing ready yet, installing looks for the newest release first", async () => {
    vi.resetModules();
    native.fetches = false;
    const u = await import("./update");
    await u.checkUpdate(true);
    expect(u.updateReady()).toBe(null);
    native.latest = "0.30.0";
    await u.installNow();
    expect(u.available()).toBe("0.30.0");
    expect(native.installed).toEqual(["0.30.0"]);
    native.fetches = true;
  });

  it("a newer release found later is fetched, not left at the older one", async () => {
    vi.resetModules();
    const u = await import("./update");
    await u.checkUpdate(true);
    native.latest = "0.30.0";
    await u.checkUpdate(true);
    expect(u.available()).toBe("0.30.0");
    expect(u.updateReady()).toBe("0.30.0");
    expect(native.prepared).toEqual(["0.29.1", "0.30.0"]);
  });
});

describe("a restart waits for the jobs at work", () => {
  const jobs = (...status: Task["status"][]) =>
    status.map((s, i) => ({ id: `j${i}`, space: "home", topic: "x", title: "x", ask: "x", cwd: "/", status: s, priority: 2, weight: "light", accountId: "default", createdAt: 1, now: "", plan: [], legs: [], entries: [], shells: [], inbox: [] }) as Task);

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    native.latest = "0.31.0";
    native.prepared = [];
    native.installed = [];
  });
  afterEach(() => vi.useRealTimers());

  async function load() {
    const store = await import("../state/store");
    const ui = await import("../state/ui");
    const u = await import("./update");
    store.setState("settings", "language", "ko");
    return { setState: store.setState, ui, u };
  }

  it("with a job running, the notice restarts once it has ended, not now", async () => {
    const { setState, ui, u } = await load();
    setState("tasks", jobs("running"));
    await u.checkUpdate(true);
    const notice = ui.toasts().find((x) => x.action)!;
    expect(notice.action!.label).toBe("작업 끝나면 다시 시작");

    notice.action!.run();
    expect(u.restartQueued()).toBe(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(native.installed).toEqual([]);

    setState("tasks", 0, "status", "done");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(native.installed).toEqual(["0.31.0"]);
    expect(u.restartQueued()).toBe(false);
  });

  it("restarts right away when nothing runs; a job waiting for the user doesn't count", async () => {
    const { setState, ui, u } = await load();
    setState("tasks", jobs("waiting", "paused", "done"));
    await u.checkUpdate(true);
    const notice = ui.toasts().find((x) => x.action)!;
    expect(notice.action!.label).toBe("다시 시작");

    notice.action!.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(native.installed).toEqual(["0.31.0"]);
  });

  it("a job's closing words and the files they carry go out before the restart", async () => {
    const { setState, u } = await load();
    const busy = await import("./busy");
    setState("tasks", jobs("running"));
    await u.checkUpdate(true);
    u.restartWhenIdle();

    setState("captain", [{ id: "c1", at: 1, space: "home", from: "captain", pending: true, after: "j0" }]);
    setState("tasks", 0, "status", "done");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(native.installed).toEqual([]);

    setState("captain", 0, "pending", false);
    await vi.advanceTimersByTimeAsync(2_000);
    busy.fileLeaving();
    await vi.advanceTimersByTimeAsync(4_000);
    busy.fileLeaving();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(native.installed).toEqual([]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(native.installed).toEqual(["0.31.0"]);
  });

  it("a message on its way to a messenger holds the restart, even one that fails", async () => {
    const { u } = await load();
    const busy = await import("./busy");
    await u.checkUpdate(true);
    let fail!: (e: Error) => void;
    const sending = busy.holdRestart(new Promise((_, no) => (fail = no))).catch(() => {});
    u.restartWhenIdle();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(native.installed).toEqual([]);
    fail(new Error("offline"));
    await sending;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(native.installed).toEqual(["0.31.0"]);
  });

  it("a queued restart can still go now", async () => {
    const { setState, u } = await load();
    setState("tasks", jobs("running"));
    await u.checkUpdate(true);
    u.restartWhenIdle();
    expect(u.restartQueued()).toBe(true);

    await u.installNow();
    expect(native.installed).toEqual(["0.31.0"]);
    expect(u.restartQueued()).toBe(false);
    setState("tasks", 0, "status", "done");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(native.installed).toEqual(["0.31.0"]);
  });
});
