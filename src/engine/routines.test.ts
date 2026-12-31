import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState, state, taskById } from "../state/store";
import type { Routine } from "../state/types";
import { applyRoutes, nowLine } from "./captain";
import { CAPTAIN_SYSTEM } from "./prompts";
import { eventText, newEvents, parseEvents } from "./routineEvents";
import { addRoutine, ALARM_LATE, idleRun, NOTHING, pollRoutine, quietRun, ringAlarm, routineById, routineLine, runRoutine, runMessage, saidNothing, saveRoutine, settleRun, SNOOZE_MIN, snoozeAlarm, tickRoutines } from "./routines";
import { dayTime, describeWhen, nextRun, parseWhen } from "./routineTime";
import { agentOf, archiveTask, lineDown, markLimited } from "./tasks";
import { refreshLimits } from "../state/limits";
import { markDead } from "./rpc";

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe("when a routine runs", () => {
  it("finds the next daily time, on chosen weekdays only", () => {
    const thu = at(2026, 11, 12, 10);
    expect(nextRun({ kind: "daily", time: "09:00" }, thu)).toBe(at(2026, 11, 13, 9));
    expect(nextRun({ kind: "daily", time: "18:30" }, thu)).toBe(at(2026, 11, 12, 18, 30));
    expect(nextRun({ kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] }, at(2026, 11, 13, 9))).toBe(at(2026, 11, 16, 9));
    expect(nextRun({ kind: "daily", time: "bad" }, thu)).toBeUndefined();
  });

  it("repeats every n minutes (not under 15), once only in the future, never for events", () => {
    expect(nextRun({ kind: "every", minutes: 5 }, 0)).toBe(15 * 60_000);
    expect(nextRun({ kind: "once", at: 100 }, 50)).toBe(100);
    expect(nextRun({ kind: "once", at: 100 }, 150)).toBeUndefined();
    expect(nextRun({ kind: "event", event: "issue" }, 0)).toBeUndefined();
  });

  it("reads like the user would say it", () => {
    expect(describeWhen({ kind: "daily", time: "09:00" })).toBe("매일 09:00");
    expect(describeWhen({ kind: "daily", time: "09:00", days: [5, 1, 2, 3, 4] })).toBe("평일 09:00");
    expect(describeWhen({ kind: "daily", time: "18:30", days: [1, 3] })).toBe("월·수 18:30");
    expect(describeWhen({ kind: "every", minutes: 120 })).toBe("2시간마다");
    expect(describeWhen({ kind: "event", event: "ci" })).toBe("기본 브랜치 CI가 실패하면");
  });

  it("takes main's loose JSON and drops what can't be right", () => {
    expect(parseWhen({ kind: "daily", time: "9:00", days: [1, 1, 9, 2] })).toEqual({ kind: "daily", time: "09:00", days: [1, 2] });
    expect(parseWhen({ kind: "every", hours: 2 })).toEqual({ kind: "every", minutes: 120 });
    expect(parseWhen({ kind: "event", event: "review", filter: " repo:x " })).toEqual({ kind: "event", event: "review", filter: "repo:x" });
    expect(parseWhen({ kind: "event", event: "push" })).toBeUndefined();
    expect(parseWhen({ kind: "once", at: "2000-01-01T00:00" })).toBeUndefined();
    expect(parseWhen("tomorrow")).toBeUndefined();
  });
});

describe("GitHub events", () => {
  it("reads each kind gh prints", () => {
    expect(parseEvents("issue", JSON.stringify([{ number: 3, title: "B", url: "u3", createdAt: "2026-11-13T02:00:00Z", author: { login: "kim" } }, { number: 2, title: "A", createdAt: "2026-11-13T01:00:00Z" }])).map((e) => e.id)).toEqual(["issue#2", "issue#3"]);
    expect(parseEvents("pr", JSON.stringify([{ number: 1, title: "draft", isDraft: true }]))).toEqual([]);
    const comments = parseEvents("comment", JSON.stringify([{ number: 9, title: "Fix", me: "me", comments: [{ id: "c1", author: { login: "kim" }, body: "nit", createdAt: "2026-11-13T01:00:00Z" }, { id: "c2", author: { login: "me" }, body: "thanks" }], reviews: [{ id: "r1", author: { login: "lee" }, state: "APPROVED", submittedAt: "2026-11-13T02:00:00Z" }] }]));
    expect(comments.map((e) => [e.id, e.body])).toEqual([["comment:c1", "nit"], ["comment:r1", "APPROVED"]]);
    expect(parseEvents("ci", JSON.stringify([{ databaseId: 5, conclusion: "failure", workflowName: "test" }, { databaseId: 6, conclusion: "success" }, { databaseId: 7, conclusion: "" }])).map((e) => e.id)).toEqual(["run:5"]);
    expect(parseEvents("release", "not json")).toEqual([]);
  });

  it("fires only for what came after it started looking, once each", () => {
    const items = parseEvents("issue", JSON.stringify([{ number: 1, title: "old", createdAt: "2026-11-13T00:00:00Z" }]));
    const first = newEvents({ when: { kind: "event", event: "issue" } }, items, Date.parse("2026-11-13T01:00:00Z"));
    expect(first.fresh).toEqual([]);
    const more = parseEvents("issue", JSON.stringify([{ number: 1, title: "old", createdAt: "2026-11-13T00:00:00Z" }, { number: 2, title: "new", createdAt: "2026-11-13T02:00:00Z" }]));
    const next = newEvents({ when: { kind: "event", event: "issue" }, seen: first.seen, since: first.since }, more, Date.parse("2026-11-13T03:00:00Z"));
    expect(next.fresh.map((e) => e.id)).toEqual(["issue#2"]);
    expect(newEvents({ when: { kind: "event", event: "issue" }, seen: next.seen, since: next.since }, more, Date.now()).fresh).toEqual([]);
    expect(eventText(next.fresh)).toContain("#2 new");
  });
});

describe("routine runs", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("projects", [{ id: "p-app", space: "home", name: "app", folder: "/repo/app" }] as never);
    vi.spyOn(native, "agentSend").mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    for (const t of state.tasks) markDead(agentOf(t.id));
    vi.restoreAllMocks();
  });
  const make = (over: Partial<Routine> = {}) => {
    const id = addRoutine({ space: "home", title: "PR 정리", prompt: "열린 PR 정리", when: { kind: "every", minutes: 60 }, mode: "fresh", project: "p-app", ...over });
    return routineById(id)!;
  };

  it("starts a job that says which routine and run it is, and marks it", () => {
    const r = make();
    const id = runRoutine(r.id, { manual: true })!;
    const t = taskById(id)!;
    expect(t.routine).toBe(r.id);
    expect(t.project).toBe("p-app");
    expect(t.ask).toContain("루틴 «PR 정리»");
    expect(t.ask).toContain("열린 PR 정리");
    expect(t.ask).toContain(NOTHING);
    expect(routineById(r.id)).toMatchObject({ runs: 1, lastTask: id, lastStatus: "running" });
  });

  it("fresh: the next run follows the last on its line, but waits while it still runs", () => {
    const r = make();
    const first = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === first, { status: "running" });
    expect(runRoutine(r.id)).toBeUndefined();
    expect(routineById(r.id)!.lastStatus).toBe("skipped");
    setState("tasks", (x) => x.id === first, { status: "done" });
    const second = runRoutine(r.id)!;
    expect(taskById(second)!.follows).toBe(first);
  });

  it("runs the webhook in the selected repository rather than the space home", () => {
    const r = make({ when: { kind: "webhook", name: "inbox" }, agent: { channel: "123" } });
    const id = runRoutine(r.id, { webhook: "a".repeat(64), happened: "issue" })!;
    expect(taskById(id)?.cwd).toBe("/repo/app");
  });

  it("retries a failed webhook only if the engine never accepted the request", () => {
    const r = make({ when: { kind: "webhook", name: "inbox" }, agent: { channel: "123" } });
    const event = { webhook: "a".repeat(64), happened: "issue" };
    const first = runRoutine(r.id, event)!;
    setState("tasks", (x) => x.id === first, { status: "failed", legs: [{ startedAt: 123 }] });
    settleRun(taskById(first)!);
    saveRoutine(r.id, { enabled: true });
    const second = runRoutine(r.id, event)!;
    expect(second).not.toBe(first);
    setState("tasks", (x) => x.id === second, { status: "failed", webhookAcceptedAt: 567 });
    expect(runRoutine(r.id, event)).toBe(second);
  });

  it("only runs an enabled webhook on delivery, without inheriting another job", async () => {
    const r = make({ when: { kind: "webhook", name: "inbox" }, agent: { channel: "123" }, enabled: false });
    const delivery = { webhook: "a".repeat(64), happened: "github issues #1" };
    expect(runRoutine(r.id, delivery)).toBeUndefined();
    saveRoutine(r.id, { enabled: true });
    await tickRoutines();
    expect(runRoutine(r.id, { manual: true })).toBeUndefined();
    const first = runRoutine(r.id, delivery)!;
    expect(taskById(first)).toMatchObject({ webhook: delivery.webhook, agent: { channel: "123" }, status: "queued" });
    expect(taskById(first)!.ask).toContain("job_thread");
    const next = { ...delivery, webhook: "b".repeat(64) };
    expect(runRoutine(r.id, next)).toBeUndefined();
    setState("tasks", (x) => x.id === first, { status: "done" });
    expect(runRoutine(r.id, delivery)).toBe(first);
    const second = runRoutine(r.id, next)!;
    expect(taskById(second)!.follows).toBeUndefined();
    expect(routineById(r.id)!.runs).toBe(2);
  });

  it("continue: the next run goes on in the last run's conversation", () => {
    const r = make({ mode: "continue" });
    const first = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === first, { status: "done" });
    const second = runRoutine(r.id)!;
    expect(taskById(second)!.follows).toBe(first);
    expect(taskById(second)!.routine).toBe(r.id);
  });

  it("starts what is due once, even after a long sleep, and sets the next time from now", async () => {
    const r = make();
    saveRoutine(r.id, { nextAt: Date.now() - 3 * 86_400_000 });
    await tickRoutines(Date.now());
    const after = routineById(r.id)!;
    expect(after.runs).toBe(1);
    expect(after.nextAt!).toBeGreaterThan(Date.now());
    expect(taskById(after.lastTask!)!.ask).toContain("기기가 잠들어 있었어요");
    await tickRoutines(Date.now());
    expect(routineById(r.id)!.runs).toBe(1);
  });

  it("a draft or a switched-off routine doesn't run by itself", async () => {
    const d = make({ draft: true });
    const off = make();
    saveRoutine(d.id, { nextAt: 0 });
    saveRoutine(off.id, { enabled: false, nextAt: 0 } as never);
    await tickRoutines(Date.now());
    expect(routineById(d.id)!.runs + routineById(off.id)!.runs).toBe(0);
  });

  it("a failed run turns the routine off, so failed runs don't pile up", async () => {
    const r = make();
    const first = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === first, { status: "failed", error: "로그인이 필요해요 · 설정 › 계정" });
    settleRun(taskById(first)!);
    expect(routineById(r.id)).toMatchObject({ enabled: false, lastStatus: "failed", lastError: "로그인이 필요해요 · 설정 › 계정" });
    expect(routineLine(routineById(r.id)!)).toContain("실패해서 멈췄어요");
    saveRoutine(r.id, { nextAt: 0 });
    await tickRoutines(Date.now());
    expect(routineById(r.id)!.runs).toBe(1);
    saveRoutine(r.id, { enabled: true });
    saveRoutine(r.id, { nextAt: 0 });
    await tickRoutines(Date.now());
    expect(routineById(r.id)!.runs).toBe(2);
  });

  it("archiving a routine's line puts every run away, and one row stands for it in the archive", () => {
    const r = make();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = runRoutine(r.id, { manual: true })!;
      setState("tasks", (x) => x.id === id, { status: "done" });
      ids.push(id);
    }
    expect(lineDown(ids[0])).toEqual(ids);
    archiveTask(ids[0], true, { quiet: true });
    expect(ids.map((id) => taskById(id)!.archived)).toEqual([true, true, true]);
    archiveTask(ids[0], false);
    expect(ids.map((id) => taskById(id)!.archived)).toEqual([false, false, false]);
  });

  it("a run with nothing to report is put away quietly", () => {
    const r = make();
    const id = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === id, { status: "done", summary: `${NOTHING} 새 PR 없음` });
    const t = taskById(id)!;
    expect(saidNothing(t)).toBe(true);
    expect(quietRun(t)).toBe(true);
    settleRun(t);
    expect(taskById(id)!.archived).toBe(true);
    expect(routineById(r.id)!.lastStatus).toBe("nothing");
  });

  it("a run that said NOTHING in its last message, with a plain done summary, is put away too", () => {
    const r = make();
    const id = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === id, {
      status: "done",
      summary: "꺼진 루틴이라 아무것도 안 했어요",
      entries: [{ id: "e1", at: 1, kind: "text", text: `${NOTHING} 꺼진 루틴\n\n\`\`\`blocks\n{"type":"done","summary":"꺼진 루틴이라 아무것도 안 했어요"}\n\`\`\`` }],
    });
    const t = taskById(id)!;
    expect(saidNothing(t)).toBe(true);
    expect(quietRun(t)).toBe(true);
    settleRun(t);
    expect(taskById(id)!.archived).toBe(true);
  });

  it("a finished run with nothing to do is idle; one that did something, or still runs, isn't", () => {
    const r = make({ quiet: false });
    const idle = runRoutine(r.id, { manual: true })!;
    setState("tasks", (x) => x.id === idle, { status: "done", summary: `${NOTHING} 새 릴리즈 없음` });
    const did = runRoutine(r.id)!;
    setState("tasks", (x) => x.id === did, { status: "done", summary: "모바일을 0.97.0에 맞췄어요" });
    expect(idleRun(taskById(idle)!)).toBe(true);
    expect(idleRun(taskById(did)!)).toBe(false);
    expect(idleRun({ ...taskById(idle)!, status: "running" })).toBe(false);
    expect(idleRun({ ...taskById(did)!, routine: undefined, summary: `${NOTHING} x` })).toBe(false);
  });

  it("an event routine looks at the repo and runs for what is new", async () => {
    const r = make({ when: { kind: "event", event: "issue" } });
    const spy = vi.spyOn(native, "ghWatch").mockResolvedValueOnce("[]").mockResolvedValueOnce(JSON.stringify([{ number: 7, title: "로그인 버그", createdAt: new Date(Date.now() + 1000).toISOString(), url: "https://x/7" }]));
    vi.spyOn(native, "spaceEnv").mockResolvedValue([]);
    await pollRoutine(routineById(r.id)!);
    expect(routineById(r.id)!.runs).toBe(0);
    await pollRoutine(routineById(r.id)!);
    expect(spy).toHaveBeenCalledWith("/repo/app", "issue", "", []);
    const t = taskById(routineById(r.id)!.lastTask!)!;
    expect(t.ask).toContain("#7 로그인 버그");
  });

  it("an event routine asks GitHub once a minute, as its line says", async () => {
    const r = make({ when: { kind: "event", event: "pr" } });
    expect(routineLine(routineById(r.id)!)).toBe("1분마다 확인해요");
    const spy = vi.spyOn(native, "ghWatch").mockResolvedValue("[]");
    vi.spyOn(native, "spaceEnv").mockResolvedValue([]);
    const at = Date.now() + 10 * 60_000;
    await tickRoutines(at);
    await tickRoutines(at + 30_000);
    await tickRoutines(at + 58_000);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("one the user asked for plainly is saved and on at once; main's card can still change or drop it", async () => {
    const out = await applyRoutes("home", [{ kind: "routine", title: "아침 정리", task: "어제 머지된 PR 요약", when: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] }, project: "app" }], "평일 9시마다 어제 머지된 PR 요약해줘");
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r).toMatchObject({ draft: false, enabled: true, project: "p-app" });
    expect(r.nextAt).toBeGreaterThan(Date.now());
  });

  it("one already there is switched off, on or dropped by its id, never by a job; another space's is out of reach", async () => {
    const out = await applyRoutes("home", [{ kind: "routine", title: "카톡 대신 답", task: "답장", when: { kind: "every", minutes: 15 } }], "15분마다 답장해줘");
    const id = (out[0] as { routineId: string }).routineId;
    expect(await applyRoutes("home", [{ kind: "routine", id, on: false }], "그거 꺼줘")).toEqual([{ kind: "routine", routineId: id }]);
    expect(routineById(id)).toMatchObject({ enabled: false });
    await applyRoutes("home", [{ kind: "routine", id, on: true }], "다시 켜");
    expect(routineById(id)).toMatchObject({ enabled: true });
    expect(state.tasks.some((t) => t.title.includes("끄기"))).toBe(false);
    const far = await applyRoutes("other", [{ kind: "routine", id, on: false }], "꺼");
    expect(far[0].kind).toBe("answer");
    expect(routineById(id)).toMatchObject({ enabled: true });
    await applyRoutes("home", [{ kind: "routine", id, drop: true }], "아예 지워");
    expect(routineById(id)).toBeUndefined();
    expect(CAPTAIN_SYSTEM).toContain('"on":false');
  });

  it("one main only offers (it judged the user should look first) is a card that runs once saved", async () => {
    const out = await applyRoutes("home", [{ kind: "routine", draft: true, title: "아침 정리", task: "어제 머지된 PR 요약", when: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] }, project: "app" }], "아침마다 PR 정리하는 거 귀찮네");
    expect(out[0].kind).toBe("routine");
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r).toMatchObject({ draft: true, enabled: false, project: "p-app", mode: "continue", quiet: true });
    expect(runRoutine(r.id)).toBeUndefined();
    saveRoutine(r.id, { draft: false });
    expect(routineById(r.id)).toMatchObject({ draft: false, enabled: true });
    expect(routineById(r.id)!.nextAt).toBeGreaterThan(Date.now());
    expect(CAPTAIN_SYSTEM).toContain('"routine"');
    expect(CAPTAIN_SYSTEM).toContain('"draft": true');
  });

  it("waits while its account is out of room, and runs once when the limit lifts", async () => {
    setState("accounts", [{ id: "lim", label: "lim", space: "home", providers: ["anthropic"], model: "", badModels: [], stats: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] as never);
    setState("accountPick", {});
    const timed = make();
    const event = make({ when: { kind: "event", event: "pr" } });
    saveRoutine(timed.id, { nextAt: Date.now() - 60_000 });
    const watch = vi.spyOn(native, "ghWatch").mockResolvedValue("[]");
    vi.spyOn(native, "spaceEnv").mockResolvedValue([]);
    const resets = Date.now() + 2 * 3_600_000;
    const windows = vi.spyOn(native, "accountLimits").mockResolvedValue([{ provider: "anthropic", window: 300, used: 100, resetsAt: resets }]);
    await refreshLimits("lim", true);
    markLimited("lim");

    await tickRoutines(Date.now());
    expect(routineById(timed.id)!.runs).toBe(0);
    expect(watch).not.toHaveBeenCalled();
    expect(routineLine(routineById(timed.id)!)).toBe(`사용 한도 · ${dayTime(resets)}에 다시 돌아요`);
    expect(runRoutine(event.id, { manual: true })).toBeDefined();

    windows.mockResolvedValue([{ provider: "anthropic", window: 300, used: 2, resetsAt: Date.now() + 5 * 3_600_000 }]);
    await refreshLimits("lim", true);
    markLimited("lim", 0);
    await tickRoutines(Date.now() + 60_000);
    expect(routineById(timed.id)!.runs).toBe(1);
    expect(watch).toHaveBeenCalled();
  });

  it("runMessage gives the event part and the quiet rule", () => {
    const r = make({ quiet: false });
    const m = runMessage(routineById(r.id)!, Date.now(), "- #1 x");
    expect(m).toContain("## 새로 생긴 것");
    expect(m).not.toContain(NOTHING);
  });
});

describe("alarms", () => {
  let notified: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("projects", [{ id: "p-app", space: "home", name: "app", folder: "/repo/app" }] as never);
    vi.spyOn(native, "agentSend").mockResolvedValue(undefined as never);
    notified = vi.spyOn(native, "notify").mockResolvedValue(undefined as never);
  });
  afterEach(() => vi.restoreAllMocks());
  const alarm = (over: Partial<Routine> = {}) => routineById(addRoutine({ space: "home", title: "회의", prompt: "회의 있어요", when: { kind: "once", at: Date.now() + 600_000 }, mode: "fresh", quiet: false, alarm: true, ...over }))!;
  const rang = () => state.captain.flatMap((m) => (m.routes ?? []).filter((r) => r.kind === "alarm").map((r) => ({ m, r: r as Extract<typeof r, { kind: "alarm" }> })));

  it("reads \"N분 뒤\" as minutes from now, and says a day as today or tomorrow", () => {
    const now = at(2026, 11, 13, 14, 3);
    expect(parseWhen({ kind: "once", in: 10 }, now)).toEqual({ kind: "once", at: now + 600_000 });
    expect(parseWhen({ kind: "once", in: 0 }, now)).toBeUndefined();
    expect(dayTime(at(2026, 11, 13, 15), now)).toBe("오늘 15:00");
    expect(dayTime(at(2026, 11, 14, 9), now)).toBe("내일 09:00");
    expect(dayTime(at(2026, 11, 20, 9), now)).toBe("11/20 09:00");
    expect(describeWhen({ kind: "once", at: at(2026, 11, 14, 9) }, now)).toBe("내일 09:00 한 번");
  });

  it("main sets one at once from the chat: on, no draft, no job, a card in the chat", async () => {
    const before = Date.now();
    const out = await applyRoutes("home", [{ kind: "alarm", text: "회의 있어요", when: { kind: "once", in: 10 } }], "10분 뒤에 회의 있다고 알려줘");
    expect(out).toEqual([{ kind: "routine", routineId: expect.any(String), alarm: true }]);
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r).toMatchObject({ alarm: true, enabled: true, prompt: "회의 있어요", from: "chat" });
    expect(r.draft).toBeFalsy();
    expect(r.nextAt! - before).toBeGreaterThanOrEqual(600_000);
    expect(r.nextAt! - before).toBeLessThan(605_000);
    expect(state.tasks).toHaveLength(0);
    const daily = await applyRoutes("home", [{ kind: "alarm", text: "퇴근하세요", when: { kind: "daily", time: "18:00" } }], "매일 6시에 퇴근하라고 알려줘");
    expect(routineById((daily[0] as { routineId: string }).routineId)!.when).toEqual({ kind: "daily", time: "18:00" });
    const bad = await applyRoutes("home", [{ kind: "alarm", text: "x", when: { kind: "event", event: "issue" } }], "이슈 오면 알려줘");
    expect(bad[0].kind).toBe("answer");
    expect(CAPTAIN_SYSTEM).toContain('"alarm"');
  });

  it("an alarm set in a project's chat rings there", async () => {
    const out = await applyRoutes("home~p-app", [{ kind: "alarm", text: "PR 리뷰하기", when: { kind: "once", at: "2099-01-01T09:00" } }], "내일 아침 9시에 PR 리뷰하라고 알려줘");
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r.project).toBe("p-app");
    expect(r.nextAt).toBe(new Date(2099, 0, 1, 9, 0).getTime());
    ringAlarm(r.id, r.nextAt!);
    expect(rang()[0].m).toMatchObject({ space: "home", project: "p-app", from: "captain" });
  });

  it("once: rings at its time with its words, a sound and the line's id; once only; no job, no model", async () => {
    const r = alarm();
    await tickRoutines(r.nextAt! - 1);
    expect(rang()).toHaveLength(0);
    await tickRoutines(r.nextAt! + 1_000, { alarmsOnly: true });
    const [{ m, r: route }] = rang();
    expect(route).toMatchObject({ routineId: r.id, text: "회의 있어요", due: r.nextAt });
    expect(route.late).toBeUndefined();
    expect(m).toMatchObject({ space: "home", from: "captain", relay: true });
    expect(notified).toHaveBeenCalledWith("회의 있어요", expect.stringContaining("알람"), { sound: true, tag: m.id });
    expect(routineById(r.id)).toMatchObject({ enabled: false, runs: 1, nextAt: undefined });
    expect(routineLine(routineById(r.id)!)).toBe("울렸어요");
    await tickRoutines(r.nextAt! + 120_000);
    expect(rang()).toHaveLength(1);
    expect(state.tasks).toHaveLength(0);
    expect(native.agentSend).not.toHaveBeenCalled();
  });

  it("daily: rings and is set for the next day", async () => {
    const r = alarm({ when: { kind: "daily", time: "18:00" } });
    const due = r.nextAt!;
    await tickRoutines(due + 5_000);
    expect(rang()).toHaveLength(1);
    const after = routineById(r.id)!;
    expect(after.enabled).toBe(true);
    expect(new Date(after.nextAt!).getHours()).toBe(18);
    expect(after.nextAt! - due).toBeGreaterThanOrEqual(23 * 3_600_000);
    expect(routineLine(after, due + 5_000)).toBe("");
  });

  it("missed while Ondra was closed: rings once on the next launch, marked late", async () => {
    const r = alarm({ when: { kind: "daily", time: "09:00" } });
    saveRoutine(r.id, { nextAt: Date.now() - 3 * 86_400_000 });
    await tickRoutines(Date.now(), { alarmsOnly: true });
    await tickRoutines(Date.now(), { alarmsOnly: true });
    expect(rang()).toHaveLength(1);
    expect(rang()[0].r.late).toBe(true);
    expect(notified.mock.calls[0][1]).toContain("늦게 울렸어요");
    expect(routineById(r.id)!.nextAt!).toBeGreaterThan(Date.now());
    const soon = alarm();
    await tickRoutines(soon.nextAt! + ALARM_LATE - 1_000);
    expect(rang()[1].r.late).toBeUndefined();
  });

  it("switched off or not saved yet: never rings", async () => {
    const off = alarm();
    saveRoutine(off.id, { enabled: false });
    const draft = alarm({ draft: true });
    await tickRoutines(Date.now() + 86_400_000);
    expect(rang()).toHaveLength(0);
    expect(routineById(draft.id)!.runs + routineById(off.id)!.runs).toBe(0);
  });

  it("snooze rings it again later and leaves its own time alone; switching it off drops the snooze", async () => {
    const r = alarm({ when: { kind: "daily", time: "18:00" } });
    const t0 = r.nextAt!;
    await tickRoutines(t0);
    const next = routineById(r.id)!.nextAt;
    snoozeAlarm(r.id, t0);
    expect(routineLine(routineById(r.id)!, t0)).toContain("다시 알려요");
    await tickRoutines(t0 + SNOOZE_MIN * 60_000 - 1_000);
    expect(rang()).toHaveLength(1);
    await tickRoutines(t0 + SNOOZE_MIN * 60_000);
    expect(rang()).toHaveLength(2);
    expect(rang()[1].r.due).toBe(t0 + SNOOZE_MIN * 60_000);
    expect(routineById(r.id)).toMatchObject({ nextAt: next, snoozeAt: undefined });
    const once = alarm();
    await tickRoutines(once.nextAt!);
    snoozeAlarm(once.id, once.nextAt!);
    await tickRoutines(once.nextAt! + SNOOZE_MIN * 60_000);
    expect(rang().filter((x) => x.r.routineId === once.id)).toHaveLength(2);
    snoozeAlarm(r.id, t0);
    saveRoutine(r.id, { enabled: false });
    await tickRoutines(t0 + SNOOZE_MIN * 60_000);
    expect(rang()).toHaveLength(4);
  });

  it("the quick alarm look at launch starts no job routine", async () => {
    const job = addRoutine({ space: "home", title: "PR 정리", prompt: "열린 PR 정리", when: { kind: "every", minutes: 60 }, mode: "fresh", project: "p-app" });
    saveRoutine(job, { nextAt: Date.now() - 1_000 });
    await tickRoutines(Date.now(), { alarmsOnly: true });
    expect(routineById(job)!.runs).toBe(0);
  });

  it("main is told the time with each message", () => {
    expect(nowLine(at(2026, 11, 13, 9, 5))).toBe("2026-11-13 Fri 09:05");
  });
});

describe("the Discord agent's routines", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("projects", [{ id: "p-app", space: "home", name: "app", folder: "/repo/app" }] as never);
    setState("captain", [{ id: "u1", at: 1, space: "home", project: "@agent", from: "me", text: "평일 9시마다 PR 정리해서 알려줘", discord: { channel: "c9", message: "m1" } }]);
    vi.spyOn(native, "agentSend").mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    for (const t of state.tasks) markDead(agentOf(t.id));
    vi.restoreAllMocks();
  });

  it("switches only a matching agent routine to the approved local webhook", async () => {
    const { setWebhookRoutes } = await import("./routines");
    const id = addRoutine({ space: "home", project: "p-app", title: "감시", prompt: "원본 확인", when: { kind: "every", minutes: 30 }, mode: "continue", agent: { channel: "c9" } });
    const change = { kind: "routine", id, when: { kind: "webhook", name: "app" } };
    try {
      setWebhookRoutes([{ name: "app", project: "/repo/other", channel: "c9" }]);
      await applyRoutes("home~@agent", [change], "웹훅으로 전환");
      expect(routineById(id)?.when.kind).toBe("every");
      setWebhookRoutes([{ name: "app", project: "/repo/app", channel: "c9" }]);
      await applyRoutes("home~@agent", [change], "웹훅으로 전환");
      expect(routineById(id)).toMatchObject({ when: change.when, mode: "fresh", quiet: true, enabled: true, prompt: "원본 확인" });
      expect(routineById(id)?.nextAt).toBeUndefined();
    } finally { setWebhookRoutes([]); }
  });

  it("asked for on Discord, it is on at once (no card to save it from), and is the agent's", async () => {
    const out = await applyRoutes("home~@agent", [{ kind: "routine", title: "아침 정리", task: "어제 머지된 PR 요약", when: { kind: "daily", time: "09:00", days: [1, 2, 3, 4, 5] }, project: "app" }], "평일 9시마다 PR 정리해서 알려줘");
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r).toMatchObject({ draft: false, enabled: true, agent: { channel: "c9" } });
    const id = runRoutine(r.id, { manual: true })!;
    expect(taskById(id)!.agent).toEqual({ channel: "c9" });
    const mine = await applyRoutes("home", [{ kind: "routine", draft: true, title: "아침 정리", task: "요약", when: { kind: "daily", time: "09:00" } }], "매일 9시에 요약해줘");
    expect(routineById((mine[0] as { routineId: string }).routineId)).toMatchObject({ draft: true });
    expect(routineById((mine[0] as { routineId: string }).routineId)!.agent).toBeUndefined();
  });

  it("a run that found something is told in the agent's chat; a quiet one with nothing stays quiet", async () => {
    const { endChat } = await import("./captain");
    const r = routineById(addRoutine({ space: "home", title: "감시", prompt: "에러 로그 보기", when: { kind: "every", minutes: 60 }, mode: "fresh", quiet: true, agent: { channel: "c9" } }))!;
    const id = runRoutine(r.id, { manual: true })!;
    setState("tasks", (t) => t.id === id, { status: "done", summary: "에러 3개 새로 생김" } as never);
    expect(endChat(taskById(id)!)).toEqual({ project: "@agent" });
    setState("tasks", (t) => t.id === id, { summary: NOTHING } as never);
    expect(endChat(taskById(id)!)).toBeUndefined();
    const own = routineById(addRoutine({ space: "home", title: "내 것", prompt: "x", when: { kind: "every", minutes: 60 }, mode: "fresh", quiet: false }))!;
    const ownId = runRoutine(own.id, { manual: true })!;
    setState("tasks", (t) => t.id === ownId, { status: "done", summary: "했어요" } as never);
    expect(endChat(taskById(ownId)!)).toBeUndefined();
  });

  it("an alarm set on Discord rings there, to the user, with no chat line", async () => {
    setState("settings", "agent", { on: true, name: "메타몽", ownerId: "111" });
    const send = vi.spyOn(native, "discordSend").mockResolvedValue(["x"]);
    const out = await applyRoutes("home~@agent", [{ kind: "alarm", text: "회의 들어가기", when: { kind: "once", in: 10 } }], "10분 뒤에 회의 알려줘");
    const r = routineById((out[0] as { routineId: string }).routineId)!;
    expect(r.agent).toEqual({ channel: "c9" });
    const before = state.captain.length;
    ringAlarm(r.id, r.nextAt! + 1);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith("c9", "<@111> 회의 들어가기"));
    expect(state.captain.length).toBe(before);
    expect(routineById(r.id)).toMatchObject({ runs: 1, enabled: false });
  });
});
