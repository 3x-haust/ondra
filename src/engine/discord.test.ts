import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-ignore node types are not in this project: the test runs under node
import { reconcile } from "solid-js/store";
import * as messengers from "./messengers";
import * as far from "./far";
import * as native from "../lib/native";
import type { DiscordEvent, DiscordInteraction, DiscordMessage } from "../lib/native";
import { freshState, setState, state, taskById } from "../state/store";
import type { AgentSettings, CaptainMessage, Decision } from "../state/types";

const said = vi.hoisted(() => ({ hook: undefined as undefined | ((id: string) => void), endNote: undefined as undefined | ((t: { id: string; parentId?: string }) => string | undefined), thrown: [] as { text: string; space: string; note?: string; project?: string }[], prompts: [] as string[], answer: "" }));
vi.mock("./captain", async () => {
  const { setState } = await import("../state/store");
  return {
  AGENT_CHAT: "@agent",
  throwThought: (text: string, space: string, opts: { note?: string; project?: string; discord?: { channel: string; message: string; also?: string[] } } = {}) => {
    said.thrown.push({ text, space, note: opts.note, project: opts.project });
    const n = said.thrown.length;
    setState("captain", (l: CaptainMessage[]) => [...l, { id: `me${n}`, at: n, space, project: opts.project, from: "me", text, discord: opts.discord }, { id: `reply${n}`, at: n, space, project: opts.project, from: "captain", pending: true }]);
    return `reply${n}`;
  },
  onMainSaid: (fn: (id: string) => void) => ((said.hook = fn), () => (said.hook = undefined)),
  onJobEndNote: (fn: (t: { id: string }) => string | undefined) => ((said.endNote = fn), () => (said.endNote = undefined)),
  };
});
vi.mock("./aside", () => ({ oneShot: async (_s: string, _c: string, prompt: string) => (said.prompts.push(prompt), said.answer) }));

import { voiceTurn, askedLine, askPrompt, discordForm, formModal, pickButtons, BANTER, BURST, TYPING, PACE, firstFor, decided, calledIn, cleanText, DEFAULT_VOICE, digest, OTHERS_RULES, ownerNote, pickPrompt, postApprovals, unpinAnswered, openThreads, closeThreads, foldThreads, headLine, channelOf, askedWhere, sayOf, startAgent, stopAgent, talkPrompt, WATCH_WAYS } from "./discord";

const ways = { text: undefined as string | undefined };
const FOLLOW_UP = "- 내가 방금 말한 채널에서 5분 안에 주인이 이어서 하는 말은 나한테 하는 말로 받아";
const WATCH_REST = "- 서버에서 나를 안 부른 말은 보고만 있다가, 할 말 있을 때만 끼어들고 아니면 공감 리액션만 하거나 넘어가";

const BOT = "999";
const OWNER = "111";
const agent: AgentSettings = { on: true, name: "메타몽", ownerId: OWNER };
const pace0 = { ...PACE, think: [...PACE.think] as [number, number] };
const msg = (over: Partial<DiscordMessage> = {}): DiscordMessage => ({
  id: "m1", channel: "c1", guild: "g1", author: { id: "222", name: "지나가던사람", bot: false },
  content: "", mentions: [], files: [], at: "", ...over,
});

describe("how fast it writes", () => {
  it("its first message waits for reading, thinking and typing it, less the time the answer already took", () => {
    const p = { ...PACE };
    Object.assign(PACE, { read: 35, think: [1000, 1000], perChar: 110, first: 9000 });
    expect(firstFor("뭐함", "코딩함 ㅋㅋ", 0)).toBe(1730);
    expect(firstFor("뭐함", "코딩함 ㅋㅋ", 1000)).toBe(730);
    expect(firstFor("뭐함", "코딩함 ㅋㅋ", 5000)).toBe(0);
    expect(firstFor("x".repeat(500), "y".repeat(500), 0)).toBe(9000);
    Object.assign(PACE, p);
  });
});

describe("who it answers", () => {
  it("a DM, a mention, a reply to it, or its name; not the rest of the channel", () => {
    expect(calledIn(msg({ guild: null, content: "hi" }), agent, BOT)).toBe(true);
    expect(calledIn(msg({ content: `<@${BOT}> 뭐해` , mentions: [BOT] }), agent, BOT)).toBe(true);
    expect(calledIn(msg({ content: "ㅇㅇ", reply_to: BOT }), agent, BOT)).toBe(true);
    expect(calledIn(msg({ content: "메타몽 자냐" }), agent, BOT)).toBe(true);
    expect(calledIn(msg({ content: "오늘 점심 뭐 먹지" }), agent, BOT)).toBe(false);
  });

  it("reads its mention as its name, and keeps the files", () => {
    expect(cleanText(msg({ content: `<@${BOT}> PR 봐줘`, files: ["https://cdn/a.png"] }), agent, BOT)).toBe("메타몽 PR 봐줘\nhttps://cdn/a.png");
  });
});

describe("how it sounds", () => {
  it("tells main the voice, and to keep private details out of a channel others read", () => {
    const inChannel = ownerNote(msg(), agent);
    expect(inChannel).toContain(DEFAULT_VOICE);
    expect(inChannel).toContain("others read too");
    expect(ownerNote(msg({ guild: null }), agent)).not.toContain("others read too");
    expect(ownerNote(msg(), { ...agent, voice: "존댓말로 짧게" })).toContain("존댓말로 짧게");
  });

  it("reads each channel as its own talk: the jobs it knows there are this channel's, not another's", () => {
    setState("tasks", [
      { id: "tw", title: "온보딩 영상 다시 찍기", status: "done", createdAt: 1, entries: [], agent: { channel: "work-room" } },
      { id: "to", title: "omd 홍보 영상", status: "done", createdAt: 2, entries: [], agent: { channel: "general", room: "omd", thread: "th1", threadIn: "omd" } },
      { id: "tg", title: "omd 예시 바꾸기", status: "running", createdAt: 3, entries: [], agent: { channel: "general" } },
    ] as never);
    const note = ownerNote(msg({ channel: "general" }), agent);
    expect(note).toContain("Each channel is its own talk");
    expect(note).toContain('- tg "omd 예시 바꾸기" (running)\n- to "omd 홍보 영상" (done)');
    expect(note).not.toContain("온보딩");
    expect(ownerNote(msg({ channel: "th1" }), agent)).toContain('- to "omd 홍보 영상"');
  });

  it("sees what was said after their words, its own lines too, and lets an answered one pass", () => {
    const later = [msg({ id: "m2", author: { id: BOT, name: "메타몽", bot: true }, content: "역도" })];
    const p = talkPrompt(agent, "지수민", [], "아니 끝말잇기 계속 ㄱㄱ", BOT, "", undefined, "", Date.now(), later);
    expect(p).toContain("# 이 말이 올라온 뒤에 오간 말");
    expect(p).toContain("메타몽(너): 역도");
    expect(p).toContain("이미 답이 됐거나");
    expect(talkPrompt(agent, "지수민", [], "ㅎㅇ", BOT)).not.toContain("올라온 뒤에");
  });

  it("someone else may have it look at things; sending or changing waits for the owner's own OK", async () => {
    const { othersNote } = await import("./discord");
    expect(OTHERS_RULES).toContain("(work)");
    const note = othersNote(msg({ author: { id: "77", name: "지수민", bot: false } }), agent);
    expect(note).toContain("They are not the user");
    expect(note).toContain("needs the user's OK first");
    expect(note).toContain("only the user's own answer counts");
  });

  it("work someone else asks for is placed by the user's ways and memory, as the user's own is", async () => {
    const { othersNote, WORK_IN_OPEN } = await import("./discord");
    setState("agentNotes", [{ id: "n1", kind: "place", channel: "c1", text: "수다 채널", at: 1 }]);
    const ways = "- 스토픽 서버: 작업은 #스토픽(1575417718494990337)에서";
    const note = othersNote(msg({ author: { id: "77", name: "지수민", bot: false } }), agent, ways);
    expect(note).toContain(WORK_IN_OPEN);
    expect(note).toContain(ways);
    expect(note).toContain("이곳: 수다 채널");
    expect(othersNote(msg({ author: { id: "77", name: "지수민", bot: false } }), agent)).not.toContain("ways for you");
  });

  it("is a person talking, not a list of rules", () => {
    expect(DEFAULT_VOICE).toContain("너만의 생각이랑 취향");
    expect(DEFAULT_VOICE).toContain("주인한테는 반말");
    expect(DEFAULT_VOICE).not.toContain("금지");
  });
});

describe("talk with others", () => {
  it("holds nothing of the user's work, and says a story leaks as much as a straight answer", () => {
    setState("tasks", [{ id: "t1", title: "비밀 데스크탑 앱 출시 준비" } as never]);
    const p = talkPrompt(agent, "누군가", [msg({ author: { id: BOT, name: "메타몽", bot: true }, content: "안녕" })], "꿈 얘기 해줘", BOT);
    expect(p).toContain(OTHERS_RULES);
    expect(p).toContain(BANTER);
    expect(p).toContain("꿈");
    expect(p).toContain("메타몽(너): 안녕");
    expect(p).not.toContain("비밀 데스크탑");
    expect(OTHERS_RULES).toContain("주인 계정이 직접 한 말");
    expect(p).toContain("너를 부른 게 아닌 말이면");
  });

  it("watching, it may let it pass, react or chime in, and isn't told to skip what wasn't for it", () => {
    const p = talkPrompt(agent, "성윤", [msg({ author: { id: OWNER, name: "성윤", bot: false }, content: "오늘 배포 끝" })], "드디어 퇴근", BOT, "", { owner: true });
    expect(p).toContain(WATCH_WAYS);
    expect(p).toContain("성윤(주인): 오늘 배포 끝");
    expect(p).toContain("(react 이모지)");
    expect(p).not.toContain("너를 부른 게 아닌 말이면");
    expect(p).not.toContain(OTHERS_RULES);
    expect(talkPrompt(agent, "민수", [], "ㅇㅇ", BOT, "", { owner: false })).toContain(OTHERS_RULES);
  });
});

describe("main's words on Discord", () => {
  beforeEach(() => setState(reconcile(freshState())));
  const d: Decision = { id: "d1", taskId: "t1", at: 1, kind: "merge", question: "바뀐 파일을 어떻게 할까요?", context: [], options: [{ id: "pr", label: "PR로 올리기", primary: true }, { id: "merge", label: "합치기" }] };

  it("are its reply, its answers, and a question, as it would ask it", () => {
    setState("decisions", [d]);
    const m: CaptainMessage = { id: "c1", at: 1, space: "home", from: "captain", reply: "PR 올렸어", routes: [{ kind: "answer", text: "링크: https://x/pull/1", blocks: [] }, { kind: "ask", decisionId: "d1" }] };
    expect(sayOf(m, { d1: "남은 파일 PR로 올릴까 버릴까" })).toBe("PR 올렸어\n\n링크: https://x/pull/1\n\n남은 파일 PR로 올릴까 버릴까");
    expect(sayOf(m, { d1: "" })).toBe("PR 올렸어\n\n링크: https://x/pull/1");
    expect(sayOf(m)).toContain("바뀐 파일을 어떻게 할까요? (PR로 올리기 / 합치기)");
    expect(sayOf({ ...m, error: "모델이 바빠요" })).toContain("모델이 바빠요");
  });

  it("say one thing once, when the answer kept for the app tells the same in other words", () => {
    const said = (reply: string, text: string) => sayOf({ id: "c1", at: 1, space: "home", from: "captain", reply, routes: [{ kind: "answer", text, blocks: [] }] });
    const reply = "(one)\n아니요, 지금은 기본이 연간으로 되어 있어요. 결제 페이지를 열면 연간 탭이 먼저 선택돼요.\n월간이 먼저 열리는 경우는 두 가지예요:\n- 링크 끝에 ?billing=monthly 를 붙여서 들어온 경우\n- 이벤트 페이지(봄·가을)를 거쳐서 들어온 경우\n광고에서 월간부터 보여 주고 싶으시면 결제 페이지 링크에 ?billing=monthly 를 붙여서 쓰시면 돼요. 앱 안의 요금제 창도 기본은 연간이에요.";
    expect(said(reply, "결제 페이지(/pricing)와 앱 안 요금제 창은 둘 다 기본이 연간이에요(확인함, 12/18 기준 main 코드). 월간이 먼저 열리는 건 `?billing=monthly` 링크로 들어오거나 봄·가을 이벤트를 거쳐 들어온 경우뿐이에요. 배포된 사이트를 직접 열어 보지는 않았어요.")).toBe(reply);
    expect(said("윈도우용 설치 파일도 사이트에서 받으실 수 있어요. 폰 연결까지 되는지는 아직 직접 확인하지 못했어요. 폰 설정에 있는 QR을 PC 앱에서 찍으면 바로 이어지고, 확인되면 다시 말씀드릴게요.", "팀원분께 Windows 지원과 폰↔PC 연결 방법을 답했어요.")).not.toContain("답했어요.");
    expect(said("찾았어", "어제 오후에 올린 두 번째 영상이 마지막이고 그 뒤로 고친 건 없어")).toContain("두 번째 영상");
    expect(said("영상 다 만들었어요. 한 번 봐 주시고 고칠 곳 있으면 말씀해 주세요. 바로 고칠게요.", "[영상](/tmp/a.mp4)")).toContain("/tmp/a.mp4");
  });

  it("a question is said in its own voice from the app's wording, and a plain answer picks a choice", async () => {
    const p = askPrompt({ on: true, name: "메타몽" }, d, "Orbit 이슈 #49", "PR 올렸어");
    expect(p).toContain(DEFAULT_VOICE);
    expect(p).toContain("# 하던 일\nOrbit 이슈 #49");
    expect(p).toContain("- PR로 올리기 (이게 낫다고 봄)");
    expect(p).toContain("PR 올렸어");
    said.answer = "남은 거 PR로 올릴까 그냥 합칠까? 난 PR";
    expect(await askedLine(d, { on: true, name: "메타몽" })).toBe(said.answer);
    said.answer = "(skip)";
    expect(await askedLine(d, { on: true, name: "메타몽" }, undefined, "PR로 올릴까?")).toBe("");
    said.answer = "";
    expect(await askedLine(d, { on: true, name: "메타몽" }, "배포")).toBe("배포: 바뀐 파일을 어떻게 할까요? (PR로 올리기 / 합치기)");
    expect(pickPrompt(d, "그냥 합쳐")).toContain("pr: PR로 올리기 (1번)");
  });

  it("a question with things to fill in: menus for its choices, a popup for what is typed, the button sends it", () => {
    const f: Decision = { ...d, options: [{ id: "보내기", label: "보내기", primary: true }], form: [
      { id: "env", label: "배포 대상", kind: "choice", options: ["staging", "prod"], value: ["staging"], required: true },
      { id: "ok", label: "알림", kind: "check" },
      { id: "when", label: "날짜", kind: "date" },
      { id: "n", label: "동시 실행", kind: "number", min: 1, max: 8, unit: "개", value: 2 },
    ] };
    const rows = pickButtons(f) as any[];
    expect(rows).toHaveLength(3);
    expect(rows[0].components[0]).toMatchObject({ type: 3, custom_id: "ondra:field:d1:0", min_values: 1, max_values: 1 });
    expect(rows[0].components[0].options).toEqual([
      { label: "배포 대상: staging", value: "staging", default: true },
      { label: "배포 대상: prod", value: "prod", default: false },
    ]);
    expect(rows[1].components[0].options.map((o: any) => o.value)).toEqual(["yes", "no"]);
    expect(rows[2].components[0]).toMatchObject({ type: 2, label: "보내기", custom_id: "ondra:pick:d1:보내기" });
    const m = formModal(f, "보내기", discordForm(f)!.typed, { n: 2 }) as any;
    expect(m.custom_id).toBe("ondra:form:d1:보내기");
    expect(m.components.map((r: any) => r.components[0])).toEqual([
      { type: 4, custom_id: "f2", label: "날짜", style: 1, required: false, placeholder: "2026-01-31" },
      { type: 4, custom_id: "f3", label: "동시 실행 (개)", style: 1, required: false, value: "2", placeholder: "1–8 개" },
    ]);
    const done = pickButtons(f, "보내기") as any[];
    expect(done.every((r) => r.components.every((c: any) => c.disabled))).toBe(true);
    const p = askPrompt({ on: true, name: "메타몽" }, f);
    expect(p).toContain("메뉴와 버튼");
    expect(p).not.toContain("# 고를 수 있는 것");
  });

  it("a form too big for Discord's menus is asked in words, and the reply answers it", () => {
    const big: Decision = { ...d, options: [{ id: "보내기", label: "보내기" }], form: Array.from({ length: 6 }, (_, k) => ({ id: `t${k}`, label: `칸 ${k}`, kind: "text" as const })) };
    expect(discordForm(big)).toBeUndefined();
    expect(pickButtons(big)).toEqual([]);
    expect(askPrompt({ on: true, name: "메타몽" }, big)).toContain("답장 한 번에");
    expect(pickButtons(d).length).toBe(1);
  });

  it("the voice is a person, with no sample lines to copy, and holds none of the user's real work", () => {
    expect(DEFAULT_VOICE).not.toContain("너:");
    expect(DEFAULT_VOICE).not.toMatch(/Orbit|github\.com|#\d/);
  });

});

describe("the whole way round", () => {
  let emit: (ev: DiscordEvent) => void = () => {};
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("settings", "agent", structuredClone(agent));
    said.thrown = [];
    said.prompts = [];
    vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => {
      if (name === "discord") emit = fn as never;
      return () => {};
    });
    vi.spyOn(native, "discordTokenHas").mockResolvedValue(true);
    vi.spyOn(native, "discordStart").mockResolvedValue();
    vi.spyOn(native, "discordStop").mockResolvedValue();
    vi.spyOn(native, "discordTyping").mockResolvedValue();
    vi.spyOn(native, "discordHistory").mockResolvedValue([]);
    vi.spyOn(native, "discordSend").mockImplementation(async () => ["s1"]);
    vi.spyOn(native, "discordApi").mockImplementation(async () => ({ id: "b1" }));
    vi.spyOn(native, "discordInteractionReply").mockImplementation(async () => ({ id: "r1" }));
    vi.spyOn(native, "discordDelete").mockResolvedValue();
    vi.spyOn(native, "discordOwner").mockResolvedValue("444");
    vi.spyOn(native, "discordReact").mockResolvedValue();
    vi.spyOn(native, "discordUnreact").mockResolvedValue();
    vi.spyOn(native, "discordSaveFile").mockImplementation(async (url) => `/data/attachments/discord/${url.split("/").pop()!.split("?")[0]}`);
    BURST.ms = 0;
    TYPING.ms = 0;
    Object.assign(PACE, { read: 0, think: [0, 0], perChar: 0 });
    ways.text = undefined;
    vi.spyOn(native, "engineInfo").mockResolvedValue({ enginePath: null, engineVersion: null, dataDir: "/data", home: "/Users/me" });
    vi.spyOn(native, "fsRead").mockImplementation(async (path) => {
      if (path !== "/data/agent/AGENT.md" || ways.text === undefined) throw "파일이 없어요";
      return { text: ways.text, size: ways.text.length, binary: false, modified: 1 };
    });
  });
  afterEach(() => {
    stopAgent();
    vi.restoreAllMocks();
    Object.assign(PACE, pace0);
  });
  const ready = async () => {
    await startAgent();
    emit({ kind: "ready", id: BOT, name: "메타몽" });
  };

  const call = () => ({
    work: true as const, owner: OWNER, room: "c1", recent: [["어제 얘기한 거", "응, 로그인 쪽"]],
    message: msg({ id: "voice-1", channel: "c1", author: { id: OWNER, name: "성윤", bot: false }, content: "로그인 버그 고쳐줘" }),
  });

  it("takes a final voice request in the same agent chat, then speaks the reply and job result", async () => {
    await ready();
    BURST.ms = 60_000;
    setState("settings", "voiceLab", true);
    const speak = vi.spyOn(native, "labSpeak").mockResolvedValue(true);
    await voiceTurn(call());
    await voiceTurn(call());
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0]).toMatchObject({ text: "로그인 버그 고쳐줘", project: "@agent" });
    expect(said.thrown[0].note).toContain("live Discord call");
    expect(said.thrown[0].note).toContain("local clock");
    expect(said.thrown[0].note).toContain("Use available tools now");
    expect(said.thrown[0].note).toContain("Never read out private information");
    expect(said.thrown[0].note).not.toContain("already see you typing");
    expect(said.thrown[0].note).not.toContain("as a chat message");
    expect(said.thrown[0].note).not.toContain("Words like");
    expect(said.thrown[0].note).toContain("응, 로그인 쪽");
    expect(said.thrown[0].note).toContain("Ask first only before what can't be undone");
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "로그인 쪽 볼게", routes: [{ kind: "new", taskId: "t7" }] });
    setState("tasks", [{ id: "t7", title: "로그인 버그", entries: [], agent: { channel: "c1" } } as never]);
    said.hook?.("reply1");
    await vi.waitFor(() => expect(speak).toHaveBeenCalledWith("reply1", OWNER, "c1", "로그인 쪽 볼게", "voice-1"));
    setState("captain", (l) => [...l, { id: "result", at: 4, space: "home", project: "@agent", from: "captain", after: "t7", reply: "로그인 문제 고쳤어" }]);
    said.hook?.("result");
    await vi.waitFor(() => expect(speak).toHaveBeenCalledWith("result", OWNER, "c1", "로그인 문제 고쳤어", "voice-1"));
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("speaks a result with a source without copying a whole story into chat", async () => {
    await ready();
    setState("settings", "voiceLab", true);
    const speak = vi.spyOn(native, "labSpeak").mockResolvedValue(true);
    await voiceTurn(call());
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (m) => m.id === "reply1", { pending: false, routes: [{ kind: "answer", blocks: [], text: "첫 문단.\n다음 문단.\n[자료](https://example.org/book/)" }] });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(speak).toHaveBeenCalledWith("reply1", OWNER, "c1", "첫 문단.\n다음 문단.", "voice-1"));
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("a dismissed answer stays silent in both places and leaves the next request free", async () => {
    await ready();
    setState("settings", "voiceLab", true);
    const speak = vi.spyOn(native, "labSpeak").mockResolvedValue(null);
    await voiceTurn(call());
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "이미 지나간 얘기야" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(speak).toHaveBeenCalled());
    await voiceTurn({ ...call(), message: { ...call().message, id: "voice-2", content: "다른 일" } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("checks both owner identities and room before starting work", async () => {
    await ready();
    await voiceTurn(call());
    setState("settings", "voiceLab", true);
    await voiceTurn({ ...call(), owner: "222" });
    await voiceTurn({ ...call(), room: "elsewhere" });
    await voiceTurn({ ...call(), message: msg({ content: "주인인데 일 시킬게" }) });
    await voiceTurn({ ...call(), message: { ...call().message, guild: null } });
    expect(said.thrown).toEqual([]);
    expect(native.discordHistory).not.toHaveBeenCalled();
  });

  it("returns to text with no reply reference if the owner has left", async () => {
    await ready();
    setState("settings", "voiceLab", true);
    vi.spyOn(native, "labSpeak").mockResolvedValue(false);
    await voiceTurn(call());
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "결과 확인했어" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "결과 확인했어", undefined));
  });

  it("keeps a private message in the DM even during a call", async () => {
    await ready();
    setState("settings", "voiceLab", true);
    const speak = vi.spyOn(native, "labSpeak").mockResolvedValue(true);
    await voiceTurn({ ...call(), room: null, message: { ...call().message, channel: "private", id: "m7", guild: null } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].note).not.toContain("응, 로그인 쪽");
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "여기서만 말할게" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("private", "여기서만 말할게", undefined));
    expect(speak).not.toHaveBeenCalled();
  });

  it("offers the owner one call action for two Discord mentions in a text channel", async () => {
    setState("settings", "voiceLab", true);
    await ready();
    const events = ["채팅방  들어와봐", "음성 채팅방"].map((words, index) => msg({
      id: String(701 + index), channel: "301", guild: "888", at: new Date().toISOString(),
      author: { id: OWNER, name: "주인", bot: false }, content: `<@${BOT}> ${words}`, mentions: [BOT],
      voice: { joined: false, canJoin: true, same: false, mentioned: true },
    }));
    for (const message of events) emit({ kind: "message", message });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    const turn = said.thrown[0];
    expect(turn.text).toBe("메타몽 채팅방  들어와봐\n메타몽 음성 채팅방");
    expect(turn.note).toContain("join (connect");
    expect(turn.note).toContain('"mentioned":true');
    expect(state.captain.find((item) => item.from === "me")?.discord).toEqual({
      message: events[1].id, channel: events[1].channel, also: [events[0].id],
    });
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("keeps a newer mention's voice controls when a previous answer is on its way", async () => {
    setState("settings", "voiceLab", true);
    await ready();
    const send = (id: string, words: string) => emit({ kind: "message", message: msg({
      id, channel: "301", guild: "888", at: new Date().toISOString(),
      author: { id: OWNER, name: "주인", bot: false }, content: `<@${BOT}> ${words}`, mentions: [BOT],
      voice: { joined: false, canJoin: true, same: false, mentioned: true },
    }) });
    send("711", "채팅방 들어와봐");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    vi.useFakeTimers();
    try {
      send("712", "음성 채팅방");
      await vi.advanceTimersByTimeAsync(BURST.ms);
    } finally {
      vi.useRealTimers();
    }
    said.answer = "응 알았어";
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "무슨 방?" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(said.thrown[1].text).toBe("메타몽 음성 채팅방");
    expect(said.thrown[1].note).toContain("join (connect");
    expect(state.captain.filter((m) => m.from === "me")[1]?.discord?.message).toBe("712");
  });

  it("the user's words go to its own chat (not main), and its reply comes back to that message", async () => {
    await ready();
    emit({ kind: "message", message: msg({ id: "m9", author: { id: OWNER, name: "성윤", bot: false }, content: `<@${BOT}> 로그인 버그 고쳐줘`, mentions: [BOT] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toBe("메타몽 로그인 버그 고쳐줘");
    expect(said.thrown[0].project).toBe("@agent");
    expect(said.thrown[0].note).toContain("Discord");
    expect(said.thrown[0].note).toContain("Ask first only before what can't be undone");
    expect(said.thrown[0].note).toContain("You are the agent yourself, the one doing the work, not a relay");
    expect(said.thrown[0].note).toContain("never that you sent, handed or dispatched it");
    expect(native.discordTyping).toHaveBeenCalledWith("c1");
    expect(native.discordReact).not.toHaveBeenCalled();
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "ㅇㅋ 고치는 중", routes: [{ kind: "new", taskId: "t7" }] });
    setState("tasks", [{ id: "t7", title: "로그인 버그", entries: [], agent: { channel: "c1" } } as never]);
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "ㅇㅋ 고치는 중", undefined));
    expect(said.thrown[0].note).toContain(BANTER);
    setState("captain", (l) => [...l, { id: "main1", at: 3, space: "home", from: "captain", reply: "메인 답" }]);
    said.hook?.("main1");
    expect(said.endNote?.({ id: "t7" })).toContain("as the one who did it");
    expect(said.endNote?.({ id: "t7" })).toContain(DEFAULT_VOICE);
    expect(said.endNote?.({ id: "t7" })).toContain("server channel others read");
    expect(said.endNote?.({ id: "other" })).toBeUndefined();
    setState("captain", (l) => [...l, { id: "reply2", at: 4, space: "home", project: "@agent", from: "captain", after: "t7", reply: "다 고쳤어 PR #12" }]);
    said.hook?.("reply2");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "다 고쳤어 PR #12", undefined));
    expect(native.discordSend).not.toHaveBeenCalledWith(expect.anything(), "메인 답", expect.anything());
  });

  it("a job's end main said nothing about still reaches Discord: its own summary", async () => {
    await ready();
    setState("tasks", [{ id: "t10", title: "openwrt 대역 바꾸기", entries: [], status: "done", summary: "공유기 LAN을 10.77.0.0/24로 바꿨어요", agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "end10", at: 6, space: "home", project: "@agent", from: "captain", after: "t10", reply: "", routes: [] }]);
    said.hook?.("end10");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "공유기 LAN을 10.77.0.0/24로 바꿨어요", undefined));
  });

  it("work done in another channel: its end line is said there only; nothing stock is copied to where it was asked", async () => {
    await ready();
    setState("tasks", [{ id: "t8", title: "orbit 탭", entries: [], agent: { channel: "c1", room: "55555" } } as never]);
    const end = "orbit 탭 순서 고쳤어. 닫을 때 인덱스를 안 당겨서 꼬였던 거. PR https://github.com/3x-haust/orbit/pull/9";
    setState("captain", (l) => [...l, { id: "end8", at: 5, space: "home", project: "@agent", from: "captain", after: "t8", reply: end }]);
    said.hook?.("end8");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("55555", end, undefined));
    await new Promise((r) => setTimeout(r, 50));
    expect(native.discordSend).not.toHaveBeenCalledWith("c1", expect.anything());
  });

  it("a job's end line is said where the work was asked, never moved to their DM", async () => {
    await ready();
    vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path === "/users/@me/channels" ? { id: "dm1" } : { id: "x" }));
    emit({ kind: "message", message: msg({ id: "o1", content: "점심 뭐 먹지" }) });
    await new Promise((r) => setTimeout(r, 20));
    setState("tasks", [{ id: "tk", title: "카톡 답장 끄기", entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "endk", at: 5, space: "home", project: "@agent", from: "captain", after: "tk", reply: "(dm)\n카톡 대신 답 껐어" }]);
    said.hook?.("endk");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "카톡 대신 답 껐어", undefined));
    expect(native.discordSend).not.toHaveBeenCalledWith("dm1", expect.anything(), undefined);
    const { endNote } = await import("./discord");
    expect(endNote({ id: "tk" })).not.toContain("(dm)");
    expect(endNote({ id: "tk" })).toContain("never in their DM");
  });

  it("a job's security approval goes to the owner's DM word for word, with its buttons; gone from the app, they close", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path === "/users/@me/channels" ? { id: "dm1" } : { id: "a1" }));
    setState("tasks", [{ id: "t9", title: "홈 앱으로 윈도우 켜기", entries: [], agent: { channel: "c1" } } as never]);
    const d: Decision = { id: "d9", taskId: "t9", at: 1, kind: "ask", question: "보안 동작을 허용할까요? — com.apple.Home · 내 PC, 꺼짐 · press-action", options: [{ id: "yes", label: "허용", primary: true }, { id: "no", label: "거부" }], context: [], ui: { requestId: "r1", method: "confirm" } };
    setState("decisions", [d, { ...d, id: "d0", taskId: "mine" }]);
    await postApprovals();
    const sent = api.mock.calls.filter((c) => c[0] === "POST" && c[1] === "/channels/dm1/messages");
    expect(sent).toHaveLength(1);
    const body = sent[0][2] as { content: string; components: { components: { label: string; custom_id: string }[] }[] };
    expect(body.content).toContain("홈 앱으로 윈도우 켜기\n보안 동작을 허용할까요? — com.apple.Home · 내 PC, 꺼짐 · press-action");
    expect(body.components[0].components.map((b) => b.label)).toEqual(["허용", "거부"]);
    expect(said.prompts.join("\n")).not.toContain("보안 동작");
    expect(api).toHaveBeenCalledWith("PUT", "/channels/dm1/messages/pins/a1");
    expect(state.settings.agent?.pins).toEqual([{ decision: "d9", channel: "dm1", message: "a1" }]);
    await postApprovals();
    expect(api.mock.calls.filter((c) => c[0] === "POST" && c[1] === "/channels/dm1/messages")).toHaveLength(1);
    setState("decisions", []);
    await postApprovals();
    expect(api).toHaveBeenLastCalledWith("PATCH", "/channels/dm1/messages/a1", { components: [expect.objectContaining({ components: [expect.objectContaining({ disabled: true }), expect.objectContaining({ disabled: true })] })] });
    await unpinAnswered();
    expect(api).toHaveBeenCalledWith("DELETE", "/channels/dm1/messages/pins/a1");
    expect(state.settings.agent?.pins).toEqual([]);
  });

  it("someone written as @name is tagged, and whoever a line tags is notified", async () => {
    await ready();
    emit({ kind: "message", message: msg({ id: "p1", author: { id: "783", name: "정원", user: "jeongwon0047", bot: false }, content: "ㅎㅇ" }) });
    const { tagged, allowed } = await import("./discordPeople");
    expect(tagged("@정원아 나와")).toEqual({ text: "<@783>아 나와", pings: ["783"] });
    expect(tagged("@jeongwon0047 안 나오면 계속 부름").text).toBe("<@783> 안 나오면 계속 부름");
    expect(tagged("메일은 a@정원 `@정원`").text).toBe("메일은 a@정원 `@정원`");
    expect(tagged("@everyone 다 나와").pings).toEqual([]);
    expect(allowed([])).toEqual({ parse: [] });
    expect(allowed(["783"])).toEqual({ parse: [], users: ["783"] });
    said.answer = "@정원 야 나와봐";
    emit({ kind: "message", message: msg({ id: "p2", author: { id: "333", name: "지수민", bot: false }, content: `<@${BOT}> 정원이 불러봐`, mentions: [BOT] }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "<@783> 야 나와봐", undefined, ["783"]));
  });

  it.each(["", "(one)\n"])("reports platform rejections without leaking the file path %s", async (prefix) => {
    await ready();
    vi.spyOn(native, "farStat").mockResolvedValue({ size: 10645669, modified: 1, dir: false });
    const one = vi.spyOn(native, "discordSendFile").mockRejectedValue("413 /private/clip.mp4");
    const many = vi.spyOn(native, "discordSendFiles").mockRejectedValue("413 /private/clip.mp4");
    setState("tasks", [{ id: "vid", title: "영상", entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "finish-video", at: 5, space: "home", project: "@agent", from: "captain", after: "vid", reply: prefix + "[영상](/private/clip.mp4)" }]);
    said.hook?.("finish-video");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "첨부 실패 · 메신저의 파일 용량 제한을 넘었어요."));
    expect(prefix ? many : one).toHaveBeenCalledOnce();
  });

  const group = "tg:-100~41";
  const mergeAsk = (): Decision => ({ id: "dm1q", taskId: "tg1", at: 1, kind: "merge", question: "PR #58 머지할까요?", options: [{ id: "merge-pr", label: "머지하기", primary: true }, { id: "keep", label: "그대로 두기" }], context: [] });
  const posts = (api: { mock: { calls: unknown[][] } }, to: string) => api.mock.calls.filter((c) => c[0] === "POST" && c[1] === `/channels/${to}/messages`);

  it("a question from work asked in a messenger group goes to the owner's DM there, never to the group", async () => {
    vi.spyOn(messengers, "ownerDms").mockResolvedValue([{ via: "telegram", id: "tg:77" }]);
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async () => ({ id: "q1" }));
    setState("tasks", [{ id: "tg1", title: "요금 개편", entries: [], agent: { channel: group, quiet: true, flat: true, thread: "", threadIn: group } } as never]);
    setState("decisions", [mergeAsk()]);
    await vi.waitFor(() => expect(posts(api, "tg:77")).toHaveLength(1), { timeout: 5000 });
    expect(posts(api, group)).toHaveLength(0);
    expect(JSON.stringify(posts(api, "tg:77")[0][2])).toContain("PR #58 머지할까요?");
    expect(state.decisions[0].posted).toBe("tg:77");
  });

  it("a question in its own reply to a messenger group moves to the DM, and the rest stays in the group", async () => {
    vi.spyOn(messengers, "ownerDms").mockResolvedValue([{ via: "telegram", id: "tg:77" }]);
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async () => ({ id: "q1" }));
    setState("tasks", [{ id: "tg1", title: "요금 개편", entries: [], agent: { channel: group, quiet: true, flat: true, thread: "", threadIn: group } } as never]);
    setState("decisions", [mergeAsk()]);
    setState("captain", (l) => [...l, { id: "endg", at: 5, space: "home", project: "@agent", from: "captain", after: "tg1", reply: "다 됐어요", routes: [{ kind: "ask", decisionId: "dm1q" }] } as never]);
    said.hook?.("endg");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith(group, "다 됐어요", undefined));
    await vi.waitFor(() => expect(posts(api, "tg:77")).toHaveLength(1));
    expect(posts(api, group)).toHaveLength(0);
  });

  it("with no DM linked anywhere, a messenger question still shows where the work was asked", async () => {
    vi.spyOn(messengers, "ownerDms").mockResolvedValue([]);
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path === "/users/@me/channels" ? undefined : { id: "q1" }));
    setState("settings", "agent", "ownerId", "no-dm");
    setState("tasks", [{ id: "tg1", title: "요금 개편", entries: [], agent: { channel: group, quiet: true, flat: true, thread: "", threadIn: group } } as never]);
    setState("decisions", [mergeAsk()]);
    await vi.waitFor(() => expect(posts(api, group)).toHaveLength(1), { timeout: 5000 });
  });

  it("pictures of a job that ran on another device are brought from it before they go up", async () => {
    await ready();
    vi.spyOn(native, "farStat").mockResolvedValue(null);
    const fetched = vi.spyOn(far, "fetchFile").mockImplementation(async (_h, p) => `/data/attachments/remote/${p.split("/").pop()}`);
    const files = vi.spyOn(native, "discordSendFiles").mockResolvedValue(["f2"]);
    setState("tasks", [{ id: "tfar", title: "시안", host: "h1", entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "endf", at: 5, space: "home", project: "@agent", from: "captain", after: "tfar", reply: "(one)\n다 됐어요\n![](/Users/w/after.png)\n![](/Users/w/estimate.png)" }]);
    said.hook?.("endf");
    await vi.waitFor(() => expect(files).toHaveBeenCalledWith("c1", ["/data/attachments/remote/after.png", "/data/attachments/remote/estimate.png"], "다 됐어요", []));
    expect(fetched).toHaveBeenCalledWith("h1", "/Users/w/after.png");
  });

  it("a device that restarts while its files are being brought still gets them all into the message", async () => {
    await ready();
    const H = "f".repeat(64);
    const { onPeer } = await import("./hosts");
    const peer = (state: string, reason?: string) => onPeer({ ev: "peer", peer: H, state, ...(reason ? { reason } : {}) });
    let up = true;
    const asked: string[] = [];
    vi.spyOn(native, "farStat").mockResolvedValue(null);
    vi.spyOn(native, "farCached").mockResolvedValue(null);
    vi.spyOn(native, "farPut").mockImplementation(async (_k, name) => `/data/attachments/remote/${name}`);
    vi.spyOn(native, "remoteCmd").mockImplementation(async (cmd) => {
      const d = (cmd as { data?: { t?: string; seq: number; fn: string } }).data;
      if (d?.t !== "call") return;
      asked.push(d.fn);
      if (!up) return;
      const value = d.fn === "far.stat" ? { size: 3, modified: 7, dir: false } : { size: 3, modified: 7, data: "YWJj" };
      queueMicrotask(() => onPeer({ ev: "peer-msg", peer: H, data: { t: "ret", seq: d.seq, value } }));
    });
    const files = vi.spyOn(native, "discordSendFiles").mockResolvedValue(["f3"]);
    setState("settings", "hosts", [{ id: H, name: "Studio" }]);
    peer("ok");
    up = false;
    setState("tasks", [{ id: "tre", title: "목록", host: H, entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "endre", at: 5, space: "home", project: "@agent", from: "captain", after: "tre", reply: "(one)\n목록 나왔어요\n![](/Users/w/Application Support/list.png)\n[엑셀](/Users/w/Application Support/list.xlsx)\n[묶음](/Users/w/Application Support/all.zip)" }]);
    said.hook?.("endre");
    await vi.waitFor(() => expect(asked).toEqual(["far.stat"]));
    peer("closed", "timed out");
    await new Promise((r) => setTimeout(r, 20));
    expect(files).not.toHaveBeenCalled();
    expect(native.discordSend).not.toHaveBeenCalled();
    up = true;
    peer("ok");
    await vi.waitFor(() => expect(files).toHaveBeenCalled());
    const [channel, paths, text] = files.mock.calls[0];
    expect(channel).toBe("c1");
    expect(paths.map((x) => x.split(".").pop()).sort()).toEqual(["png", "xlsx", "zip"]);
    expect(text).toBe("목록 나왔어요\n\n엑셀\n묶음");
  });

  it("pictures in its replies go up as pictures, not as their path", async () => {
    await ready();
    vi.spyOn(native, "discordSendFile").mockResolvedValue(["f1"]);
    setState("tasks", [{ id: "tp", title: "탭", entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "endp", at: 5, space: "home", project: "@agent", from: "captain", after: "tp", reply: "고친 화면 ![](/tmp/after.png)" }]);
    said.hook?.("endp");
    await vi.waitFor(() => expect(native.discordSendFile).toHaveBeenCalledWith("c1", "/tmp/after.png"));
    expect(native.discordSend).toHaveBeenCalledWith("c1", "고친 화면", undefined);
  });

  it("a reply marked to go as one: its lines stay one message and its pictures go with it as their caption", async () => {
    await ready();
    const files = vi.spyOn(native, "discordSendFiles").mockResolvedValue(["f2"]);
    vi.spyOn(native, "discordSendFile").mockResolvedValue(["f1"]);
    setState("tasks", [{ id: "tq", title: "시안", entries: [], agent: { channel: "c1" } } as never]);
    setState("captain", (l) => [...l, { id: "endq", at: 5, space: "home", project: "@agent", from: "captain", after: "tq", reply: "(one)\n시안 나왔어요\n두 개 붙였어요 ![](/tmp/a.png) ![](/tmp/b.mp4)" }]);
    said.hook?.("endq");
    await vi.waitFor(() => expect(files).toHaveBeenCalled());
    expect(files).toHaveBeenCalledWith("c1", ["/tmp/a.png", "/tmp/b.mp4"], "시안 나왔어요\n두 개 붙였어요", []);
    expect(native.discordSendFile).not.toHaveBeenCalled();
    expect(native.discordSend).not.toHaveBeenCalled();
    said.answer = "(one)\n안녕하세요\n반가워요";
    emit({ kind: "message", message: msg({ id: "q2", content: `<@${BOT}> 안녕`, mentions: [BOT] }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalled());
    expect(vi.mocked(native.discordSend).mock.calls).toEqual([["c1", "안녕하세요\n반가워요", undefined]]);
  });

  it("the end line of a job is written with the ways in view, so a line for that place can shape it", async () => {
    ways.text = "- 텔레그램 가족 그룹에서는 한 메시지로 묶어서 보내";
    await ready();
    emit({ kind: "message", message: msg({ id: "w1", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 안녕" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("tasks", [{ id: "tw", title: "시안", entries: [], agent: { channel: "c1" } } as never]);
    expect(said.endNote?.({ id: "tw" })).toContain("가족 그룹에서는 한 메시지로 묶어서 보내");
    expect(said.endNote?.({ id: "tw" })).toContain("(one)");
  });

  it("lines said in a row are one request, answered once, at the last", async () => {
    BURST.ms = 60;
    await ready();
    const say = (id: string, content: string) => emit({ kind: "message", message: msg({ id, guild: null, author: { id: OWNER, name: "성윤", bot: false }, content }) });
    say("a1", "아니");
    say("a2", "주인 말 들어야지");
    say("a3", "장난하냐");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(said.thrown).toHaveLength(1);
    expect(said.thrown[0].text).toBe("아니\n주인 말 들어야지\n장난하냐");
    expect(native.discordReact).not.toHaveBeenCalled();
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "ㅇㅋ 알겠어" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "ㅇㅋ 알겠어", undefined));
  });

  it("what they say while it answers is taken into that answer, and goes on its own only when it asks for more", async () => {
    BURST.ms = 30;
    await ready();
    const say = (id: string, content: string) => emit({ kind: "message", message: msg({ id, guild: null, author: { id: OWNER, name: "성윤", bot: false }, content }) });
    say("h1", "dlfdjsk");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    say("h2", "일어나");
    await new Promise((r) => setTimeout(r, 80));
    expect(said.thrown).toHaveLength(1);
    said.answer = "ㅇ 깼어";
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "ㅇ 깼어\n\n고친 거 맞지? ㅋㅋ" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "ㅇ 깼어", undefined));
    expect(said.prompts[said.prompts.length - 1]).toContain("<added>\n일어나\n</added>");
    await new Promise((r) => setTimeout(r, 50));
    expect(said.thrown).toHaveLength(1);
    say("h3", "멈춰봐");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    say("h4", "그리고 그 PR 머지해");
    await new Promise((r) => setTimeout(r, 80));
    said.answer = "ㅇㅋ 멈춤\n(more)";
    setState("captain", (m) => m.id === "reply2", { pending: false, reply: "ㅇㅋ 멈춤" });
    said.hook?.("reply2");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(3));
    expect(said.thrown[2].text).toBe("그리고 그 PR 머지해");
    expect(native.discordSend).toHaveBeenCalledWith("c1", "ㅇㅋ 멈춤", "h3");
  });

  it("an answer it wrote while another of its own went out there first is looked at again: what's left, or nothing", async () => {
    await ready();
    const snow = (ms: number) => ((BigInt(ms) - 1_420_070_400_000n) << 22n).toString();
    emit({ kind: "message", message: msg({ id: "w1", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: "이유 찾아봐" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    vi.mocked(native.discordHistory).mockResolvedValue([msg({ id: snow(Date.now()), guild: null, author: { id: BOT, name: "메타몽", bot: true }, content: "아까 안 된 건 펑만 쳐서임", at: new Date().toISOString() })]);
    said.answer = "(skip)";
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "펑만 치고 변신을 안 했었어" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(said.prompts.some((p) => p.includes("<about-to-say>\n펑만 치고 변신을 안 했었어") && p.includes("메타몽(너): 아까 안 된 건 펑만 쳐서임"))).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(native.discordSend).not.toHaveBeenCalled();
    emit({ kind: "message", message: msg({ id: "w2", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: "프사는" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    said.answer = "프사도 이제 바뀜";
    setState("captain", (m) => m.id === "reply2", { pending: false, reply: "펑만 쳐서 그랬어\n\n프사도 이제 바뀜" });
    said.hook?.("reply2");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "프사도 이제 바뀜", undefined));
    expect(native.discordSend).toHaveBeenCalledTimes(1);
  });

  it("the thinking it writes before its decision is never posted", async () => {
    await ready();
    ways.text = "- 내가 방금 말한 채널에서 1분 안에 주인이 이어서 하는 말은 나한테 하는 말로 받아";
    said.answer = "The owner spoke within 1 minute after my message in this channel, so it's addressed to me. It's also a request to do something, so take.\n\n(take)";
    emit({ kind: "message", message: msg({ id: "k1", author: { id: OWNER, name: "성윤", bot: false }, content: "카톡답장 꺼줘" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toBe("카톡답장 꺼줘");
    said.answer = "Not for me, just chatting.\n(skip)";
    emit({ kind: "message", message: msg({ id: "k2", author: { id: "222", name: "정원", bot: false }, content: "ㅋㅋ" }) });
    await new Promise((r) => setTimeout(r, 80));
    expect(native.discordSend).not.toHaveBeenCalled();
    said.answer = "The user is just joking, a short reply fits.\nㅋㅋㅋ 뭐래";
    emit({ kind: "message", message: msg({ id: "k3", author: { id: "222", name: "정원", bot: false }, content: `<@${BOT}> 바보`, mentions: [BOT] }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledTimes(1));
    expect(vi.mocked(native.discordSend).mock.calls[0][1]).toBe("ㅋㅋㅋ 뭐래");
    expect(decided("ㅇㅇ\n잔다")).toBe("ㅇㅇ\n잔다");
    expect(decided("(skip)")).toBe("(skip)");
  });

  it("someone else's lines in a row are one thing said, answered once; what they add meanwhile is taken in", async () => {
    BURST.ms = 60;
    await ready();
    ways.text = "- 서버에서 나를 안 부른 말은 보고만 있다가 끼어들고 싶을 때만 말해";
    const say = (id: string, content: string) => emit({ kind: "message", message: msg({ id, author: { id: "333", name: "지수민", bot: false }, content: id === "q1" ? `<@${BOT}> ${content}` : content, mentions: id === "q1" ? [BOT] : [] }) });
    said.answer = "ㅋㅋㅋ 서운해하지 마";
    say("q1", "시발 왜");
    say("q2", "날 골라야지 미친놈아");
    say("q3", "존나 서운해");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledTimes(1));
    expect(said.prompts).toHaveLength(1);
    expect(said.prompts[0]).toContain("시발 왜\n날 골라야지 미친놈아\n존나 서운해");
    await new Promise((r) => setTimeout(r, 120));
    expect(native.discordSend).toHaveBeenCalledTimes(1);
  });

  it("two replies in one channel go out one after the other, not mixed", async () => {
    const { PACE } = await import("./discord");
    const pace = { ...PACE };
    Object.assign(PACE, { base: 20, perChar: 0, most: 20 });
    await ready();
    emit({ kind: "message", message: msg({ id: "s1", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: "하나" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "가\n\n나\n\n다" });
    said.hook?.("reply1");
    setState("captain", (l) => [...l, { id: "endq", at: 9, space: "home", project: "@agent", from: "captain", after: "tq", reply: "라\n\n마" }]);
    setState("tasks", [{ id: "tq", title: "x", entries: [], agent: { channel: "c1" } } as never]);
    said.hook?.("endq");
    await vi.waitFor(() => expect(vi.mocked(native.discordSend).mock.calls.map((c) => c[1])).toEqual(["가", "나", "다", "라", "마"]), { timeout: 3000 });
    Object.assign(PACE, pace);
  });

  it("nothing said in between: a plain line; someone spoke in between: a reply to their message", async () => {
    await ready();
    emit({ kind: "message", message: msg({ id: "q1", author: { id: OWNER, name: "성윤", bot: false }, content: `<@${BOT}> 오늘 뭐함`, mentions: [BOT] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    emit({ kind: "message", message: msg({ id: "x1", author: { id: "222", name: "정원", bot: false }, content: "ㅋㅋ" }) });
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "코딩함" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "코딩함", "q1"));
  });

  it("while they are still typing it waits for the rest", async () => {
    BURST.ms = 150;
    TYPING.ms = 500;
    await ready();
    const say = (id: string, content: string) => emit({ kind: "message", message: msg({ id, guild: null, author: { id: OWNER, name: "성윤", bot: false }, content }) });
    say("t1", "tq");
    await vi.waitFor(() => expect(native.discordTyping).toHaveBeenCalledWith("c1"), { interval: 5 });
    emit({ kind: "typing", channel: "c1", user: OWNER });
    await new Promise((r) => setTimeout(r, 250));
    expect(said.thrown).toHaveLength(0);
    say("t2", "ㅅㅂ");
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toBe("tq\nㅅㅂ");
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "ㅇㅋ" });
    said.hook?.("reply1");
    say("t3", "ㅇㅇ");
    emit({ kind: "typing", channel: "c1", user: "222" });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
  });

  it("a picture sent with the words is saved and attached, so it is seen, not a link", async () => {
    await ready();
    const url = "https://cdn.discordapp.com/attachments/1/2/shot.png?ex=1&is=2&hm=3";
    emit({ kind: "message", message: msg({ id: "p1", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: `<@${BOT}>`, mentions: [BOT], files: [url] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(native.discordSaveFile).toHaveBeenCalledWith(url);
    expect(said.thrown[0].text).toBe("메타몽\n\n첨부한 파일:\n- /data/attachments/discord/shot.png");
    expect(said.thrown[0].text).not.toContain("cdn.discordapp.com");
  });

  it("a picture that can't be saved stays as its link", async () => {
    vi.spyOn(native, "discordSaveFile").mockRejectedValue("404");
    await ready();
    emit({ kind: "message", message: msg({ id: "p2", guild: null, author: { id: OWNER, name: "성윤", bot: false }, content: "이거 봐", files: ["https://cdn.discordapp.com/x.png"] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toBe("이거 봐\nhttps://cdn.discordapp.com/x.png");
  });

  const owner = { id: OWNER, name: "성윤", bot: false };

  it("every request starts fresh, so the channel's last lines come with it", async () => {
    vi.spyOn(native, "discordHistory").mockResolvedValue([
      msg({ id: "h1", author: { id: BOT, name: "메타몽", bot: true }, content: "이제 연달아 보내면 묶어서 답할게", at: new Date().toISOString() }),
      msg({ id: "h2", author: owner, content: "ㅇ", at: new Date().toISOString() }),
    ]);
    await ready();
    emit({ kind: "message", message: msg({ id: "m9", author: owner, content: "메타몽 대답을 해야지" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    const note = said.thrown[0].note ?? "";
    expect(note).toContain("<recent-talk>");
    expect(note).toContain("메타몽(너): 이제 연달아 보내면 묶어서 답할게");
    expect(note).toContain("성윤(주인): ㅇ");
  });
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const asked = async () => {
    await ready();
    emit({ kind: "message", message: msg({ id: "m1", author: owner, content: "메타몽 Orbit 어때" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (l) => l.map((m) => (m.id === "reply1" ? { ...m, pending: false, reply: "Orbit 릴리즈할까?" } : m)));
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "Orbit 릴리즈할까?", undefined));
    await settle();
    emit({ kind: "message", message: msg({ id: "m2", author: owner, content: "릴리즈해" }) });
  };

  it("with no ways of the user's own, their answer right after it spoke still needs a mention", async () => {
    await asked();
    await settle();
    expect(said.thrown).toHaveLength(1);
    expect(said.prompts).toHaveLength(0);
    expect(said.thrown[0].note).toContain("/data/agent/AGENT.md");
    expect(said.thrown[0].note).toContain("(empty: only the usual way)");
  });

  it("with a way of the user's own, their words right after it spoke are looked at, and taken as a request", async () => {
    ways.text = FOLLOW_UP;
    vi.spyOn(native, "discordHistory").mockResolvedValue([msg({ id: "m0", author: { id: BOT, name: "메타몽", bot: true }, content: "Orbit 릴리즈할까?", at: new Date().toISOString() })]);
    said.answer = "(take)";
    await asked();
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(said.thrown[1].text).toBe("릴리즈해");
    expect(said.prompts[0]).toContain(FOLLOW_UP);
    expect(said.prompts[0]).toContain("(방금) 메타몽(너): Orbit 릴리즈할까?");
    expect(said.prompts[0]).toContain("(take)");
    expect(said.thrown[1].note).toContain(FOLLOW_UP);
  });

  it("watching: talk not for it gets nothing, a reaction or a line, never main; a call still gets main", async () => {
    ways.text = WATCH_REST;
    await ready();
    said.answer = "(skip)";
    emit({ kind: "message", message: msg({ id: "m1", author: owner, content: "점심 뭐 먹지" }) });
    await vi.waitFor(() => expect(said.prompts).toHaveLength(1));
    expect(said.prompts[0]).toContain(WATCH_WAYS);
    expect(said.prompts[0]).toContain(WATCH_REST);
    await settle();
    said.answer = "(react 😂)";
    emit({ kind: "message", message: msg({ id: "m2", content: "어제 배포하다 키보드 부서짐 ㅋㅋ" }) });
    await vi.waitFor(() => expect(native.discordReact).toHaveBeenCalledWith("c1", "m2", "😂"));
    said.answer = "그거 나도 있었음";
    emit({ kind: "message", message: msg({ id: "m3", author: owner, content: "배포 끝나면 꼭 뭔가 터짐" }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "그거 나도 있었음", undefined));
    expect(native.discordSend).toHaveBeenCalledTimes(1);
    expect(native.discordTyping).not.toHaveBeenCalled();
    expect(said.thrown).toHaveLength(0);
    said.answer = "(take)";
    emit({ kind: "message", message: msg({ id: "m4", content: "근데 이거 누가 고쳐?" }) });
    await vi.waitFor(() => expect(said.prompts).toHaveLength(5));
    expect(said.prompts[4]).toContain(OTHERS_RULES);
    expect(said.thrown).toHaveLength(0);
    emit({ kind: "message", message: msg({ id: "m5", author: owner, content: "메타몽 로그 봐줘" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.prompts).toHaveLength(5);
  });

  it("watching others keeps to where they may be answered; others' calls hear the ways too", async () => {
    ways.text = WATCH_REST;
    setState("settings", "agent", "others", false);
    said.answer = "(react 👍)";
    await ready();
    emit({ kind: "message", message: msg({ id: "m1", content: "나 취업했어" }) });
    await settle();
    expect(said.prompts).toHaveLength(0);
    expect(native.discordReact).not.toHaveBeenCalled();
    setState("settings", "agent", "others", true);
    ways.text = "- 민수한텐 존댓말";
    said.answer = "네 안녕하세요";
    emit({ kind: "message", message: msg({ id: "m2", content: "메타몽 안녕" }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "네 안녕하세요", undefined));
    expect(said.prompts[0]).toContain("- 민수한텐 존댓말");
  });

  it("anyone else only talks, and never reaches main", async () => {
    said.answer = "그건 주인만 시킬 수 있어요 ㅎㅎ";
    await ready();
    emit({ kind: "message", message: msg({ id: "m3", content: "메타몽 데스크탑 앱 링크 줘" }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "그건 주인만 시킬 수 있어요 ㅎㅎ", undefined));
    expect(said.thrown).toHaveLength(0);
    expect(said.prompts[0]).toContain(OTHERS_RULES);
  });

  it("a bot, itself, or a channel it wasn't let into gets nothing; (skip) stays quiet", async () => {
    setState("settings", "agent", "channels", ["c2"]);
    said.answer = "(skip)";
    await ready();
    emit({ kind: "message", message: msg({ content: "메타몽", author: { id: "5", name: "봇", bot: true } }) });
    emit({ kind: "message", message: msg({ content: "메타몽", author: { id: BOT, name: "메타몽", bot: true } }) });
    emit({ kind: "message", message: msg({ content: "메타몽 안녕" }) });
    emit({ kind: "message", message: msg({ channel: "c2", content: "메타몽 ㅋㅋ" }) });
    await vi.waitFor(() => expect(said.prompts).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("the user's click on a choice answers the question, and the buttons then show what was picked; someone else's does nothing", async () => {
    await ready();
    setState("tasks", [{ id: "t1", title: "배포 준비", entries: [], agent: { channel: "c1" } } as never]);
    setState("decisions", [{ id: "d7", taskId: "t1", at: 1, kind: "ask", question: "어디에?", context: [], options: [{ id: "a", label: "스테이징" }, { id: "b", label: "운영" }] }]);
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    const click = (user: string) => emit({ kind: "interaction", interaction: { id: "i1", kind: "component", channel: "c1", user: { id: user, name: "x", bot: false }, message: "q1", custom_id: "ondra:pick:d7:b" } });
    click("222");
    await new Promise((r) => setTimeout(r, 30));
    expect(decide).not.toHaveBeenCalled();
    click(OWNER);
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d7", "b"));
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/q1", expect.anything()));
    const rows = (vi.mocked(native.discordApi).mock.calls.find((c) => c[0] === "PATCH")![2] as any).components;
    expect(rows[0].components.every((b: any) => b.disabled)).toBe(true);
    expect(rows[0].components.find((b: any) => b.style === 3).label).toBe("운영");
    expect(said.thrown).toHaveLength(0);
  });

  it("a form on Discord: picks in its menus are kept, the popup's words join them, and a needed one left empty holds it", async () => {
    await ready();
    const modals = vi.spyOn(native, "discordModalSet").mockResolvedValue(undefined);
    setState("tasks", [{ id: "t1", title: "배포 준비", entries: [], agent: { channel: "c1" } } as never]);
    setState("decisions", [{ id: "d8", taskId: "t1", at: 1, kind: "ask", question: "배포 전에 알려 주세요", context: [], options: [{ id: "보내기", label: "보내기" }], form: [
      { id: "env", label: "배포 대상", kind: "choice", options: ["staging", "prod"], required: true },
      { id: "memo", label: "메모", kind: "text", required: true },
      { id: "n", label: "동시 실행", kind: "number", unit: "개" },
    ] }]);
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    const on = (x: object) => emit({ kind: "interaction", interaction: { id: "i9", channel: "c1", user: { id: OWNER, name: "x", bot: false }, message: "q9", ...x } as never });
    await vi.waitFor(() => expect(modals).toHaveBeenCalledWith("ondra:pick:d8:보내기", expect.objectContaining({ custom_id: "ondra:form:d8:보내기" })), { timeout: 5000 });
    on({ kind: "component", custom_id: "ondra:field:d8:0", values: ["prod"] });
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/q9", expect.anything()));
    on({ kind: "modal", custom_id: "ondra:form:d8:보내기", fields: { f1: " ", f2: "4" } });
    await vi.waitFor(() => expect(native.discordInteractionReply).toHaveBeenCalledWith("i9", expect.objectContaining({ content: "'메모'을(를) 채워 주세요", flags: 64 }), true));
    expect(decide).not.toHaveBeenCalled();
    on({ kind: "modal", custom_id: "ondra:form:d8:보내기", fields: { f1: "오늘 저녁", f2: "4" } });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d8", "보내기", { env: "prod", memo: "오늘 저녁", n: 4 }));
  });

  it("a password on Discord goes in only through its popup: no 직접 답하기, never prefilled or kept, words aren't it", async () => {
    await ready();
    const modals = vi.spyOn(native, "discordModalSet").mockResolvedValue(undefined);
    setState("tasks", [{ id: "t1", title: "키체인 열기", entries: [], agent: { channel: "c1" } } as never]);
    setState("decisions", [{ id: "d6", taskId: "t1", at: 1, kind: "ask", question: "키체인 암호가 필요해요", context: [], options: [{ id: "save", label: "저장하고 계속" }], form: [
      { id: "MAC_PASSWORD", label: "Mac 로그인 암호", kind: "secret", required: true },
      { id: "memo", label: "메모", kind: "text", required: true },
    ] }]);
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    await vi.waitFor(() => expect(modals).toHaveBeenCalledWith("ondra:pick:d6:save", expect.objectContaining({ custom_id: "ondra:form:d6:save" })), { timeout: 5000 });
    expect(modals).not.toHaveBeenCalledWith("ondra:own:d6", expect.anything());
    const posted = vi.mocked(native.discordSend).mock.calls.find((c) => String(c[1]).includes("키체인 암호가 필요해요"));
    expect(JSON.stringify(posted?.[3] ?? [])).not.toContain("직접 답하기");
    emit({ kind: "message", message: msg({ id: "w6", content: "hunter2-pass" }) });
    await new Promise((r) => setTimeout(r, 50));
    expect(decide).not.toHaveBeenCalled();
    const on = (x: object) => emit({ kind: "interaction", interaction: { id: "i6", channel: "c1", user: { id: OWNER, name: "x", bot: false }, message: "q6", ...x } as never });
    modals.mockClear();
    on({ kind: "modal", custom_id: "ondra:form:d6:save", fields: { f0: "hunter2-pass", f1: " " } });
    await vi.waitFor(() => expect(modals).toHaveBeenCalledWith("ondra:pick:d6:save", expect.anything()));
    expect(JSON.stringify(modals.mock.calls)).not.toContain("hunter2-pass");
    on({ kind: "modal", custom_id: "ondra:form:d6:save", fields: { f0: "hunter2-pass", f1: "지금" } });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d6", "save", { MAC_PASSWORD: "hunter2-pass", memo: "지금" }));
  });

  it("직접 답하기 opens a popup; what they write there is the answer, as under a question in the app", async () => {
    await ready();
    const modals = vi.spyOn(native, "discordModalSet").mockResolvedValue();
    setState("tasks", [{ id: "t1", title: "배포 준비", entries: [], agent: { channel: "c1" } } as never]);
    setState("decisions", [{ id: "d7", taskId: "t1", at: 1, kind: "ask", question: "어디에 먼저 올릴까요?", context: [], options: [{ id: "a", label: "스테이징" }] }]);
    await vi.waitFor(() => expect(modals).toHaveBeenCalledWith("ondra:own:d7", expect.objectContaining({ custom_id: "ondra:ownsent:d7" })), { timeout: 5000 });
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    const on = (x: Partial<DiscordInteraction>, who = OWNER) => emit({ kind: "interaction", interaction: { id: "i7", kind: "modal", channel: "c1", guild: "g1", user: { id: who, name: "x", bot: false }, message: "q7", ...x } as DiscordInteraction });
    on({ custom_id: "ondra:ownsent:d7", fields: { a: "아무 데도" } }, "999");
    await new Promise((r) => setTimeout(r, 50));
    expect(decide).not.toHaveBeenCalled();
    on({ custom_id: "ondra:ownsent:d7", fields: { a: "  스테이징 말고 개발 서버에  " } });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d7", "스테이징 말고 개발 서버에"));
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/q7", expect.anything()));
    setState("decisions", [{ id: "d8", taskId: "t1", at: 1, kind: "ask", question: "또?", context: [], options: [{ id: "a", label: "응" }], posted: "c1" }]);
    on({ kind: "component", custom_id: "ondra:own:d8" });
    await vi.waitFor(() => expect(modals).toHaveBeenCalledWith("ondra:own:d8", expect.anything()));
  }, 10_000);

  it("a click on a button it made comes to it as the user's words; a slash command is answered in its own place", async () => {
    await ready();
    emit({ kind: "interaction", interaction: { id: "i2", kind: "component", channel: "c1", guild: "g1", user: { id: OWNER, name: "성윤", bot: false }, message: "m8", custom_id: "deploy-now" } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toContain("deploy-now");
    emit({ kind: "interaction", interaction: { id: "i3", kind: "command", channel: "c1", guild: "g1", user: { id: OWNER, name: "성윤", bot: false }, command: "status", options: [{ name: "detail", value: true }] } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(said.thrown[1].text).toContain("/status detail:true");
    setState("captain", (m) => m.id === "reply2", { pending: false, reply: "다 돌고 있어" });
    said.hook?.("reply2");
    await vi.waitFor(() => expect(native.discordInteractionReply).toHaveBeenCalledWith("i3", expect.objectContaining({ content: "다 돌고 있어" })));
  });

  it("never opens a webhook job automatically and sends questions and late replies only into its thread", async () => {
    vi.useFakeTimers();
    try {
      await ready();
      const api = vi.mocked(native.discordApi);
      setState("tasks", [
        { id: "root", title: "Review", webhook: "event", routine: "r", status: "running", entries: [], agent: { channel: "100" } },
        { id: "child", parentId: "root", title: "Check", status: "running", entries: [], agent: { channel: "100" } },
      ] as never);
      setState("decisions", [{ id: "pending", taskId: "child", at: 1, kind: "ask", question: "Proceed?", context: [], options: [{ id: "a", label: "OK" }] }]);
      setState("captain", [{ id: "end", project: "@agent", space: "home", from: "captain", at: 1, after: "root", reply: "Result" }]);
      said.hook?.("end");
      await vi.advanceTimersByTimeAsync(3100);
      expect(api).not.toHaveBeenCalled();
      expect(native.discordSend).not.toHaveBeenCalled();
      setState("tasks", 0, "agent", { channel: "100", thread: "200", threadIn: "100" });
      said.hook?.("end");
      await vi.advanceTimersByTimeAsync(3100);
      expect(posts(api, "200")).toHaveLength(1);
      expect(posts(api, "100")).toHaveLength(0);
      expect(native.discordSend).toHaveBeenCalledWith("200", "Result", undefined);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a job's question is posted in its own thread with its choices as buttons, and a number answers it", async () => {
    said.answer = "";
    await ready();
    vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path.endsWith("/threads") ? { id: "th1" } : { id: "b1" }));
    emit({ kind: "message", message: msg({ id: "m1", author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 배포 준비해" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "시작했어", routes: [{ kind: "new", taskId: "t1" }] });
    setState("tasks", [{ id: "t1", title: "배포 준비", status: "running", entries: [], agent: { channel: "c1" } } as never]);
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("POST", "/channels/c1/messages/b1/threads", expect.objectContaining({ name: "배포 준비" })), { timeout: 5000 });
    expect(native.discordApi).toHaveBeenCalledWith("POST", "/channels/c1/messages", { content: "⏳ **배포 준비**", allowed_mentions: { parse: [] } });
    await vi.waitFor(() => expect(taskById("t1")?.agent).toMatchObject({ thread: "th1", threadIn: "c1" }));
    expect(channelOf("t1")).toBe("th1");
    setState("decisions", [{ id: "d5", taskId: "t1", at: 1, kind: "ask", question: "어디에 먼저 올릴까요?", context: [], options: [{ id: "a", label: "스테이징" }, { id: "b", label: "운영" }] }]);
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("POST", "/channels/th1/messages", expect.objectContaining({ content: "❓ 배포 준비\n어디에 먼저 올릴까요?" })), { timeout: 5000 });
    const body = vi.mocked(native.discordApi).mock.calls.find((c) => c[0] === "POST" && c[1] === "/channels/th1/messages")![2] as any;
    expect(body.components[0].components.map((b: any) => [b.label, b.custom_id])).toEqual([["스테이징", "ondra:pick:d5:a"], ["운영", "ondra:pick:d5:b"], ["직접 답하기", "ondra:own:d5"]]);
    await vi.waitFor(() => expect(native.discordApi).toHaveBeenCalledWith("PUT", "/channels/th1/messages/pins/b1"));
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    emit({ kind: "message", message: msg({ id: "m2", channel: "th1", author: { id: OWNER, name: "성윤", bot: false }, content: "1" }) });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d5", "a"));
    expect(said.thrown).toHaveLength(1);
    setState("decisions", [{ id: "d6", taskId: "t1", at: 2, kind: "ask", question: "어디에 먼저 올릴까요?", context: [], options: [{ id: "a", label: "스테이징" }, { id: "b", label: "운영" }] }]);
    await vi.waitFor(() => expect(vi.mocked(native.discordApi).mock.calls.filter((c) => c[0] === "POST" && c[1] === "/channels/th1/messages")).toHaveLength(2), { timeout: 5000 });
    said.answer = "b";
    emit({ kind: "message", message: msg({ id: "m3", channel: "th1", author: { id: OWNER, name: "성윤", bot: false }, content: "그냥 운영으로 바로 가자" }) });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d6", "b"));
    expect(said.thrown).toHaveLength(1);
    said.answer = "";
    emit({ kind: "message", message: msg({ id: "m4", channel: "th1", author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 로그도 같이 봐줘" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2), { timeout: 5000 });
    expect(said.thrown[1].note).toContain('the thread of your job t1 "배포 준비"');
  }, 20_000);

  it("an ended job's head line in the channel says how it ended; its work stays folded in the thread", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockResolvedValue({ id: "x" });
    const now = Date.now();
    const head = { channel: "c1", thread: "th5", threadIn: "c1", head: "h5", folded: false };
    setState("tasks", [
      { id: "t5", title: "로그 정리", status: "done", finishedAt: now - 30_000, entries: [], digest: { line: "오래된 로그 3GB를 지웠어요", text: "- 최근 7일 로그는 남겼어요\n- 매주 지우는 작업은 아직 없어요", at: now }, agent: head } as never,
      { id: "t6", title: "요약 기다림", status: "done", finishedAt: now - 30_000, entries: [], agent: { ...head, thread: "th6", head: "h6" } } as never,
      { id: "t7", title: "안 끝남", status: "running", entries: [], agent: { ...head, thread: "th7", head: "h7" } } as never,
    ]);
    await foldThreads(now);
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h5", { content: "✅ **로그 정리**\n오래된 로그 3GB를 지웠어요\n- 최근 7일 로그는 남겼어요\n- 매주 지우는 작업은 아직 없어요", allowed_mentions: { parse: [] } });
    expect(taskById("t5")?.agent?.folded).toBe(true);
    expect(api).not.toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h6", expect.anything());
    expect(api).not.toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h7", expect.anything());
    await foldThreads(now + 4 * 60_000);
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h6", { content: "✅ **요약 기다림**", allowed_mentions: { parse: [] } });
    api.mockClear();
    await foldThreads(now + 5 * 60_000);
    expect(api).not.toHaveBeenCalled();
    setState("tasks", (x) => x.id === "t5", "status", "running");
    await foldThreads(now + 6 * 60_000);
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h5", { content: "⏳ **로그 정리**", allowed_mentions: { parse: [] } });
    expect(taskById("t5")?.agent?.folded).toBe(false);
    expect(headLine({ id: "t8", title: "빌드", status: "failed", error: "서명 키가 없어요", entries: [] } as never)).toBe("❌ **빌드**\n서명 키가 없어요");
  });

  it("a job moved to another channel leaves its first thread pointing there, put away", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path.endsWith("/threads") ? { id: "th9" } : { id: "h9" }));
    setState("tasks", [{ id: "t9", title: "Orbit 이슈 #110", status: "running", entries: [], agent: { channel: "c1", room: "c2", thread: "th1", threadIn: "c1", head: "h1", folded: false } } as never]);
    await openThreads();
    expect(api).toHaveBeenCalledWith("POST", "/channels/th1/messages", { content: "↪ <#c2>에서 이어서 해요", allowed_mentions: { parse: [] } });
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/c1/messages/h1", { content: "↪ **Orbit 이슈 #110** → <#c2>", allowed_mentions: { parse: [] } });
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/th1", { name: "↪ Orbit 이슈 #110", archived: true });
    expect(api).toHaveBeenCalledWith("POST", "/channels/c2/messages/h9/threads", expect.objectContaining({ name: "Orbit 이슈 #110" }));
    expect(taskById("t9")?.agent).toMatchObject({ thread: "th9", threadIn: "c2", head: "h9" });
    expect(channelOf("t9")).toBe("th9");
  });

  it("a job's thread is put away a while after it ended; a job asked in a DM works in the DM", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => (path === "/users/@me/channels" ? { id: "dm1" } : { id: "x" }));
    const now = Date.now();
    setState("tasks", [
      { id: "t2", title: "로그 정리", status: "done", finishedAt: now - 11 * 60_000, entries: [], agent: { channel: "c1", thread: "th2", threadIn: "c1" } } as never,
      { id: "t3", title: "방금 끝남", status: "failed", finishedAt: now - 60_000, entries: [], agent: { channel: "c1", thread: "th3", threadIn: "c1" } } as never,
      { id: "t4", title: "DM 작업", status: "running", entries: [], agent: { channel: "dm1" } } as never,
    ]);
    await closeThreads(now);
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/th2", { name: "✅ 로그 정리", archived: true });
    expect(api).not.toHaveBeenCalledWith("PATCH", "/channels/th3", expect.anything());
    expect(taskById("t2")?.agent?.threadClosed).toBe(true);
    await openThreads();
    expect(api).not.toHaveBeenCalledWith("POST", "/channels/dm1/threads", expect.anything());
    expect(taskById("t4")?.agent).toMatchObject({ thread: "", threadIn: "dm1" });
    expect(channelOf("t4")).toBe("dm1");
  });

  it("a job routed with no thread works right where it was asked, with no head line, in any messenger", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockResolvedValue({ id: "x" });
    setState("tasks", [
      { id: "t10", title: "릴스 똑같이 만들기", status: "running", entries: [], agent: { channel: "tg:-1001234", flat: true } } as never,
      { id: "t11", title: "배포", status: "running", entries: [], agent: { channel: "c1", flat: true } } as never,
    ]);
    await openThreads();
    expect(api).not.toHaveBeenCalledWith("POST", expect.stringMatching(/^\/channels\/(tg:-1001234|c1)\//), expect.anything());
    expect(taskById("t10")?.agent).toMatchObject({ thread: "", threadIn: "tg:-1001234" });
    expect(taskById("t11")?.agent).toMatchObject({ thread: "", threadIn: "c1" });
    expect(channelOf("t10")).toBe("tg:-1001234");
  });

  it("a group with no topics gets the head line by default and it still turns into how the job ended", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockImplementation(async (_m: string, path: string) => {
      if (path.endsWith("/threads")) throw new Error("주제(토픽)를 켠 그룹에서만 스레드를 만들 수 있어요");
      return { id: "h12" };
    });
    setState("tasks", [{ id: "t12", title: "릴스 똑같이 만들기", status: "running", entries: [], agent: { channel: "tg:-1001234" } } as never]);
    await openThreads();
    expect(api).toHaveBeenCalledWith("POST", "/channels/tg:-1001234/messages", { content: "⏳ **릴스 똑같이 만들기**", allowed_mentions: { parse: [] } });
    expect(taskById("t12")?.agent).toMatchObject({ thread: "", threadIn: "tg:-1001234", head: "h12" });
    expect(channelOf("t12")).toBe("tg:-1001234");
    setState("tasks", (x) => x.id === "t12", (x) => ({ ...x, status: "failed" as const, error: "영상을 못 받았어요", finishedAt: Date.now() }));
    await foldThreads();
    expect(api).toHaveBeenCalledWith("PATCH", "/channels/tg:-1001234/messages/h12", { content: "❌ **릴스 똑같이 만들기**\n영상을 못 받았어요", allowed_mentions: { parse: [] } });
  });

  it("a job asked in a one-to-one chat of any messenger works in that chat", async () => {
    await ready();
    const api = vi.spyOn(native, "discordApi").mockResolvedValue({ id: "x" });
    emit({ kind: "message", message: msg({ id: "m20", channel: "tg:77", guild: null, author: { id: "tg:77", name: "민수", bot: false }, content: "안녕" }) });
    setState("tasks", [{ id: "t13", title: "사진 정리", status: "running", entries: [], agent: { channel: "tg:77" } } as never]);
    await openThreads();
    expect(api).not.toHaveBeenCalledWith("POST", expect.stringMatching(/^\/channels\/tg:77\//), expect.anything());
    expect(taskById("t13")?.agent).toMatchObject({ thread: "", threadIn: "tg:77" });
  });

  it("a question already asked on Discord isn't asked again (after a restart too)", async () => {
    said.answer = "";
    setState("tasks", [{ id: "t1", title: "배포", entries: [], agent: { channel: "c1" } } as never]);
    setState("decisions", [{ id: "d9", taskId: "t1", at: 1, kind: "ask", question: "먼저?", context: [], options: [{ id: "a", label: "스테이징" }], posted: "c1" }]);
    await ready();
    await new Promise((r) => setTimeout(r, 3300));
    expect(native.discordSend).not.toHaveBeenCalled();
    const tasks = await import("./tasks");
    const decide = vi.spyOn(tasks, "decide").mockResolvedValue(undefined);
    emit({ kind: "message", message: msg({ id: "m2", author: { id: OWNER, name: "성윤", bot: false }, content: "1" }) });
    await vi.waitFor(() => expect(decide).toHaveBeenCalledWith("d9", "a"));
  }, 10_000);

  it("remembers a quiet channel's talk in its own memory, and reads it the next time", async () => {
    said.answer = "ㅋㅋ 반가워요";
    await ready();
    emit({ kind: "message", message: msg({ id: "m3", content: "메타몽 안녕 나 백엔드 하는 민수야" }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalledWith("c1", "ㅋㅋ 반가워요", undefined));
    said.answer = '[{"kind":"person","who":"222","text":"백엔드 개발자 민수, 반말로 다가옴"}]';
    await digest("c1");
    expect(said.prompts[1]).toContain("지나가던사람[222]: 메타몽 안녕 나 백엔드 하는 민수야");
    expect(state.agentNotes?.[0]).toMatchObject({ who: "222", text: "백엔드 개발자 민수, 반말로 다가옴" });
    expect(state.memory).toHaveLength(0);
    said.answer = "오 민수님";
    emit({ kind: "message", message: msg({ id: "m4", content: "메타몽 나 기억해?" }) });
    await vi.waitFor(() => expect(said.prompts).toHaveLength(3));
    expect(said.prompts[2]).toContain("백엔드 개발자 민수");
    emit({ kind: "message", message: msg({ id: "m5", author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 민수한테 인사해줘", mentions: ["222"] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].note).toContain("백엔드 개발자 민수");
    expect(said.thrown[0].note).toContain("discord tool");
    said.answer = "안녕";
    emit({ kind: "message", message: msg({ id: "m6", channel: "c2", content: "메타몽 안녕" }) });
    await vi.waitFor(() => expect(said.prompts).toHaveLength(4));
    expect(said.prompts[3]).not.toContain("백엔드 개발자 민수");
    emit({ kind: "message", message: msg({ id: "m7", channel: "c2", author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 민수 알아?", mentions: ["222"] }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(said.thrown[1].note).not.toContain("백엔드 개발자 민수");
  });

  it("with no owner set, the bot's owner is taken as the user", async () => {
    setState("settings", "agent", "ownerId", undefined);
    await ready();
    await vi.waitFor(() => expect(state.settings.agent?.ownerId).toBe("444"));
  });

  it('the user says "지워": no keyword match deletes anything; it goes to the agent, who deletes with its discord tool', async () => {
    said.answer = "안녕하세요";
    await ready();
    emit({ kind: "message", message: msg({ id: "m3", content: "메타몽 안녕" }) });
    await vi.waitFor(() => expect(native.discordSend).toHaveBeenCalled());
    emit({ kind: "message", message: msg({ id: "m4", author: { id: OWNER, name: "성윤", bot: false }, content: "메타몽 그거 지워" }) });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(native.discordDelete).not.toHaveBeenCalled();
  });
});

describe("its jokes", () => {
  it("come from the moment, play along with something plainly fake instead of a flat no, and carry no sample to copy", () => {
    expect(BANTER).toContain("누가 봐도 가짜");
    expect(BANTER).toContain("진짜 값");
    expect(BANTER).not.toMatch(/예:|예를 들|"[^"]+"/);
  });
  it("no instruction it reads carries sample lines to copy", () => {
    for (const p of [DEFAULT_VOICE, OTHERS_RULES, BANTER]) expect(p).not.toMatch(/"[^"]*[가-힣][^"]*"/);
  });
});

describe("where it is right now, across workspaces", () => {
  it("this workspace's work by name; the other's only how much and how it goes; nothing when idle", async () => {
    const { myState } = await import("./discord");
    const { setState: set } = await import("../state/store");
    set("spaces", [{ id: "home", label: "개인" }, { id: "work", label: "회사" }] as never);
    set("tasks", [
      { id: "h1", space: "home", title: "탭 순서", status: "running", agent: { channel: "c1" }, createdAt: 0, legs: [{ startedAt: 0 }], entries: [], shells: [{ ok: false }] },
      { id: "w1", space: "work", title: "결제 서버 비밀 마이그레이션", status: "running", agent: { channel: "c2" }, createdAt: 0, legs: [{ startedAt: 0 }], entries: [], shells: [{ ok: false }, { ok: false }] },
      { id: "x", space: "work", title: "앱에서 시킨 일", status: "running", createdAt: 0, entries: [], shells: [] },
    ] as never);
    const home = myState("home", 40 * 60_000);
    expect(home).toContain('"탭 순서", 40 min, working: 0 steps so far, nothing said yet, hit 1 snags');
    expect(home).toContain("회사 work (say nothing of what it is): 1 going, longest 40 min, 2 snags");
    expect(home).not.toContain("결제");
    expect(home).not.toContain("앱에서 시킨 일");
    expect(myState("work", 40 * 60_000)).toContain('"결제 서버 비밀 마이그레이션"');
    set("tasks", [] as never);
    expect(myState("home")).toBe("");
  });

  it("what its job is really doing (steps, when the last was, what it last said), and one that just failed", async () => {
    const { myState } = await import("./discord");
    const { setState: set } = await import("../state/store");
    const now = 10 * 60_000;
    set("tasks", [
      { id: "a", space: "home", title: "Orbit 이슈 #97", status: "failed", error: "blocked by policy", finishedAt: now - 6 * 60_000, agent: { channel: "c1" }, createdAt: 0, entries: [], shells: [] },
      { id: "b", space: "home", title: "Orbit 이슈 #97", status: "running", agent: { channel: "c1" }, createdAt: now - 5 * 60_000, entries: [
        { id: "1", at: now - 200_000, kind: "text", text: "로그부터 볼게" },
        { id: "2", at: now - 100_000, kind: "tool", tool: { kind: "bash" } },
        { id: "3", at: now - 20_000, kind: "tool", tool: { kind: "read" } },
      ], shells: [] },
    ] as never);
    const s = myState("home", now);
    expect(s).toContain('"Orbit 이슈 #97", 5 min, working: 2 steps so far, the last 20s ago, last said (3 min ago): "로그부터 볼게"');
    expect(s).toContain('failed 6 min ago: "Orbit 이슈 #97" (blocked by policy)');
    const { TRUE_ONLY } = await import("./discord");
    expect(TRUE_ONLY).toContain("추궁당해도");
  });

  it('"#name" of a channel it knows becomes the channel link', async () => {
    const { tagged, seeChannels } = await import("./discordPeople");
    seeChannels([{ id: "1565", name: "orbit", kind: "text" }, { id: "77", name: "프로젝트", kind: "category" }]);
    expect(tagged("#orbit에서 커밋 보고 있을게").text).toBe("<#1565>에서 커밋 보고 있을게");
    expect(tagged("PR #96 봤어 #프로젝트").text).toBe("PR #96 봤어 #프로젝트");
  });

  it("knows where a message is by name: the server, the channel and its category, or a DM", async () => {
    const { placeOf, seeChannels, seeServers, forgetPeople } = await import("./discordPeople");
    forgetPeople();
    const at = { guild: "g1", channel: "c1", author: { name: "민수" } };
    expect(placeOf(at)).toBe("the server (id g1), channel (id c1)");
    seeServers([{ id: "g1", name: "아루" }]);
    seeChannels([{ id: "cat", name: "프로젝트", kind: "category" }, { id: "c1", name: "orbit", kind: "text", category: "cat" }], "g1");
    expect(placeOf(at, { work: true })).toBe('the server "아루" (id g1), channel #orbit (id c1) under "프로젝트", a room where work is shown');
    expect(placeOf(at, { ko: true })).toBe('"아루" 서버(id g1)의 #orbit 채널(id c1), "프로젝트" 카테고리');
    expect(placeOf({ ...at, guild: null }, { ko: true })).toBe("민수와의 DM");
    const { waysNote } = await import("./discord");
    expect(waysNote({ path: "/x/AGENT.md", text: "" })).toContain("A line for a place holds there only");
  });
});


describe("a reply as Discord messages", () => {
  it("goes out as several messages where it has blank lines, as people send a thought in a few", async () => {
    const { messagesOf } = await import("./discord");
    expect(messagesOf("ㅋㅋ 그거 내 실수야\n\n교각 답은 제대로 나갔어\n로그로 확인했고\n\n끝말잇기는 교각, 각으로 와")).toEqual(["ㅋㅋ 그거 내 실수야", "교각 답은 제대로 나갔어", "로그로 확인했고", "끝말잇기는 교각, 각으로 와"]);
    expect(messagesOf("고친 거:\n- 타이핑\n- 엔터\n이제 봐")).toEqual(["고친 거:\n- 타이핑\n- 엔터", "이제 봐"]);
    expect(messagesOf("한 줄")).toEqual(["한 줄"]);
  });
  it("never splits a code block, and keeps it to a few messages", async () => {
    const { messagesOf } = await import("./discord");
    expect(messagesOf("이거 봐\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n됐지")).toEqual(["이거 봐", "```ts\nconst a = 1;\n\nconst b = 2;\n```", "됐지"]);
    const many = messagesOf(Array.from({ length: 11 }, (_, i) => `${i}`).join("\n"));
    expect(many).toHaveLength(8);
    expect(many[7]).toBe("7\n8\n9\n10");
  });
});


describe("a question answered in the app", () => {
  it("carries on where it was asked on Discord, not where the user last wrote", () => {
    setState("tasks", [{ id: "t1", title: "핫코너 수정", status: "done", entries: [], agent: { channel: "general", room: "orbit", thread: "th1", threadIn: "orbit" } } as never]);
    setState("settings", "agent", { pins: [{ decision: "d1", channel: "th1", message: "q1" }] } as never);
    const d = { id: "d1", taskId: "main:home~@agent", at: 1, kind: "ask", question: "릴리즈할까?", context: [], options: [{ id: "a", label: "패치로 릴리즈" }], posted: "th1" } as Decision;
    const where = askedWhere(d);
    expect(where.discord).toEqual({ channel: "th1", message: "q1" });
    expect(where.note).toContain('the thread of your job t1 "핫코너 수정"');
    expect(askedWhere({ ...d, posted: undefined })).toEqual({});
  });
});
