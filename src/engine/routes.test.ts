import { beforeEach, describe, expect, it, vi } from "vitest";

const far = vi.hoisted(() => ({ started: [] as unknown[][] }));
vi.mock("./hosts", async (orig) => ({ ...(await orig<typeof import("./hosts")>()), startFar: (...a: unknown[]) => void far.started.push(a) }));
import { reconcile } from "solid-js/store";
import { freshState, setState, state, taskById } from "../state/store";
import type { Task } from "../state/types";
import { applyRoutes, elsewhere, endChat, mainAnswering, userParked } from "./captain";
import { trimEntries } from "./tasks";
import { readFences } from "./fences";

const job = (id: string, space: Task["space"], status: Task["status"]): Task => ({
  id, space, topic: "Example", title: id, ask: `Do ${id}`, cwd: "/repo", status,
  priority: 2, weight: "light", accountId: "default", createdAt: 1, now: "", plan: [], legs: [], entries: [], shells: [], inbox: [],
});

beforeEach(() => {
  setState(reconcile(freshState()));
  setState("tasks", [job("w-run", "work", "running"), job("w-done", "work", "done"), job("h-run", "home", "running")]);
});

describe("main's routes stay in their space", () => {
  it("ignores the other space's jobs", async () => {
    const out = await applyRoutes("home", [
      { kind: "stop", taskId: "w-run" },
      { kind: "append", taskId: "w-run", message: "also this" },
      { kind: "append", taskId: "w-done", message: "more" },
    ], "x");
    expect(out).toEqual([]);
    expect(taskById("w-run")?.status).toBe("running");
    expect(state.tasks.length).toBe(3);
  });

  it("acts on its own jobs, and new work never waits on or follows the other space", async () => {
    const out = await applyRoutes("home", [
      { kind: "stop", taskId: "h-run" },
      { kind: "new", title: "next", task: "do next", after: ["w-run", "h-run"], from: "w-done" },
    ], "x");
    expect(out.map((r) => r.kind)).toEqual(["stop", "new"]);
    const made = taskById((out[1] as { taskId: string }).taskId)!;
    expect(made.space).toBe("home");
    expect(made.after).toEqual(["h-run"]);
    expect(made.follows).toBeUndefined();
  });
});

describe("work the user ended stays ended", () => {
  const ended = (over: Partial<Task>) => ({ ...job("h-ended", "home", "done"), ...over });

  it("main's reaction to a job's end starts no successor for work the user marked done", async () => {
    setState("tasks", (list) => [...list, ended({ endedBy: "user" })]);
    const before = state.tasks.length;
    const out = await applyRoutes("home", [
      { kind: "answer", text: "정리했어요" },
      { kind: "new", title: "이어서", task: "finish the rest", from: "h-ended" },
      { kind: "append", taskId: "h-ended", message: "finish the rest" },
    ], "Fork h-ended finished.", undefined, false);
    expect(out.map((r) => r.kind)).toEqual(["answer"]);
    expect(state.tasks.length).toBe(before);
  });

  it("the user's own request still carries it on", async () => {
    setState("tasks", (list) => [...list, ended({ endedBy: "user" })]);
    const out = await applyRoutes("home", [{ kind: "new", title: "이어서", task: "finish the rest", from: "h-ended" }], "이어서 해줘");
    expect(out.map((r) => r.kind)).toEqual(["new"]);
  });

  it("a stop reaches main's own follow-ups, not a job the user asked for again", () => {
    setState("tasks", (list) => [
      ...list,
      ended({ id: "a", parkedAt: 5 }),
      ended({ id: "auto", follows: "a", endedBy: undefined }),
      ended({ id: "asked", follows: "a", endedBy: undefined }),
    ]);
    setState("captain", [
      { id: "c1", at: 1, space: "home", from: "captain", after: "a", routes: [{ kind: "new", taskId: "auto" }] },
      { id: "c2", at: 2, space: "home", from: "me", text: "다시 해줘" },
      { id: "c3", at: 3, space: "home", from: "captain", routes: [{ kind: "new", taskId: "asked" }] },
    ]);
    expect(userParked(taskById("auto"))).toBe(true);
    expect(userParked(taskById("asked"))).toBe(false);
    expect(userParked(taskById("h-run"))).toBe(false);
  });
});

describe("trimEntries", () => {
  it("drops the oldest entries past the cap but keeps the user's words", () => {
    const entries = [
      { id: "u1", at: 1, kind: "user", text: "원래 요청" },
      ...Array.from({ length: 5 }, (_, i) => ({ id: `n${i}`, at: 2 + i, kind: "note", text: `n${i}` })),
    ] as Task["entries"];
    trimEntries(entries, 3);
    expect(entries.map((e) => e.id)).toEqual(["u1", "n3", "n4"]);
  });
});

describe("a new job lands in the right project", () => {
  beforeEach(() => {
    setState("projects", [{ id: "ondra", space: "home", name: "ondra", folder: "/p/ondra" }]);
  });

  it("a brief that only mentions a project doesn't move work into it", async () => {
    const out = await applyRoutes("home", [{
      kind: "new", title: "메모 정리 도구", cwd: "/p/notes-agent",
      project: { name: "메모 정리", folder: "/p/notes-agent" },
      task: "메모 앱 정리 도구를 만들어요. Ondra 자체 수정이나 배포는 범위가 아니에요.",
    }], "메모 정리 도구 만들어줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.project).not.toBe("ondra");
  });

  it("a folder outside every project stays out, whatever the topic says", async () => {
    const out = await applyRoutes("home", [{ kind: "new", title: "메모 도구 검증", topic: "ondra", cwd: "/p/notes-agent", task: "검증해요" }], "검증해줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.project).not.toBe("ondra");
  });

  it("the user naming the project still finds it", async () => {
    const out = await applyRoutes("home", [{ kind: "new", title: "탭 고치기", task: "panel tabs" }], "ondra 탭 고쳐줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.project).toBe("ondra");
  });
});

describe("a reply's text outside its route", () => {
  it("drops the route written out again after the fence", async () => {
    const { strayProse } = await import("./captain");
    expect(strayProse('parameter\n- kind: answer\n- text: "하이! 무엇을 도와드릴까요?"', "하이! 무엇을 도와드릴까요?")).toBe("");
    expect(strayProse("하이! 무엇을 도와드릴까요?", "하이! 무엇을 도와드릴까요?")).toBe("");
    expect(strayProse("- kind: answer\n- text: 됐어요", "")).toBe("");
  });
  it("keeps a real answer written as prose", async () => {
    const { strayProse } = await import("./captain");
    expect(strayProse("설정 › 계정에서 바꿀 수 있어요.", "")).toBe("설정 › 계정에서 바꿀 수 있어요.");
    expect(strayProse("이유는 캐시 때문이에요. 자세히 보면…", "확인했어요")).toBe("이유는 캐시 때문이에요. 자세히 보면…");
  });
});

describe("a reply said twice", () => {
  it("knows the same line worded a little differently", async () => {
    const { sameSaid } = await import("./captain");
    expect(sameSaid("안녕하세요, 뭐 도와드릴까요?", "안녕하세요! 무엇을 도와드릴까요?")).toBe(true);
    expect(sameSaid("확인했어요.", "확인했어요")).toBe(true);
  });
  it("keeps a short reply beside a real answer", async () => {
    const { sameSaid } = await import("./captain");
    expect(sameSaid("확인해 봤어요", "로그인 후 대시보드로 가지 않는 건 라우터 가드가 세션 복원을 기다리지 않아서예요.")).toBe(false);
  });
});

describe("which project new work joins", () => {
  beforeEach(() => setState("projects", [{ id: "p-pebble", space: "home", name: "Pebble", folder: "/Users/me/projects/pebble", createdAt: 1 } as never]));
  const shot = "리서치 해줘\n\n첨부한 파일:\n- /Users/me/Library/Application Support/Pebble/Captures/Pebble 2026-11-10.png";

  it("a project's name only in an attached file's path doesn't put the work there", async () => {
    for (const r of [{ kind: "new", title: "멱등함수 리서치", task: "research" }, { kind: "new", title: "멱등함수 리서치", task: "research", project: "Pebble" }]) {
      const out = await applyRoutes("home", [r], shot);
      expect(taskById((out[0] as { taskId: string }).taskId)!.project).toBeUndefined();
    }
  });

  it("the user naming it still does", async () => {
    const out = await applyRoutes("home", [{ kind: "new", title: "버그", task: "fix it" }], "pebble 캡처 버그 고쳐줘\n\n첨부한 파일:\n- /tmp/x.png");
    expect(taskById((out[0] as { taskId: string }).taskId)!.project).toBe("p-pebble");
  });
});

describe("the Discord agent's own chat", () => {
  beforeEach(() => {
    setState("projects", [{ id: "ondra", space: "home", name: "ondra", folder: "/p/ondra" }]);
    setState("captain", [{ id: "u1", at: 1, space: "home", project: "@agent", from: "me", text: "ondra 탭 고쳐줘", discord: { channel: "c9", message: "m1" } }]);
  });

  it("its work is the agent's, reports to that channel, and is never handed to the project's chat", async () => {
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "탭 고치기", task: "panel tabs" }], "ondra 탭 고쳐줘");
    const made = taskById((out[0] as { taskId: string }).taskId)!;
    expect(made.agent).toEqual({ channel: "c9" });
    expect(state.captain.filter((m) => m.project === "ondra")).toHaveLength(0);
  });

  it("works where it chose to (the project's channel), quiet or without pictures when it says so", async () => {
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "탭 고치기", task: "panel tabs", room: "<#123456789>", quiet: true, shots: false }], "ondra 탭 고쳐줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.agent).toEqual({ channel: "c9", room: "123456789", quiet: true, shots: false });
    const plain = await applyRoutes("home~@agent", [{ kind: "new", title: "또", task: "more", room: "general" }], "또");
    expect(taskById((plain[0] as { taskId: string }).taskId)!.agent).toEqual({ channel: "c9" });
  });

  it("works with no head line, thread or checklist when it says so", async () => {
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "릴스", task: "reels", thread: false, checklist: false }], "릴스 만들어줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.agent).toEqual({ channel: "c9", flat: true, checklist: false });
  });

  it("what carries it on stays the agent's", async () => {
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "탭 고치기", task: "panel tabs" }], "ondra 탭 고쳐줘");
    const first = (out[0] as { taskId: string }).taskId;
    setState("tasks", (t) => t.id === first, "status", "done");
    const next = await applyRoutes("home", [{ kind: "new", title: "이어서", task: "more", from: first }], "더 해줘");
    expect(taskById((next[0] as { taskId: string }).taskId)!.agent).toEqual({ channel: "c9" });
  });

  it("main's work isn't the agent's", async () => {
    const out = await applyRoutes("home", [{ kind: "new", title: "탭 고치기", task: "panel tabs" }], "ondra 탭 고쳐줘");
    expect(taskById((out[0] as { taskId: string }).taskId)!.agent).toBeUndefined();
    expect(state.captain.filter((m) => m.project === "ondra").length).toBeGreaterThan(0);
  });
});

describe("messenger follow-ups", () => {
  const key = "home~@agent";
  const group = "tg:-100123~478";
  const incoming = (channel: string) => ({ id: channel, at: 1, space: "home", project: "@agent", from: "me", text: "x", discord: { channel, message: "1" } } as const);
  beforeEach(() => {
    setState("tasks", (t) => t.id === "h-run", "agent", { channel: group, threadIn: group, head: "42" });
    mainAnswering(key, "pending");
  });

  it.each(["tg:555", "tg:-100123~479", "tg:-100456~478"])("keeps a follow-up from %s out of another chat even with a newer request", async (channel) => {
    setState("captain", [incoming(channel), { id: "pending", at: 2, space: "home", project: "@agent", from: "captain", pending: true }, incoming(group)]);
    const out = await applyRoutes(key, [{ kind: "append", taskId: "h-run", message: "send the video here", room: "123456" }], "send it");
    expect(out[0].kind).toBe("new");
    const made = taskById((out[0] as { taskId: string }).taskId)!;
    expect(made.agent).toEqual({ channel, quiet: true, shots: false, flat: true, checklist: false });
    expect(made.follows).toBeUndefined();
    expect(taskById("h-run")?.inbox).toEqual([]);
    expect(taskById("h-run")?.agent).toEqual({ channel: group, threadIn: group, head: "42" });
  });

  it("still appends within the same topic", async () => {
    setState("captain", [incoming(group)]);
    const out = await applyRoutes(key, [{ kind: "append", taskId: "h-run", message: "more" }], "more");
    expect(out).toEqual([{ kind: "append", taskId: "h-run", message: "more" }]);
  });

  it("uses the completed job's topic for automatic follow-ups after a DM", async () => {
    setState("captain", [incoming("tg:555"), { id: "pending", at: 2, space: "home", project: "@agent", from: "captain", after: "h-run", pending: true }]);
    const out = await applyRoutes(key, [{ kind: "new", title: "more" }], "ended", undefined, false);
    expect(taskById((out[0] as { taskId: string }).taskId)?.agent?.channel).toBe(group);
  });
});

describe("the Discord agent moves a running job's open work", () => {
  it("a room on an append moves where the job works in the open; main's own chat can't", async () => {
    setState("tasks", (t) => t.id === "h-run", "agent", { channel: "1520439234652143657" });
    await applyRoutes("home~@agent", [{ kind: "append", taskId: "h-run", message: "", room: "<#1574400958086123680>" }], "거기서 해");
    expect(taskById("h-run")?.agent).toEqual({ channel: "1520439234652143657", room: "1574400958086123680" });
    await applyRoutes("home", [{ kind: "append", taskId: "h-run", message: "", room: "99999999" }], "x");
    expect(taskById("h-run")?.agent?.room).toBe("1574400958086123680");
  });
});

describe("main's card that keeps changing", () => {
  it("sent again with the same key, its earlier copy in this chat goes", async () => {
    setState("captain", [
      { id: "a", at: 1, space: "home", from: "captain", reply: "배포 시작", routes: [{ kind: "answer", text: "", blocks: [{ type: "progress", label: "배포", value: 1, total: 3, live: "deploy" }, { type: "text", text: "남김" }] }] },
      { id: "b", at: 1, space: "home", project: "p", from: "captain", reply: "다른 채팅", routes: [{ kind: "answer", text: "", blocks: [{ type: "progress", label: "배포", value: 1, total: 3, live: "deploy" }] }] },
    ]);
    const out = await applyRoutes("home", [{ kind: "answer", text: "", blocks: [{ type: "progress", label: "배포", value: 3, total: 3, live: "deploy" }] }], "");
    expect(out[0]).toMatchObject({ kind: "answer", blocks: [{ value: 3 }] });
    const a = state.captain.find((m) => m.id === "a")!.routes![0] as { blocks: { type: string }[] };
    expect(a.blocks.map((b) => b.type)).toEqual(["text"]);
    expect((state.captain.find((m) => m.id === "b")!.routes![0] as { blocks: unknown[] }).blocks).toHaveLength(1);
  });
});

describe("blocks main writes inside its answer's text", () => {
  const checklist = { type: "checklist", label: "디자인 결정 2개 남음", items: [{ label: "로고", done: false }, { label: "색", done: false }] };

  it("a blocks fence in an answer's text is drawn as blocks, not shown as JSON", async () => {
    const text = "정할 디자인은 2개 남았어요.\n\n```blocks\n" + JSON.stringify(checklist) + "\n```";
    const raw = "```route\n" + JSON.stringify({ reply: "", routes: [{ kind: "answer", text }] }) + "\n```";
    const out = await applyRoutes("home", readFences(raw, "route").items[0].routes, "");
    expect(out).toEqual([{ kind: "answer", text: "정할 디자인은 2개 남았어요.", blocks: [checklist] }]);
  });

  it("a json fence holding a picture block is drawn too, and the blocks field keeps its own first", async () => {
    const table = { type: "table", columns: ["a"], rows: [["1"]] };
    const text = "표예요\n```json\n" + JSON.stringify(checklist) + "\n```";
    const out = await applyRoutes("home", [{ kind: "answer", text, blocks: [table] }], "");
    expect(out).toEqual([{ kind: "answer", text: "표예요", blocks: [table, checklist] }]);
  });

  it("plain json that is no block stays as code", async () => {
    const text = "설정이에요\n```json\n{\"type\":\"module\"}\n```";
    const out = await applyRoutes("home", [{ kind: "answer", text }], "");
    expect(out).toEqual([{ kind: "answer", text, blocks: [] }]);
  });
});

describe("work handed to another space or device", () => {
  const PC = "a".repeat(64);
  const spaces = () =>
    setState("spaces", [
      { id: "home", label: "개인", folder: "/Users/u/p", rules: "" },
      { id: "work", label: "회사", folder: "/Users/u/Work", rules: "" },
      { id: `h:${PC}:home`, label: "개인", folder: "C:/Users/u", rules: "", host: PC },
    ] as never);

  it("is made in the space the user named and its end comes back to the chat that handed it", async () => {
    spaces();
    const out = await applyRoutes("home", [{ kind: "new", title: "빌드 확인", task: "회사 레포 빌드 확인", space: "work" }], "회사 공간에서 빌드 확인해줘");
    const made = taskById((out[0] as { taskId: string }).taskId)!;
    expect(made.space).toBe("work");
    expect(made.cwd).toBe("/Users/u/Work");
    expect(made.reach ?? []).toEqual([]);
    setState("captain", [{ id: "c1", at: 1, space: "home", from: "captain", text: "", routes: out } as never]);
    expect(endChat(made)).toEqual({ project: undefined, space: "home" });
  });

  it("a device's space runs it on that device", async () => {
    spaces();
    const out = await applyRoutes("home", [{ kind: "new", title: "윈도우 빌드", task: "윈도우에서 빌드해 봐", space: `h:${PC}:home` }], "윈도우 PC에서 돌려줘");
    const id = (out[0] as { taskId: string }).taskId;
    expect(far.started).toEqual([[PC, expect.objectContaining({ id, host: PC, cwd: "~" }), expect.objectContaining({ id, hostSpace: "home", ask: "윈도우에서 빌드해 봐" })]]);
    expect(taskById(id)).toBeUndefined();
  });

  it("the Discord agent's chat for a channel that works on another device sends new work there, as the agent's", async () => {
    spaces();
    far.started.length = 0;
    setState("settings", "agent", { on: true, name: "메타몽", places: [{ channel: "777777", space: `h:${PC}:home` }] });
    setState("captain", [{ id: "m0", at: 1, space: "home", project: "@agent", from: "me", text: "빌드해", discord: { channel: "777777", message: "1" } } as never]);
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "빌드", task: "빌드해 봐" }], "빌드해");
    const id = (out[0] as { taskId: string }).taskId;
    expect(far.started).toEqual([[PC, expect.objectContaining({ id, host: PC, agent: { channel: "777777" } }), expect.objectContaining({ id, hostSpace: "home", agent: { channel: "777777" } })]]);
    far.started.length = 0;
    await applyRoutes("home~@agent", [{ kind: "new", title: "이어서", task: "테스트도" }], "", undefined, false);
    expect(far.started).toHaveLength(1);
  });

  it("the Discord agent's chat for a channel with no place keeps work here unless main names one", async () => {
    spaces();
    far.started.length = 0;
    setState("settings", "agent", { on: true, name: "메타몽" });
    setState("captain", [{ id: "m0", at: 1, space: "home", project: "@agent", from: "me", text: "x", discord: { channel: "888888", message: "1" } } as never]);
    const out = await applyRoutes("home~@agent", [{ kind: "new", title: "여기", task: "여기서" }], "여기서");
    expect(taskById((out[0] as { taskId: string }).taskId)?.space).toBe("home");
    expect(far.started).toEqual([]);
  });

  it("finds a device's space by id, and not one of a device switched off", () => {
    spaces();
    expect(elsewhere(`h:${PC}:home`, "home")?.host).toBe(PC);
    expect(elsewhere("개인", "work")?.id).toBe("home");
    expect(elsewhere("home", "home")).toBeUndefined();
    setState("settings", "hosts", [{ id: PC, name: "윈도우 PC", off: true }]);
    expect(elsewhere(`h:${PC}:home`, "home")).toBeUndefined();
  });

  it("main on its own (a job's end) keeps new work in its own space", async () => {
    spaces();
    const out = await applyRoutes("home", [{ kind: "new", title: "다음", task: "next", space: "work" }], "Fork x finished.", undefined, false);
    expect(taskById((out[0] as { taskId: string }).taskId)?.space).toBe("home");
  });
});
