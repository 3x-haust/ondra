import { expect, it } from "vitest";
import { labNote, talkCard } from "./talk";

const call = (over: object) => ({ kind: "call" as const, phase: "ready" as const, ready: true, ...over });

it("shows that the microphone is on for as long as it is on", () => {
  expect(talkCard(undefined)).toBeUndefined();
  expect(talkCard(call({ phase: "offline" }))).toBeUndefined();
  for (const phase of ["starting", "connecting", "ready", "hearing", "thinking", "speaking"]) expect(talkCard(call({ phase }))?.on).toBe(true);
});

it("shows what it heard, what it says and that it still listens while working", () => {
  expect(talkCard(call({ phase: "thinking", heard: "계산기 열어" }))?.text).toBe("계산기 열어");
  expect(talkCard(call({ phase: "speaking", heard: "계산기 열어", said: "응, 열게" }))?.text).toBe("응, 열게");
  expect(talkCard(call({ step: "조작하는 중", heard: "계산기 열어" }))?.title).toBe("일하면서 듣고 있어요");
});

it("says plainly why it cannot listen", () => {
  expect(talkCard(call({ phase: "failed", error: "permission" }))).toMatchObject({ on: false, bad: true, text: expect.stringContaining("마이크") });
});

it("stays out of the way until it is called", () => {
  for (const phase of ["ready", "hearing"]) expect(talkCard(call({ phase, awake: false }))).toBeUndefined();
  expect(talkCard(call({ awake: false }), "메타몽")).toMatchObject({ on: false, title: expect.stringContaining("메타몽") });
  expect(talkCard(call({ awake: true }))?.on).toBe(true);
});

it("tells the Labs page what the microphone is doing", () => {
  expect(labNote(undefined, "온디")).toEqual({ text: "준비하고 있어요" });
  expect(labNote({ kind: "call", phase: "hearing", ready: true, awake: false }, "온디")).toEqual({ text: "온디, 하고 부르면 대답해요", ready: true });
  expect(labNote({ kind: "call", phase: "failed", error: "permission" }, "온디").bad).toBe(true);
});
