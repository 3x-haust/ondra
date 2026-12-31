import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { setState, state } from "../state/store";
import { testState } from "../state/testing";
import type { Task } from "../state/types";
import { startRpc } from "./rpc";
import { checkEvidence } from "./proof";
import { cardFromThread, decide, finishTask, markLimited, mergeCards, pauseTask, resumeTask, sleptFor, startTask, stopStalledCommands, tell, turnUsage } from "./tasks";

const job = (over: Partial<Task> = {}): Task => ({
  id: "job", space: "home", topic: "Orbit", title: "Convert files",
  ask: "Build the file conversion feature.", cwd: "/workspace/orbit", status: "queued",
  priority: 2, weight: "light", accountId: "default", createdAt: 1,
  now: "", plan: [], legs: [{ startedAt: 1 }], entries: [], shells: [], inbox: [],
  isolate: false, answer: true, ...over,
});
const kid = (over: Partial<Task> = {}): Task =>
  job({ id: "kid", parentId: "job", status: "running", title: "Document engine", answer: undefined, legs: [{ startedAt: 2 }], ...over });

const calls = () => vi.mocked(native.agentSend).mock.calls.map(([, c]) => c as { type: string; message?: string });
const sent = (type: string) => calls().filter((c) => c.type === type).map((c) => String(c.message ?? ""));
const task = (id: string) => state.tasks.find((t) => t.id === id)!;
const tick = () => new Promise((r) => setTimeout(r));

let emit: (ev: unknown) => void;
let fire: (name: string, payload: unknown) => void;
let engineId = "";

beforeEach(async () => {
  setState(reconcile(testState()));
  const events = new Map<string, (payload: unknown) => void>();
  fire = (name, payload) => events.get(name)?.(payload);
  vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => {
    events.set(name, fn as (payload: unknown) => void);
    return () => { events.delete(name); };
  });
  vi.spyOn(native, "agentSpawn").mockResolvedValue();
  vi.spyOn(native, "agentSend").mockImplementation(async (id, command) => {
    engineId = id;
    emit = (ev: unknown) => events.get("agent:event")?.({ id, ev });
    emit({ id: command.id, type: "response", success: true, data: command.type === "clear_queue" ? { steering: [], followUp: [] } : {} });
  });
  await startRpc();
});
afterEach(() => {
  for (const t of state.tasks) pauseTask(t.id);
  vi.restoreAllMocks();
});

async function working(tasks: Task[]) {
  setState("tasks", tasks);
  await startTask("job");
  await vi.waitFor(() => expect(sent("prompt")).toHaveLength(1));
  emit({ type: "agent_start" });
  await tick();
}

async function handsOff() {
  const text = '```blocks\n{"type":"handoff","did":["built the converter"],"next":"bundle the document engine","evidence":[]}\n```';
  emit({ type: "message_start", message: { role: "assistant" } });
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
  emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  emit({ type: "agent_settled" });
  await tick();
  await tick();
}

describe("a question that asks for a password", () => {
  it("saves what was typed as a secret on this Mac and sends on only that it was saved", async () => {
    const saved = vi.spyOn(native, "secretSet").mockResolvedValue({ global: ["MAC_PASSWORD"], projects: {} });
    await working([job()]);
    setState("tasks", (t) => t.id === "job", "status", "waiting");
    setState("decisions", [{ id: "dp", taskId: "job", at: 1, kind: "ask", question: "키체인 암호가 필요해요", context: [], options: [{ id: "save", label: "저장하고 계속" }], form: [{ id: "MAC_PASSWORD", label: "Mac 로그인 암호", kind: "secret", required: true }] }]);
    await decide("dp", "save", { MAC_PASSWORD: "hunter2-pass" });
    expect(saved).toHaveBeenCalledWith({ name: "MAC_PASSWORD", value: "hunter2-pass" });
    await vi.waitFor(() => expect(calls().some((c) => String(c.message ?? "").includes("Mac 로그인 암호: 시크릿에 저장함"))).toBe(true));
    expect(JSON.stringify([calls(), task("job").entries, state.memory])).not.toContain("hunter2-pass");
  });
});

describe("extension confirmation cards", () => {
  const ask = () => emit({ type: "extension_ui_request", id: "secure-input", method: "confirm", title: "보안 입력", message: "로그인 창", timeout: 1000 });

  it("answers the live request once without prompting the model", async () => {
    await working([job()]);
    ask();
    const d = state.decisions[0];
    expect(d.ui).toEqual({ requestId: "secure-input", method: "confirm" });
    await decide(d.id, "yes");
    await decide(d.id, "yes");
    expect(vi.mocked(native.agentSend).mock.calls.filter(([, c]) => c.type === "extension_ui_response")).toEqual([
      [engineId, { type: "extension_ui_response", id: "secure-input", confirmed: true }],
    ]);
    expect(sent("prompt")).toHaveLength(1);
  });

  it("removes a paused request and never answers it on the replacement engine", async () => {
    await working([job()]);
    ask();
    const id = state.decisions[0].id;
    pauseTask("job");
    expect(state.decisions).toHaveLength(0);
    resumeTask("job");
    await startTask("job");
    await decide(id, "yes");
    expect(calls().filter((c) => c.type === "extension_ui_response")).toEqual([]);
  });

  it("never prompts a job paused while its engine was still starting", async () => {
    setState("tasks", [job()]);
    let started!: () => void;
    vi.mocked(native.agentSpawn).mockImplementationOnce(() => new Promise<void>((r) => (started = r)));
    const starting = startTask("job");
    await vi.waitFor(() => expect(started).toBeTypeOf("function"));
    pauseTask("job");
    started();
    await starting;
    expect(sent("prompt")).toEqual([]);
    expect(task("job").status).toBe("paused");
  });

  it("keeps a job paused when its engine start was refused for that pause", async () => {
    setState("tasks", [job()]);
    let refuse!: (e: Error) => void;
    vi.mocked(native.agentSpawn).mockImplementationOnce(() => new Promise<void>((_, no) => (refuse = no)));
    const starting = startTask("job");
    await vi.waitFor(() => expect(refuse).toBeTypeOf("function"));
    pauseTask("job");
    refuse(new Error("stopped before it started"));
    await starting;
    expect(task("job").status).toBe("paused");
    expect(task("job").error).toBeUndefined();
  });

  it("drops a request when the tool ends without an answer", async () => {
    await working([job()]);
    ask();
    const id = state.decisions[0].id;
    emit({ type: "tool_execution_end", toolCallId: "computer", result: {} });
    expect(state.decisions).toHaveLength(0);
    await decide(id, "yes");
    expect(calls().filter((c) => c.type === "extension_ui_response")).toEqual([]);
  });

  it("keeps a pending confirmation while another parallel tool finishes", async () => {
    await working([job()]);
    emit({ type: "tool_execution_start", toolCallId: "computer", toolName: "computer", args: {} });
    emit({ type: "tool_execution_start", toolCallId: "read", toolName: "read", args: {} });
    ask();
    const id = state.decisions[0].id;
    emit({ type: "tool_execution_end", toolCallId: "read", toolName: "read", result: {} });
    expect(state.decisions.map((d) => d.id)).toEqual([id]);
    await decide(id, "yes");
    expect(calls().filter((c) => c.type === "extension_ui_response")).toHaveLength(1);
  });

  it("removes only the cancelled request while parallel tools and cards remain", async () => {
    await working([job()]);
    emit({ type: "tool_execution_start", toolCallId: "computer", toolName: "computer", args: {} });
    emit({ type: "tool_execution_start", toolCallId: "read", toolName: "read", args: {} });
    ask();
    const cancelled = state.decisions[0].id;
    emit({ type: "extension_ui_request", id: "other", method: "confirm", title: "다른 확인" });
    const other = state.decisions[1].id;
    emit({ type: "extension_ui_cancel", id: "secure-input" });
    emit({ type: "tool_execution_end", toolCallId: "computer", result: {} });
    expect(state.decisions.map(d => d.id)).toEqual([other]);
    await decide(cancelled, "yes");
    expect(calls().filter(c => c.type === "extension_ui_response")).toEqual([]);
    emit({ type: "extension_ui_cancel", id: "unknown" });
    expect(state.decisions.map(d => d.id)).toEqual([other]);
    await decide(other, "no");
    expect(vi.mocked(native.agentSend).mock.calls.filter(([, c]) => c.type === "extension_ui_response")).toEqual([
      [engineId, { type: "extension_ui_response", id: "other", confirmed: false }],
    ]);
  });

  it.each([
    ["select", "선택", { value: "선택" }],
    ["input", "cancel", { cancelled: true }],
    ["confirm", "no", { confirmed: false }],
  ])("preserves the existing %s reply", async (method, option, reply) => {
    await working([job()]);
    emit({ type: "extension_ui_request", id: "existing", method, options: ["선택"] });
    await decide(state.decisions[0].id, option as string);
    expect(vi.mocked(native.agentSend).mock.calls.filter(([, c]) => c.type === "extension_ui_response")).toEqual([
      [engineId, { type: "extension_ui_response", id: "existing", ...reply as object }],
    ]);
  });

  it("expires the card without turning a late answer into a user message", async () => {
    await working([job()]);
    vi.useFakeTimers();
    try {
      ask();
      const id = state.decisions[0].id;
      await vi.advanceTimersByTimeAsync(1000);
      expect(state.decisions).toHaveLength(0);
      await decide(id, "yes");
      expect(calls().filter((c) => c.type === "extension_ui_response")).toEqual([]);
      expect(sent("prompt")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("another job's message while the job works", () => {
  it("is not wrapped as the user's words", async () => {
    await working([job(), kid({ status: "done" })]);
    await tell("job", "(Ondra) A message from another job in this space, \"DEXA\" (t2). It is not the user.\n\nIs the ffmpeg load yours?", { by: "t2" });

    expect(sent("steer")).toHaveLength(1);
    expect(sent("steer")[0]).not.toContain("The user said this");
  });
});

describe("a job waiting to hand off until its subagent is done", () => {
  it("keeps the subagent's message for the next session instead of waking the old one", async () => {
    await working([job(), kid()]);
    await handsOff();
    expect(task("job").now).toContain("기다리는 중");
    const before = calls().length;

    await tell("job", "공용 변경 부탁해요", { by: "kid" });

    expect(calls().slice(before).filter((c) => c.type === "prompt" || c.type === "steer")).toEqual([]);
    expect(task("job").inbox).toContain("공용 변경 부탁해요");
  });

  it("opens the new session after a turn still going ends, and that turn's abort doesn't fail the job", async () => {
    await working([job(), kid()]);
    await handsOff();
    emit({ type: "agent_start" });
    await tick();
    finishTask("kid");
    await tick();
    await tick();
    expect(sent("new_session" as never)).toHaveLength(0);
    expect(calls().filter((c) => c.type === "new_session")).toHaveLength(0);

    emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "The operation was aborted." } });
    emit({ type: "agent_settled" });
    await vi.waitFor(() => expect(calls().filter((c) => c.type === "new_session")).toHaveLength(1));
    expect([task("job").status, task("job").error]).toEqual(["running", undefined]);
    expect(task("job").legs).toHaveLength(2);
  });
});

describe("the user speaking while the job waits to hand off", () => {
  it("starts the new session now instead of after the subagents", async () => {
    await working([job(), kid()]);
    await handsOff();
    await tell("job", "설치까지 해줘");

    await vi.waitFor(() => expect(calls().filter((c) => c.type === "new_session")).toHaveLength(1));
    const prompt = sent("prompt").find((m) => m.includes("# Handoff card"))!;
    expect(prompt).toContain("- 설치까지 해줘");
    expect(prompt).toContain("bundle the document engine");
    expect(task("job").status).toBe("running");
  });
});

describe("a job that fails after it had finished once", () => {
  it("drops the earlier run's summary and unverified list", async () => {
    await working([job({ summary: "수정을 반영한 릴리스를 공개했어요", unverified: ["Shift 드래그"] })]);
    emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "provider exploded" } });
    emit({ type: "agent_settled" });
    await vi.waitFor(() => expect(task("job").status).toBe("failed"));

    expect(task("job").summary).toBeUndefined();
    expect(task("job").unverified).toBeUndefined();
  });
});

describe("a job whose account is out of room", () => {
  afterEach(() => markLimited("default", 0));

  it("says the limit, not a sign-in, when the engine can't get through on it", async () => {
    await working([job()]);
    markLimited("default");
    const signIn = `Authentication failed for "anthropic". Credentials may have expired or network is unavailable. Run '/login anthropic' to re-authenticate.`;
    emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: signIn } });
    emit({ type: "agent_settled" });
    await vi.waitFor(() => expect(task("job").status).toBe("failed"));

    expect(task("job").error).toMatch(/^사용 한도 도달/);
    expect(task("job").error).not.toContain("로그인");
  });
});

describe("resuming a failed job another job carried on", () => {
  const failed = job({ status: "failed", error: "engine exited (143)" });

  it("is refused while the follower still works", () => {
    setState("tasks", [failed, job({ id: "next", follows: "job", status: "running", title: "Finish conversion" })]);
    resumeTask("job");
    expect(task("job").status).toBe("failed");
  });

  it("tells the job what the follower already did", () => {
    setState("tasks", [failed, job({ id: "next", follows: "job", status: "done", title: "Finish conversion", summary: "PR #68 merged" })]);
    resumeTask("job");
    expect(task("job").status).toBe("queued");
    expect(task("job").inbox.join("\n")).toMatch(/"Finish conversion" \(next\) carried it on and is done: PR #68 merged/);
  });
});

describe("a model request that hangs", () => {
  it("is cut after ten silent minutes and asked again, without failing the job", async () => {
    await working([job()]);
    stopStalledCommands(Date.now() + 5 * 60_000);
    expect(calls().filter((c) => c.type === "abort")).toHaveLength(0);

    stopStalledCommands(Date.now() + 11 * 60_000);
    await vi.waitFor(() => expect(calls().filter((c) => c.type === "abort")).toHaveLength(1));
    emit({ type: "message_end", message: { role: "assistant", stopReason: "error", errorMessage: "Request was aborted" } });
    emit({ type: "agent_settled" });

    await vi.waitFor(() => expect(sent("prompt").some((m) => m.includes("sent nothing for over 10 minutes"))).toBe(true));
    expect(task("job").status).not.toBe("failed");
  });

  it("leaves a turn alone while it compacts", async () => {
    await working([job()]);
    emit({ type: "compaction_start" });
    stopStalledCommands(Date.now() + 15 * 60_000);
    await tick();
    expect(calls().filter((c) => c.type === "abort")).toHaveLength(0);
  });

  it("leaves a turn alone while one of its tools runs", async () => {
    await working([job()]);
    emit({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "xcodebuild build" } });
    await tick();
    stopStalledCommands(Date.now() + 30 * 60_000);
    await tick();
    expect(calls().filter((c) => c.type === "abort")).toHaveLength(0);
  });
});

describe("looking things up", () => {
  const look = (n: number, command: string) => {
    emit({ type: "tool_execution_start", toolCallId: `p${n}`, toolName: "bash", args: { command } });
    emit({ type: "tool_execution_end", toolCallId: `p${n}`, result: { content: [{ type: "text", text: "ok" }] } });
  };
  const nudges = () => sent("steer").filter((m) => m.includes("checking on the same thing"));

  it("is not taken for checking on the same thing", async () => {
    await working([job()]);
    ["git status --short", "git log --oneline -5", "gh pr view 68", "xcodebuild -help", "gh release view v1.4.18", "git diff --stat", "gh run list", "codesign --help"].forEach((c, i) => look(i, c));
    await tick();
    expect(nudges()).toHaveLength(0);
  });

  it("the same look over and over still gets the nudge", async () => {
    await working([job()]);
    for (let i = 0; i < 4; i++) look(i, "gh run view 123");
    await tick();
    expect(nudges()).toHaveLength(1);
  });
});

describe("a handoff card sent again in the same session", () => {
  it("adds to the first one instead of replacing it", () => {
    const first = { did: ["built the converter", "ran 38 checks"], found: ["LibreOffice needs both arches"], next: "bundle the engine", evidence: [{ kind: "test", ref: "run-tests.sh" }], doneWhen: "a release is out" };
    const late = { did: ["checked the install log"], next: "sign and build", evidence: [{ kind: "test", ref: "run-tests.sh" }, { kind: "file", ref: "/tmp/install.log" }] };

    expect(mergeCards(first, late)).toEqual({
      did: ["built the converter", "ran 38 checks", "checked the install log"],
      found: ["LibreOffice needs both arches"],
      next: "sign and build",
      evidence: [{ kind: "test", ref: "run-tests.sh" }, { kind: "file", ref: "/tmp/install.log" }],
      doneWhen: "a release is out",
    });
    expect(mergeCards(undefined, late)).toBe(late);
  });
});

async function asks(question: string, options: string[], fields?: unknown[]) {
  const text = "```blocks\n" + JSON.stringify({ type: "ask", question, options: options.map((label) => ({ label })), ...(fields ? { fields } : {}) }) + "\n```";
  emit({ type: "message_start", message: { role: "assistant" } });
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
  emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
  emit({ type: "agent_settled" });
  await tick();
  await tick();
}

describe("the Mac sleeping while a job works", () => {
  it("doesn't count the sleep as a silent model", async () => {
    await working([job()]);
    sleptFor(4 * 60 * 60_000);
    stopStalledCommands(Date.now() + 4 * 60 * 60_000 + 60_000);
    await tick();
    expect(calls().filter((c) => c.type === "abort")).toHaveLength(0);
  });
});

describe("a job waiting on the user's answer", () => {
  it("keeps its question when its engine is killed, and the answer starts it again", async () => {
    await working([job()]);
    await asks("배경과 위젯 조작이 어떤가요?", ["그대로 돼요", "원래 배경이 보여요"]);
    expect(task("job").status).toBe("waiting");
    fire("agent:exit", { id: engineId, code: 143 });
    await tick();

    expect(task("job").status).toBe("waiting");
    const d = state.decisions.find((x) => x.taskId === "job")!;
    expect(d.question).toContain("위젯");
    await decide(d.id, "원래 배경이 보여요");
    expect(task("job").status).toBe("queued");
    expect(task("job").inbox.join("\n")).toContain("원래 배경이 보여요");
  });

  it("takes an option it offered as the answer, even one that says hold", async () => {
    await working([job()]);
    await asks("어떻게 이어갈까요?", ["정지 화면으로 대체", "영상 유지 목표로 보류"]);
    const d = state.decisions.find((x) => x.taskId === "job")!;
    await decide(d.id, "영상 유지 목표로 보류");
    await tick();
    expect(task("job").status).not.toBe("paused");
    expect(task("job").parkedAt).toBeUndefined();
    expect(sent("prompt").slice(-1)[0]).toContain("영상 유지 목표로 보류");
  });
});

async function shows(...blocks: unknown[]) {
  const text = "```blocks\n" + blocks.map((x) => JSON.stringify(x)).join("\n") + "\n```";
  emit({ type: "message_start", message: { role: "assistant" } });
  emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
  emit({ type: "message_end", message: { role: "assistant", stopReason: "toolUse" } });
  await tick();
}

it("does not carry a discard request into a resumed job", async () => {
  await working([job()]);
  setState("tasks", 0, "worktree", { state: "open", repo: "/repo", path: "/repo/job", branch: "fix/job", base: "abc", sub: "" });
  const remove = vi.spyOn(native, "worktreeRemove").mockResolvedValue();
  const check = vi.spyOn(native, "gitChanges").mockImplementationOnce(async () => {
    setState("tasks", 0, { status: "running", finishedAt: undefined });
    return { isRepo: true, branch: "fix/job", files: [], patch: "" };
  });
  await shows({ type: "plan", steps: [{ text: "확인", done: true }] }, { type: "discard" }, { type: "done", summary: "완료" });
  emit({ type: "agent_settled" });
  await tick();
  expect(check).toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
  expect(task("job").status).toBe("running");
});

describe("a card that keeps changing", () => {
  it("sent again with the same key, replaces the earlier one: one card, the newest, at the end", async () => {
    await working([job()]);
    await shows({ type: "progress", label: "테스트", value: 10, total: 300, live: "tests" });
    await shows({ type: "checklist", items: [{ label: "빌드", done: true }] });
    await shows({ type: "progress", label: "테스트", value: 120, total: 300, live: "tests" }, { type: "progress", label: "배포", value: 1, total: 3, live: "deploy" });
    await shows({ type: "progress", label: "테스트", value: 300, total: 300, live: "tests" });
    const blocks = task("job").entries.flatMap((e) => (e.kind === "block" ? [e.block] : []));
    expect(blocks.map((b) => [b.type, b.live, (b as any).value])).toEqual([
      ["checklist", undefined, undefined],
      ["progress", "deploy", 1],
      ["progress", "tests", 300],
    ]);
  });
});

describe("a question with things to fill in", () => {
  it("is one card; what was filled goes back under the button pressed", async () => {
    await working([job()]);
    await asks("배포 전에 몇 가지만 알려 주세요", [], [
      { id: "env", label: "배포 대상", kind: "choice", options: ["staging", "prod"], required: true },
      { id: "n", label: "동시 실행", kind: "number", unit: "개" },
    ]);
    const d = state.decisions.find((x) => x.taskId === "job")!;
    expect(d.form?.map((f) => f.label)).toEqual(["배포 대상", "동시 실행"]);
    expect(d.options.map((o) => o.label)).toEqual(["보내기"]);
    await decide(d.id, "보내기", { env: "prod", n: 4 });
    await tick();
    expect(sent("prompt").slice(-1)[0]).toContain("보내기\n- 배포 대상: prod\n- 동시 실행: 4개");
  });

  it("words typed instead go back as they are", async () => {
    await working([job()]);
    await asks("배포 전에 몇 가지만 알려 주세요", [], [{ id: "env", label: "배포 대상", options: ["staging", "prod"] }]);
    const d = state.decisions.find((x) => x.taskId === "job")!;
    await decide(d.id, "그냥 스테이징에 올려");
    await tick();
    const last = sent("prompt").slice(-1)[0];
    expect(last).toContain("그냥 스테이징에 올려");
    expect(last).not.toContain("- 배포 대상");
  });
});

describe("a session the provider refuses", () => {
  it("goes on from the last card, not only the thread", () => {
    const t = job({ entries: [
      { id: "h1", at: 1, kind: "handoff", leg: 1, handoff: { did: ["windows hide by type, not level"], found: ["bit49 needs universal owner rights"], next: "try the wallpaper extension", evidence: [{ kind: "file", ref: "/tmp/findings.md" }] } },
      { id: "x1", at: 2, kind: "text", text: "NSPanel도 숨겨졌어요" },
    ] as Task["entries"] });
    const card = cardFromThread(t);
    expect(card.found).toContain("bit49 needs universal owner rights");
    expect(card.evidence).toEqual([{ kind: "file", ref: "/tmp/findings.md" }]);
    expect(card.did).toEqual(expect.arrayContaining(["windows hide by type, not level", "NSPanel도 숨겨졌어요"]));
    expect(card.next).toContain("try the wallpaper extension");
  });
});

describe("a turn's usage", () => {
  it("is never negative after a new session starts the counts again", () => {
    const u = turnUsage({ input: 900, output: 4000, cacheRead: 9000, cacheWrite: 0 } as never, { input: 900, output: 493, cacheRead: 9000, cacheWrite: 0 } as never, "default");
    expect(u!.output).toBe(493);
  });
});

describe("a job waiting on its background commands", () => {
  const status = (running: number, queued: number, more: { cmds?: string[]; ended?: Record<string, { code: number | null; tail: string }> } = {}) =>
    emit({ type: "extension_ui_request", id: `s${running}${queued}`, method: "setStatus", statusKey: "background", statusText: JSON.stringify({ running, queued, cmds: more.cmds ?? Array(running).fill("pnpm build"), ended: more.ended ?? {} }) });
  const ends = async (text: string) => {
    emit({ type: "message_start", message: { role: "assistant" } });
    emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: text } });
    emit({ type: "message_end", message: { role: "assistant", stopReason: "stop" } });
    emit({ type: "agent_settled" });
    await tick();
    await tick();
  };

  it("stays running while they run, and is woken once one ends", async () => {
    await working([job()]);
    status(1, 0);
    await ends("빌드를 백그라운드로 돌렸어요. 끝나면 이어서 해요.");

    expect(task("job").status).toBe("running");
    expect(task("job").now).toBe("백그라운드 명령 1개 기다리는 중");
    expect(sent("prompt")).toHaveLength(1);
    expect(state.decisions).toEqual([]);

    status(0, 1);
    await tick();
    expect(sent("prompt")).toHaveLength(2);
    expect(sent("prompt")[1]).toContain("background command or monitor has news");
    expect(task("job").now).toBe("백그라운드 결과로 이어가는 중");
  });

  it("goes on at once when the news came before its turn's end was handled", async () => {
    await working([job()]);
    status(0, 1);
    await ends("빌드가 끝나기를 기다려요.");

    expect(sent("prompt")).toHaveLength(2);
    expect(sent("prompt")[1]).toContain("background command or monitor has news");
  });

  it("counts a command run in the background among those a restart may have stopped", async () => {
    await working([job()]);
    emit({ type: "tool_execution_start", toolCallId: "b1", toolName: "bash", args: { command: "pnpm build", run_in_background: true } });
    emit({ type: "tool_execution_start", toolCallId: "b2", toolName: "bash", args: { command: "pnpm test" } });
    await tick();
    expect(task("job").shells.map((s) => [s.command, !!s.background])).toEqual([["pnpm build", true], ["pnpm test", false]]);
  });

  it("counts a background check by how it ended, not by its start", async () => {
    await working([job()]);
    emit({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash", args: { command: "pnpm test", run_in_background: true } });
    emit({ type: "tool_execution_end", toolCallId: "t1", toolName: "bash", isError: false, result: { content: [{ type: "text", text: "Started in the background as bg_1." }], details: { background: "bg_1" } } });
    await tick();
    const proof = () => checkEvidence(task("job"), [{ kind: "test", ref: "pnpm test" }]);
    expect((await proof())[0]).toMatchObject({ ok: false, why: "백그라운드에서 아직 끝나지 않았어요" });

    status(0, 0, { cmds: [], ended: { t1: { code: 1, tail: "1 failed" } } });
    await tick();
    expect(task("job").shells[0]).toMatchObject({ ok: false, tail: "1 failed" });
    expect((await proof())[0]).toMatchObject({ ok: false, check: "failed" });
  });

  it("waits for a CI watch that ends (gh run watch, gh pr checks --watch) instead of asking whether it is done", async () => {
    for (const cmd of ["gh run watch 45924579686 --exit-status --interval 30 > /dev/null 2>&1; echo \"exit=$?\"", "gh pr checks 905 --watch --fail-fast"]) {
      setState(reconcile(testState()));
      await working([job()]);
      status(1, 0, { cmds: [cmd] });
      await ends("윈도우와 리눅스 빌드는 아직 GitHub에서 진행 중이에요. 기다리는 작업이 끝나면 알림이 와요.");
      expect(task("job").status).toBe("running");
      expect(task("job").now).toBe("백그라운드 명령 1개 기다리는 중");
      expect(sent("prompt").filter((m) => m.includes("without a done block"))).toEqual([]);
      expect(state.decisions).toEqual([]);
      pauseTask("job");
      vi.mocked(native.agentSend).mockClear();
    }
  });

  it("says it waits on its own background work without turning to the user", async () => {
    await working([job()]);
    status(1, 0, { cmds: ["until curl -s https://api.example.com | grep -q new; do sleep 1; done"] });
    await ends("API가 새 코드로 바뀌는 걸 기다리고 있어요.");
    expect(task("job").status).toBe("running");
    expect(task("job").now).toBe("백그라운드 명령 1개 기다리는 중");

    status(0, 1);
    await tick();
    expect(sent("prompt")[1]).toContain("background command or monitor has news");
  });

  it("doesn't wait for a server it left running", async () => {
    await working([job()]);
    status(1, 0, { cmds: ["pnpm dev"] });
    await ends("개발 서버를 띄웠어요.");
    expect(task("job").now).not.toBe("백그라운드 명령 1개 기다리는 중");
    expect(sent("prompt")[1]).toContain("without a done block");
  });

  it("doesn't wait for an app it launched and turns to the user its words wait on", async () => {
    await working([job()]);
    status(1, 0, { cmds: ["ONDRA_DATA_DIR=/tmp/try ./src-tauri/target/debug/bundle/macos/Ondra.app/Contents/MacOS/ondra"] });
    await ends("앞서 요청한 키체인 승인을 기다리고 있어요.");
    expect(task("job").status).toBe("waiting");
  });

  it("is idle while it only waits on them, and not once a turn starts again", async () => {
    await working([job()]);
    status(1, 0);
    await ends("빌드를 백그라운드로 돌렸어요. 끝나면 이어서 해요.");
    expect(task("job")).toMatchObject({ status: "running", idle: true });
    emit({ type: "agent_start" });
    await tick();
    expect(task("job").idle).toBeFalsy();
  });

  it("waits on the user when its last words ask them, even with a build running", async () => {
    await working([job()]);
    status(1, 0);
    await ends("병합 완료를 알려주시면 이어갈게요.");
    expect(task("job").status).toBe("waiting");
    status(0, 1);
    await tick();
    expect(sent("prompt")).toHaveLength(1);
  });

  it("is not woken while it waits on the user's answer", async () => {
    await working([job()]);
    status(1, 0);
    await ends('```blocks\n{"type":"ask","question":"어느 쪽으로 배포할까요?","options":[{"label":"스테이징"},{"label":"운영"}]}\n```');
    expect(task("job").status).toBe("waiting");

    status(0, 1);
    await tick();
    expect(sent("prompt")).toHaveLength(1);
  });
});
