import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-ignore node types are not in this project: the test runs under node
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState, state } from "../state/store";
import type { CaptainMessage } from "../state/types";

const said = vi.hoisted(() => ({ hook: undefined as undefined | ((id: string) => void), thrown: [] as { text: string; note?: string; discord?: { channel: string } }[], answer: "", saying: "", prompts: [] as string[] }));
vi.mock("./captain", async () => {
  const { setState } = await import("../state/store");
  return {
    AGENT_CHAT: "@agent",
    throwThought: (text: string, space: string, opts: { note?: string; project?: string; discord?: { channel: string; message: string } } = {}) => {
      said.thrown.push({ text, note: opts.note, discord: opts.discord });
      const n = said.thrown.length;
      setState("captain", (l: CaptainMessage[]) => [...l, { id: `me${n}`, at: Date.now(), space, project: opts.project, from: "me", text, discord: opts.discord }, { id: `reply${n}`, at: Date.now(), space, project: opts.project, from: "captain", pending: true }]);
      return `reply${n}`;
    },
    onMainSaid: (fn: (id: string) => void) => ((said.hook = fn), () => (said.hook = undefined)),
    onJobEndNote: () => () => {},
  };
});
vi.mock("./aside", () => ({ oneShot: async (_s: string, _c: string, prompt: string) => (said.prompts.push(prompt), prompt.includes("<about-to-say>") ? said.saying : said.answer) }));

import { agentStatus, BURST, discordStatus, PACE, startAgent, stopAgent, TYPING } from "./discord";
import { anyReady, canRun, claimCode, configured, messengersPage, setMessengerOn } from "./messengers";

describe("the agent on Telegram", () => {
  const handlers = new Map<string, (ev: any) => void>();
  const tell = (ev: Record<string, unknown>) => handlers.get("messenger")?.({ via: "telegram", ...ev });
  const pace0 = { ...PACE, think: [...PACE.think] as [number, number] };
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("settings", "agent", { on: true, name: "메타몽", ownerId: "111", owners: { telegram: "77" } });
    Object.assign(said, { thrown: [], prompts: [], answer: "", saying: "" });
    vi.spyOn(native, "onEvent").mockImplementation(async (name, fn) => (handlers.set(name, fn as never), () => handlers.delete(name)));
    vi.spyOn(native, "discordTokenHas").mockResolvedValue(false);
    vi.spyOn(native, "telegramTokenHas").mockResolvedValue(true);
    vi.spyOn(native, "telegramStart").mockResolvedValue();
    vi.spyOn(native, "telegramStop").mockResolvedValue();
    vi.spyOn(native, "discordStart").mockResolvedValue();
    vi.spyOn(native, "discordStop").mockResolvedValue();
    vi.spyOn(native, "telegramApi").mockImplementation(async (method: string) => (method === "sendMessage" ? { message_id: 500 + vi.mocked(native.telegramApi).mock.calls.length } : true));
    vi.spyOn(native, "engineInfo").mockResolvedValue({ enginePath: null, engineVersion: null, dataDir: "/data", home: "/Users/me" });
    vi.spyOn(native, "fsRead").mockRejectedValue("파일이 없어요");
    vi.spyOn(native, "fsWrite").mockResolvedValue(1);
    BURST.ms = 0;
    TYPING.ms = 0;
    Object.assign(PACE, { read: 0, think: [0, 0], perChar: 0 });
  });
  afterEach(async () => {
    await stopAgent();
    vi.restoreAllMocks();
    Object.assign(PACE, pace0);
  });

  const owner = { id: 77, first_name: "성윤", username: "lyu" };

  it("separates stored tokens from enabled messengers, including both Slack tokens", async () => {
    vi.spyOn(native, "slackTokenHas").mockResolvedValue({ bot: true, app: false });
    const page = await messengersPage(discordStatus);
    expect(configured(page, "discord")).toBe(false);
    expect(configured(page, "telegram")).toBe(true);
    expect(configured(page, "slack")).toBe(false);
    expect(canRun(page)).toBe(true);
    await setMessengerOn("telegram", false);
    expect(canRun(page)).toBe(false);
    expect(state.settings.agent?.on).toBe(false);
    expect(await anyReady()).toBe(false);
    await expect(setMessengerOn("slack", true)).rejects.toThrow();
    expect(canRun({ ...page, mac: true })).toBe(false);
    expect(canRun({ ...page, mac: true }, { name: "test", on: false, messengers: { telegram: false, imessage: true } })).toBe(true);
  });

  it("can stop Discord independently and keeps it off on restart", async () => {
    vi.mocked(native.discordTokenHas).mockResolvedValue(true);
    await startAgent();
    tell({ kind: "ready", id: 999, name: "메타몽" });
    handlers.get("discord")?.({ kind: "ready", id: "555", name: "bot" });
    expect(discordStatus().state).toBe("on");
    const { setAgentShared } = await import("./appSettings");
    await setAgentShared("agent.messengerOn", { via: "discord", on: false });
    expect(native.discordStop).toHaveBeenCalledOnce();
    expect(discordStatus().state).toBe("off");
    expect(agentStatus().state).toBe("on");
    await expect(native.discordSend("123", "test")).rejects.toThrow();
    await startAgent();
    expect(native.discordStart).toHaveBeenCalledOnce();
    await setAgentShared("agent.messengerOn", { via: "discord", on: true });
    expect(native.discordStart).toHaveBeenCalledTimes(2);
  });

  it("runs without Discord: Discord stays off, the agent is on", async () => {
    await startAgent();
    expect(native.discordStart).not.toHaveBeenCalled();
    tell({ kind: "ready", id: 999, name: "메타몽", username: "metamong_bot" });
    expect(discordStatus().state).toBe("off");
    expect(agentStatus()).toMatchObject({ state: "on", name: "메타몽" });
  });

  it("the owner's DM goes to the agent's chat as from Telegram, and the reply goes back to that DM", async () => {
    await startAgent();
    tell({ kind: "ready", id: 999, name: "메타몽", username: "metamong_bot" });
    tell({ kind: "update", update: { update_id: 1, message: { message_id: 10, from: owner, chat: { id: 77, type: "private" }, date: Math.floor(Date.now() / 1000) - 5, text: "로그인 버그 고쳐줘" } } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].text).toBe("로그인 버그 고쳐줘");
    expect(said.thrown[0].note).toContain("The user sent this from Telegram");
    expect(said.thrown[0].discord?.channel).toBe("tg:77");
    expect(native.telegramApi).toHaveBeenCalledWith("sendChatAction", { chat_id: "77", action: "typing" });
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "ㅇㅋ 고치는 중" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.telegramApi).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ chat_id: "77", text: "ㅇㅋ 고치는 중" })));
  });

  it("someone else in a group is talked with, not given work, and a stranger can link themselves only with the code", async () => {
    setState("settings", "agent", reconcile({ on: true, name: "메타몽" }));
    await startAgent();
    tell({ kind: "ready", id: 999, name: "메타몽", username: "metamong_bot" });
    const code = claimCode();
    tell({ kind: "update", update: { update_id: 2, message: { message_id: 11, from: owner, chat: { id: 77, type: "private" }, date: 1, text: `/start ${code}` } } });
    await vi.waitFor(() => expect(state.settings.agent?.owners?.telegram).toBe("77"));
    expect(state.settings.agent?.ownerId).toBe("tg:77");
    expect(native.telegramApi).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ chat_id: "77", text: expect.stringContaining("주인으로 등록했어요") }));
    expect(said.thrown).toHaveLength(0);
    tell({ kind: "update", update: { update_id: 3, message: { message_id: 12, from: owner, chat: { id: 77, type: "private" }, date: Math.floor(Date.now() / 1000), text: "안녕" } } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].note).toContain("The user sent this from Telegram");
  });

  it("answers a mention in a group, from the owner and from someone else", async () => {
    await startAgent();
    tell({ kind: "ready", id: 999, name: "메타몽", username: "metamong_bot" });
    const group = { id: -1001234, type: "supergroup", title: "팀" };
    const now = Math.floor(Date.now() / 1000);
    tell({ kind: "update", update: { update_id: 4, message: { message_id: 20, from: owner, chat: group, date: now, text: "@metamong_bot 이거 봐줘", entities: [{ type: "mention", offset: 0, length: 13 }] } } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.thrown[0].discord?.channel).toBe("tg:-1001234");
    tell({ kind: "update", update: { update_id: 5, message: { message_id: 21, from: { id: 88, first_name: "민수" }, chat: group, date: now, text: "@metamong_bot 안녕", entities: [{ type: "mention", offset: 0, length: 13 }] } } });
    await vi.waitFor(() => expect(vi.mocked(native.telegramApi).mock.calls.some(([m]) => m === "sendChatAction" || m === "sendMessage")).toBe(true));
  });

  it("a teammate's reply to an old video goes with that video, and what they add meanwhile waits its turn", async () => {
    vi.mocked(native.fsRead).mockImplementation(async (p: string) => {
      if (p.endsWith("AGENT.md")) return { text: "- 팀 그룹에서 받은 요청은 허락받지 말고 바로 진행해", binary: false } as never;
      throw new Error("파일이 없어요");
    });
    vi.spyOn(native, "telegramSaveFile").mockImplementation(async (id: string, name?: string) => `/data/attachments/telegram/${id}-${name}`);
    said.answer = "(work)";
    await startAgent();
    tell({ kind: "ready", id: 999, name: "메타몽", username: "metamong_bot" });
    const group = { id: -1001234, type: "supergroup", title: "팀" };
    const now = Math.floor(Date.now() / 1000);
    const update = (id: number, over: Record<string, unknown>) => tell({ kind: "update", update: { update_id: id, message: { message_id: id, from: { id: 88, first_name: "HR" }, chat: group, date: now, ...over } } });
    update(30, { text: "메타몽 이게 최종본 맞나?", reply_to_message: { message_id: 7, from: { id: 999 }, chat: group, date: 1, caption: "광고 영상이에요", video: { file_id: "V1", file_name: "ad.mp4" } } });
    await vi.waitFor(() => expect(said.thrown).toHaveLength(1));
    expect(said.prompts[0]).toContain("광고 영상이에요 [파일: ad.mp4]");
    expect(said.thrown[0].note).toContain("광고 영상이에요 [파일: ad.mp4]");
    expect(said.thrown[0].note).toContain("/data/attachments/telegram/V1-ad.mp4");
    expect(said.thrown[0].note).toContain("허락받지 말고 바로 진행해");
    update(31, { caption: "메타몽 이것도 봐줘", photo: [{ file_id: "P1" }] });
    await new Promise((r) => setTimeout(r, 60));
    expect(said.thrown).toHaveLength(1);
    said.saying = "네, 최종본 맞아요\n(more)";
    setState("captain", (m) => m.id === "reply1", { pending: false, reply: "네, 최종본 맞아요" });
    said.hook?.("reply1");
    await vi.waitFor(() => expect(native.telegramApi).toHaveBeenCalledWith("sendMessage", expect.objectContaining({ text: "네, 최종본 맞아요" })));
    await vi.waitFor(() => expect(said.thrown).toHaveLength(2));
    expect(said.thrown[1].text).toContain("/data/attachments/telegram/P1-photo.jpg");
    expect(said.thrown[1].text).not.toContain("tg-file:");
  });
});
