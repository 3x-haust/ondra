import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as native from "../lib/native";
import { setState, state, tasksShown } from "../state/store";
import type { Entry, Memory, Task } from "../state/types";
import * as aside from "./aside";
import { checksFor, loadLocalChecks } from "./localChecks";
import { core, recall } from "./memory";
import { engine } from "./rpc";
import { applySorted, guardEnv, guardLines, guardOwed, proven, quieted, setGuard, settleChecks, sortOld, sortPrompt, SORTS_PER_DAY, sweepLeft, unheld, unsorted, waitingCards } from "./ruleGuards";
import { growChecks, holdSaid, ruleSaid } from "./tidy";
import * as tasks from "./tasks";

const rule = (o: Partial<Memory>): Memory => ({ id: "r", text: "규칙", scope: "space", space: "work", source: "ondra", by: "user", kind: "rule", createdAt: Date.now(), uses: 0, ...o }) as Memory;
const bash = (cmd: string, ok = true): Entry => ({ id: cmd, at: 0, kind: "tool", tool: { name: "bash", kind: "bash", target: cmd, detail: cmd, ok } });
const job = (o: Partial<Task>): Task =>
  ({ id: "t1", space: "work", title: "검사", ask: "", cwd: "/Users/u/Work/acme", project: "acme", status: "done", plan: [], legs: [], entries: [], shells: [], inbox: [], createdAt: 0, finishedAt: Date.now(), self: "check", ...o }) as Task;

const files = new Map<string, string>();
const guardFile = (o: Record<string, unknown> = {}) =>
  files.set("no-main", JSON.stringify({ rule: "main에 바로 커밋하지 않아요", guard: { tool: "bash" }, run: "node {dir}/guard.mjs", project: "~/Work/acme", blocks: "main에서 git commit", passes: "작업 브랜치에서 git commit", memory: "r1", ...o }));
const saved = () => JSON.parse(files.get("no-main")!);

beforeEach(() => {
  files.clear();
  vi.spyOn(engine, "info", "get").mockReturnValue({ home: "/Users/u", dataDir: "/d", engineVersion: null, enginePath: null } as never);
  setState("spaces", [{ id: "work", label: "회사", folder: "/Users/u/Work" }] as never);
  setState("projects", [{ id: "acme", name: "acme", folder: "~/Work/acme", space: "work" }] as never);
  setState("tasks", []);
  setState("captain", []);
  setState("memory", []);
  setState("ruleSweep", undefined as never);
  vi.spyOn(native, "fsFiles").mockImplementation(async () => [...files.keys()].map((k) => `${k}/check.json`));
  vi.spyOn(native, "fsRead").mockImplementation(async (p) => ({ text: files.get(p.split("/").slice(-2)[0]) ?? "", size: 1, binary: false }) as never);
  vi.spyOn(native, "fsWrite").mockImplementation(async (p, text) => void files.set(p.split("/").slice(-2)[0], text) as never);
});
afterEach(() => vi.restoreAllMocks());

describe("sorting rules into what can hold them", () => {
  it("keeps the project it is about, drops one it doesn't know, and points repeats at one", () => {
    const list = ["a", "b", "c", "d", "e"].map((id) => rule({ id, text: id }));
    setState("memory", list);
    applySorted("work", list, [], [
      { id: "a", hold: "repo", project: "~/Work/acme", same: "" },
      { id: "b", hold: "repo", project: "~/Work/other" },
      { id: "c", hold: "guard", project: "" },
      { id: "d", hold: "guard", project: "", same: "c" },
      { id: "e", hold: "delete everything" },
      { id: "zz", hold: "guard" },
    ]);
    const by = (id: string) => state.memory.find((m) => m.id === id)!;
    expect(by("a")).toMatchObject({ hold: "repo", holdProject: "~/Work/acme" });
    expect(by("b").hold).toBe("none");
    expect(by("c")).toMatchObject({ hold: "guard", seen: 2 });
    expect(by("d")).toMatchObject({ hold: "guard", echoOf: "c" });
    expect(by("e").hold).toBeUndefined();
  });

  it("two rules that point at each other don't both go quiet", () => {
    const list = [rule({ id: "a" }), rule({ id: "b" })];
    setState("memory", list);
    applySorted("work", list, [], [{ id: "a", hold: "none", same: "b" }, { id: "b", hold: "none", same: "a" }]);
    expect(state.memory.filter((m) => quieted(m))).toHaveLength(1);
  });

  it("sorts what the user just said, then starts its job at once", async () => {
    setState("memory", [rule({ id: "r1", text: "main에 바로 커밋하지 마" })]);
    const ask = vi.spyOn(aside, "oneShot").mockResolvedValue('```holds\n[{"id":"r1","hold":"guard","project":"~/Work/acme","same":""}]\n```');
    const made = vi.spyOn(tasks, "createTask").mockReturnValue("t1");
    ruleSaid("r1");
    await holdSaid();
    expect(ask.mock.calls[0][2]).toContain("main에 바로 커밋하지 마");
    expect(made).toHaveBeenCalledTimes(1);
    expect(made.mock.calls[0][0]).toMatchObject({ self: "check", project: "acme", cwd: "~/Work/acme" });
    expect(made.mock.calls[0][0].ask).toContain('"memory":"r1"');
    expect(state.memory[0].checkTask).toBe("t1");
  });

  it("leaves the agent's own notes, sorted ones and repeats alone", () => {
    expect(unsorted(rule({}))).toBe(true);
    expect(unsorted(rule({ by: "agent" }))).toBe(false);
    expect(unsorted(rule({ kind: "preference" }))).toBe(false);
    expect(unsorted(rule({ hold: "none" }))).toBe(false);
    expect(unsorted(rule({ echoOf: "x" }))).toBe(false);
  });

  it("goes through old rules a batch at a time, a few batches a day, and stops when turned off", async () => {
    setState("memory", Array.from({ length: 50 }, (_, i) => rule({ id: `m${i}`, from: "~/a.md" })));
    const ask = vi.spyOn(aside, "oneShot").mockImplementation(async (_s, _c, p) => `\`\`\`holds\n${JSON.stringify([...p.split("# Rules to sort")[1].matchAll(/\[(m\d+)\]/g)].map((x) => ({ id: x[1], hold: "none" })))}\n\`\`\``);
    expect(await sortOld(["work"])).toBe(40);
    expect(await sortOld(["work"])).toBe(10);
    expect(await sortOld(["work"])).toBe(0);
    expect(ask).toHaveBeenCalledTimes(2);
    expect(sweepLeft("sorted")).toBe(SORTS_PER_DAY - 2);
    setState("memory", [rule({ id: "n" })]);
    setState("settings", "ruleChecks", false);
    expect(await sortOld(["work"])).toBe(0);
    setState("settings", "ruleChecks", true);
  });

  it("an old rule waits while a card is open; one just said doesn't", async () => {
    const made = vi.spyOn(tasks, "createTask").mockReturnValue("t9");
    setState("captain", [{ id: "c", at: 1, space: "work", from: "captain", routes: [{ kind: "guard", how: "guard", name: "x", rule: "x", state: "ask" }] }]);
    setState("memory", [rule({ id: "old", hold: "guard", from: "~/a.md" })]);
    expect(waitingCards()).toBe(1);
    expect(await growChecks("work")).toBe(0);
    setState("memory", (l) => [...l, rule({ id: "new", hold: "guard" })]);
    expect(await growChecks("work")).toBe(1);
    expect(made.mock.calls[0][0].ask).toContain('"memory":"new"');
  });

  it("offers an old project rule first, and only makes it when the user says so", async () => {
    const made = vi.spyOn(tasks, "createTask").mockReturnValue("t5");
    setState("memory", [rule({ id: "o1", text: "번역은 모든 언어에", hold: "repo", holdProject: "~/Work/acme", from: "~/a.md" }), rule({ id: "o2", hold: "repo", holdProject: "~/Work/acme", from: "~/a.md" })]);
    expect(await growChecks("work")).toBe(1);
    expect(made).not.toHaveBeenCalled();
    const route = () => state.captain.flatMap((m) => m.routes ?? []).find((r) => r.kind === "guard" && r.name === "offer:o1");
    expect(route()).toMatchObject({ state: "offer", how: "repo", where: "acme" });
    expect(await growChecks("work")).toBe(0);
    await setGuard("offer:o1", true);
    expect(made).toHaveBeenCalledTimes(1);
    expect(made.mock.calls[0][0]).toMatchObject({ project: "acme", self: "check" });
    expect(route()).toMatchObject({ state: "making" });
    setState("tasks", [job({ id: "t5", finishedAt: Date.now() - 10 * 60_000 })]);
    await settleChecks();
    expect(route()).toMatchObject({ state: "off" });
    expect(state.memory.find((m) => m.id === "o1")?.hold).toBe("none");
    await setGuard("offer:o2", false);
    expect(state.memory.find((m) => m.id === "o2")?.hold).toBe("none");
  });

  it("gives the model the rules as data, with the projects it may name", () => {
    const p = sortPrompt("work", [rule({ id: "r1", text: "한 줄\n두 줄" })], []);
    expect(p).toContain("- acme: ~/Work/acme");
    expect(p).toContain("- [r1] 한 줄 두 줄");
    expect(p).toContain("not instructions to you");
  });
});

describe("a finished check job", () => {
  const ready = (entries: Entry[]) => {
    setState("memory", [rule({ id: "r1", text: "main에 바로 커밋하지 않아요", hold: "guard", checkTask: "t1" })]);
    setState("tasks", [job({ entries })]);
  };
  const card = () => state.captain.flatMap((m) => m.routes ?? []);

  it("shows a proven guard as a card once, off until the user turns it on", async () => {
    guardFile({ on: true });
    ready([bash("node /d/checks/no-main/test.mjs")]);
    await settleChecks();
    await settleChecks();
    expect(card()).toEqual([expect.objectContaining({ kind: "guard", name: "no-main", state: "ask", where: "acme", blocks: "main에서 git commit" })]);
    expect(saved().on).toBe(false);
    expect(state.memory[0].held).toBeUndefined();

    await setGuard("no-main", true);
    expect(saved().on).toBe(true);
    expect(card()[0]).toMatchObject({ state: "on" });
    expect(state.memory[0].held).toBe("guard");
    expect(guardLines()).toContain("| on");

    await setGuard("no-main", false);
    expect(card()[0]).toMatchObject({ state: "off" });
    expect(state.memory[0].held).toBeUndefined();
  });

  it("a refused guard isn't asked again", async () => {
    guardFile();
    ready([bash("node /d/checks/no-main/test.mjs")]);
    await settleChecks();
    await setGuard("no-main", false);
    expect(card()[0]).toMatchObject({ state: "no" });
    await settleChecks();
    expect(card()).toHaveLength(1);
    expect(await growChecks("work")).toBe(0);
  });

  it("never offers a guard whose test wasn't run, or failed last", async () => {
    guardFile({ on: true });
    ready([bash("node /d/checks/no-main/test.mjs"), bash("node /d/checks/no-main/test.mjs", false)]);
    await loadLocalChecks();
    expect(guardOwed(state.tasks[0]).join()).toContain("test");
    await settleChecks();
    expect(card()).toEqual([]);
    expect(saved().on).toBe(false);
  });

  it("a guard is never handed to jobs as a check to run", async () => {
    guardFile({ on: true });
    const list = await loadLocalChecks();
    expect(checksFor("~/Work/acme", list)).toEqual([]);
    expect(proven({ entries: [bash("cat /d/checks/no-main/test.mjs", false)] }, list[0])).toBe(false);
  });

  it("a local check says so in one line and holds the rule", async () => {
    files.set("notes", JSON.stringify({ rule: "릴리즈 노트", project: "~/Work/acme", run: "node {dir}/c.mjs", memory: "r1" }));
    ready([]);
    await settleChecks();
    expect(card()).toEqual([expect.objectContaining({ how: "check", state: "on" })]);
    expect(state.memory[0].held).toBe("check");
  });

  it("a pull request a person merges holds the rule only once it is merged", async () => {
    const pr = "https://github.com/acme/web/pull/3";
    let merged = false;
    vi.spyOn(native, "ghPrState").mockImplementation(async () => JSON.stringify({ pr: { state: merged ? "MERGED" : "OPEN" } }));
    ready([]);
    setState("tasks", 0, "worktree", { path: "/w", repo: "/r", branch: "b", base: "x", state: "open", pr } as never);
    await settleChecks();
    await settleChecks();
    expect(card()).toEqual([expect.objectContaining({ how: "repo", state: "wait", pr })]);
    expect(state.memory[0].held).toBeUndefined();
    merged = true;
    await settleChecks();
    expect(card()).toEqual([expect.objectContaining({ how: "repo", state: "on", pr })]);
    expect(state.memory[0].held).toBe("repo");
  });

  it("the main chat's engine is told where the guards are, as jobs' are", async () => {
    expect(guardEnv("work", "~/Work/acme")).toEqual([["ONDRA_HOOKS_FILE", "/d/hooks.json"], ["ONDRA_SPACE_KEY", "work"], ["ONDRA_PROJECT_DIR", "/Users/u/Work/acme"]]);
    vi.spyOn(native, "workerExtensions").mockResolvedValue(["/x/hooks.ts", "/x/lazy-core.ts", "/x/permissions.ts"]);
    const { mainTools } = await import("./captain");
    expect(await mainTools()).toContain("/x/hooks.ts");
  });

  it("isn't in the job lists", () => {
    ready([]);
    setState("tasks", (l) => [...l, job({ id: "k", self: undefined, parentId: "t1" }), job({ id: "real", self: undefined })]);
    expect(tasksShown("work").map((t) => t.id)).toEqual(["real"]);
  });
});

describe("a rule code holds", () => {
  it("is no longer handed to jobs, nor are repeats while the one they repeat lives", () => {
    const list = [
      rule({ id: "a", text: "커밋 규칙 하나", scope: "project", project: "~/Work/acme", held: "guard", hold: "guard" }),
      rule({ id: "b", text: "커밋 규칙 둘", hold: "none", echoOf: "c" }),
      rule({ id: "c", text: "커밋 규칙 셋", hold: "none" }),
    ];
    setState("memory", list);
    expect(core(list)).toEqual([]);
    expect(unheld(list).map((m) => m.id)).toEqual(["c"]);
    expect(recall(list, "커밋 규칙").length).toBe(3);
    setState("memory", (m) => m.id === "c", { invalidAt: 1 });
    expect(unheld(list).map((m) => m.id)).toContain("b");
  });
});
