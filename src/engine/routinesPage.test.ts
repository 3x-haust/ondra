import { beforeEach, describe, expect, it } from "vitest";
import { reconcile } from "solid-js/store";
import { freshState, setState, state } from "../state/store";
import { addRoutine } from "./routines";
import { routineChange, routinesPage } from "./routinesPage";

describe("this device's 루틴 for a connected device's Settings", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("spaces", [{ id: "home", label: "개인", folder: "~", rules: "" }]);
    setState("projects", [{ id: "p-app", space: "home", name: "app", folder: "/repo/app" }] as never);
  });

  it("shows its own routines with what it says of them, not the agent's or a draft", () => {
    addRoutine({ space: "home", title: "아침 PR", prompt: "PR 정리", when: { kind: "daily", time: "09:00" }, mode: "continue", project: "p-app" });
    addRoutine({ space: "home", title: "agent", prompt: "x", when: { kind: "daily", time: "09:00" }, mode: "continue", agent: true } as never);
    addRoutine({ space: "home", title: "draft", prompt: "x", when: { kind: "daily", time: "09:00" }, mode: "continue", draft: true });
    const p = routinesPage("en");
    expect(p.routines.map((r) => r.title)).toEqual(["아침 PR"]);
    expect(p.lines).toEqual({ [p.routines[0].id]: "" });
    expect(p.projects.home).toEqual([{ id: "p-app", label: "app" }]);
    expect(p.names["p-app"]).toBe("app");
  });

  it("makes one as the page here does: every kind of when, a project, how it runs", () => {
    routineChange({ add: { space: "home", patch: { title: "CI", prompt: "고쳐", when: { kind: "event", event: "ci" }, project: "p-app", mode: "fresh", quiet: false } } }, "ko");
    routineChange({ add: { space: "home", alarm: true, patch: { prompt: "회의", when: { kind: "once", at: Date.now() + 60_000 } } } }, "ko");
    routineChange({ add: { space: "home", patch: { prompt: "매시", when: { kind: "every", minutes: 60 } } } }, "ko");
    routineChange({ add: { space: "home", patch: { prompt: "월수", when: { kind: "daily", time: "18:30", days: [3, 1] } } } }, "ko");
    const [ci, alarm, every, days] = state.routines!;
    expect(ci).toMatchObject({ title: "CI", project: "p-app", mode: "fresh", quiet: false, enabled: true, when: { kind: "event", event: "ci" } });
    expect(alarm).toMatchObject({ alarm: true, title: "회의", mode: "fresh", enabled: true });
    expect(alarm.project).toBeUndefined();
    expect(every.when).toEqual({ kind: "every", minutes: 60 });
    expect(days.when).toEqual({ kind: "daily", time: "18:30", days: [1, 3] });
  });

  it("refuses what the page here wouldn't make", () => {
    const add = (patch: unknown, alarm = false) => () => routineChange({ add: { space: "home", alarm, patch } }, "ko");
    expect(add({ prompt: "x", when: { kind: "event", event: "ci" } })).toThrow();
    expect(add({ prompt: "x", when: { kind: "every", minutes: 5 } })).toThrow();
    expect(add({ prompt: "x", when: { kind: "daily", time: "25:00" } })).toThrow();
    expect(add({ prompt: "x", when: { kind: "event", event: "ci" }, project: "p-app" }, true)).toThrow();
    expect(add({ prompt: "x", when: { kind: "daily", time: "09:00" }, project: "nowhere" })).toThrow();
    expect(add({ prompt: " ", when: { kind: "daily", time: "09:00" } })).toThrow();
    expect(() => routineChange({ add: { space: "work", patch: { prompt: "x", when: { kind: "daily", time: "09:00" } } } }, "ko")).toThrow();
    expect(state.routines ?? []).toEqual([]);
  });

  it("changes, runs and removes only its own routines", () => {
    const id = addRoutine({ space: "home", title: "a", prompt: "x", when: { kind: "daily", time: "09:00" }, mode: "continue" });
    const agent = addRoutine({ space: "home", title: "b", prompt: "x", when: { kind: "daily", time: "09:00" }, mode: "continue", agent: true } as never);
    routineChange({ save: id, patch: { enabled: false, when: { kind: "every", minutes: 30 }, mode: "fresh" } }, "ko");
    expect(state.routines!.find((r) => r.id === id)).toMatchObject({ enabled: false, mode: "fresh", when: { kind: "every", minutes: 30 } });
    expect(() => routineChange({ save: id, patch: { runs: 99 } }, "ko")).not.toThrow();
    expect(state.routines!.find((r) => r.id === id)?.runs).toBe(0);
    expect(() => routineChange({ save: agent, patch: { enabled: false } }, "ko")).toThrow();
    expect(() => routineChange({ remove: agent }, "ko")).toThrow();
    routineChange({ remove: id }, "ko");
    expect(state.routines!.map((r) => r.id)).toEqual([agent]);
  });

  it("gives the job a run starts to a device that opens it, and the last one of each", () => {
    const id = addRoutine({ space: "home", title: "a", prompt: "x", when: { kind: "daily", time: "09:00" }, mode: "fresh" });
    expect(routinesPage("ko").lasts).toEqual({});
    const said = routineChange({ run: id, open: true }, "ko") as { job: string };
    expect(state.tasks.some((x) => x.id === said.job)).toBe(true);
    expect(routinesPage("ko").lasts).toEqual({ [id]: said.job });
  });
});
