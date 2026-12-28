import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-ignore node types are not in this project: the test runs under node
import { reconcile } from "solid-js/store";
import * as native from "../../lib/native";
import type { DiscordEvent } from "../../lib/native";
import { freshState, setState, state } from "../../state/store";
import { apiPath, buttonRows, claimCode, numbered, personId, plain, Recent, setDeliver, tryClaim, viaOf, SELF } from "./common";
import * as telegram from "./telegram";
import * as slack from "./slack";
import * as imessage from "./imessage";

const got: DiscordEvent[] = [];
const last = <T,>(l: T[]): T => l[l.length - 1];
beforeEach(() => {
  setState(reconcile(freshState()));
  setState("settings", "agent", { on: true, name: "메타몽", ownerId: "111", owners: { telegram: "77", slack: "UOWNER", imessage: "+8210" } });
  got.length = 0;
  setDeliver((ev) => got.push(ev));
  vi.restoreAllMocks();
});

const rows = [
  { type: 1, components: [{ type: 2, style: 1, label: "PR로 올리기", custom_id: "ondra:pick:d1:pr" }, { type: 2, style: 2, label: "합치기", custom_id: "ondra:pick:d1:merge" }, { type: 2, style: 2, label: "직접 답하기", custom_id: "ondra:own:d1" }] },
];

describe("what every messenger shares", () => {
  it("knows which messenger an id belongs to", () => {
    expect(viaOf("tg:5")).toBe("telegram");
    expect(viaOf("sl:C1~1.2")).toBe("slack");
    expect(viaOf("im:iMessage;-;+8210")).toBe("imessage");
    expect(viaOf("1234567890123")).toBe("discord");
  });

  it("reads the Discord calls the engine makes as plain operations", () => {
    expect(apiPath("POST", "/users/@me/channels", { recipient_id: "tg:7" })).toEqual({ op: "dm", to: "tg:7" });
    expect(apiPath("POST", "/channels/tg:5/messages")).toEqual({ op: "post", channel: "tg:5" });
    expect(apiPath("PATCH", "/channels/tg:5/messages/9")).toEqual({ op: "edit", channel: "tg:5", message: "9" });
    expect(apiPath("PUT", "/channels/tg:5/messages/pins/9")).toEqual({ op: "pin", channel: "tg:5", message: "9" });
    expect(apiPath("DELETE", "/channels/tg:5/pins/9")).toEqual({ op: "unpin", channel: "tg:5", message: "9" });
    expect(apiPath("GET", "/channels/tg:5/messages?limit=5")).toEqual({ op: "recent", channel: "tg:5" });
    expect(apiPath("POST", "/channels/sl:C1/messages/1.2/threads", { name: "x" })).toEqual({ op: "thread", channel: "sl:C1", message: "1.2" });
    expect(apiPath("PATCH", "/channels/tg:5~7")).toEqual({ op: "room", channel: "tg:5~7", method: "PATCH" });
    expect(apiPath("POST", "/webhooks/1/abc")).toEqual({ op: "other" });
  });

  it("writes Discord markup as plain words", () => {
    const name = (id: string) => (id === "tg:1" ? "@lyu" : undefined);
    const room = (id: string) => (id === "tg:5" ? "#팀" : undefined);
    expect(plain("-# 작게\n**굵게** <@tg:1> <#tg:5> <@999>", name, room)).toBe("작게\n굵게 @lyu #팀");
    expect(plain("```\n**그대로**\n```")).toBe("```\n**그대로**\n```");
    expect(plain("## 결과\n`?billing=monthly`를 붙여요 [문서](https://x.dev/a)")).toBe("결과\n?billing=monthly를 붙여요 문서 https://x.dev/a");
  });

  it("turns buttons into numbered choices where there are no buttons, leaving out the ones that need a window", () => {
    expect(numbered(rows)).toBe("1. PR로 올리기\n2. 합치기");
    expect(numbered([{ type: 1, components: [{ type: 2, style: 3, label: "PR로 올리기", custom_id: "x", disabled: true }] }])).toBe("");
    expect(buttonRows([{ type: 1, components: [{ type: 3, custom_id: "f", max_values: 2, options: [{ label: "a", value: "a", default: true }, { label: "b", value: "b" }] }] }])[0]).toEqual([
      { label: "a", menu: "f", value: "a", on: true, off: false, multi: true },
      { label: "b", menu: "f", value: "b", on: false, off: false, multi: true },
    ]);
  });

  it("speaks of the owner by the one owner id, whichever messenger they wrote from", () => {
    expect(personId("telegram", "77")).toBe("111");
    expect(personId("telegram", "78")).toBe("tg:78");
    expect(personId("slack", "UOWNER")).toBe("111");
  });

  it("links an account only with the code shown in settings, and makes it the owner when there was none", () => {
    setState("settings", "agent", reconcile({ on: true, name: "메타몽" }));
    expect(tryClaim("telegram", "55", "123")).toBe(false);
    const code = claimCode();
    expect(tryClaim("telegram", "55", "000000")).toBe(false);
    expect(tryClaim("telegram", "55", `/start ${code}`)).toBe(true);
    expect(state.settings.agent?.owners?.telegram).toBe("55");
    expect(state.settings.agent?.ownerId).toBe("tg:55");
    expect(tryClaim("telegram", "56", code)).toBe(false);
  });

  it("keeps the last words of each chat, oldest first", () => {
    const r = new Recent(3);
    for (const id of ["1", "2", "3", "4"]) r.add({ id, channel: "tg:1", author: { id: "a", name: "a", bot: false }, content: id, mentions: [], files: [], at: "" });
    expect(r.list("tg:1").map((m) => m.id)).toEqual(["2", "3", "4"]);
    expect(r.list("tg:1", "4", 1).map((m) => m.id)).toEqual(["3"]);
  });
});

describe("Telegram", () => {
  const owner = { id: 77, first_name: "성윤", username: "lyu" };
  const chat = { id: -100, type: "supergroup", title: "팀", is_forum: true };
  beforeEach(() => telegram.setMe({ id: 999, name: "메타몽", username: "metamong_bot" }));

  it("reads a group message: its mention of the bot, who wrote it, and the topic it is in", () => {
    const m = telegram.incoming({ message_id: 5, message_thread_id: 3, is_topic_message: true, from: owner, chat, date: 1_700_000_000, text: "@metamong_bot PR 봐줘", entities: [{ type: "mention", offset: 0, length: 13 }] });
    expect(m.channel).toBe("tg:-100~3");
    expect(m.guild).toBe("tg:-100");
    expect(m.author.id).toBe("111");
    expect(m.content).toBe(`<@${SELF}> PR 봐줘`);
    expect(m.mentions).toEqual([SELF]);
    expect(m.reply_msg).toBeNull();
  });

  it("a reply to the bot is a reply to it; a private chat is a DM; a picture comes as a file to fetch", () => {
    const m = telegram.incoming({ message_id: 6, from: { id: 5, first_name: "지나가던" }, chat: { id: 5, type: "private" }, date: 1, caption: "이거", photo: [{ file_id: "small" }, { file_id: "big" }], reply_to_message: { message_id: 4, from: { id: 999 }, chat: { id: 5, type: "private" }, date: 0 } });
    expect(m.guild).toBeNull();
    expect(m.author.id).toBe("tg:5");
    expect(m.reply_to).toBe(SELF);
    expect(m.files).toEqual(["tg-file:big:photo.jpg"]);
  });

  it("turns buttons into an inline keyboard, and a chosen one into a single checked button", () => {
    const k = telegram.keyboard(rows)!;
    expect(k.inline_keyboard[0].map((b) => b.text)).toEqual(["PR로 올리기", "합치기", "직접 답하기"]);
    expect(k.inline_keyboard[0].every((b) => b.callback_data && b.callback_data.length <= 64)).toBe(true);
    const chosen = telegram.keyboard([{ type: 1, components: [{ type: 2, style: 3, label: "합치기", custom_id: "x", disabled: true }, { type: 2, style: 2, label: "PR", custom_id: "y", disabled: true }] }])!;
    expect(chosen.inline_keyboard).toEqual([[{ text: "✓ 합치기", callback_data: "-" }]]);
  });

  it("a message, a question with buttons and a pin go out through the bot API", async () => {
    const api = vi.spyOn(native, "telegramApi").mockImplementation(async (method: string) => (method === "sendMessage" ? { message_id: 42 } : true));
    expect(await telegram.route.send("tg:-100~3", "**됐어**")).toEqual(["42"]);
    expect(api).toHaveBeenLastCalledWith("sendMessage", expect.objectContaining({ chat_id: "-100", message_thread_id: 3, text: "됐어" }));
    const posted = await telegram.route.api("POST", "/channels/tg:5/messages", { content: "고를래?", components: rows });
    expect(posted).toEqual({ id: "42" });
    expect((last(api.mock.calls)[1] as any).reply_markup.inline_keyboard[0]).toHaveLength(3);
    await telegram.route.api("PUT", "/channels/tg:5/messages/pins/42");
    expect(api).toHaveBeenLastCalledWith("pinChatMessage", { chat_id: "5", message_id: 42, disable_notification: true });
    expect(await telegram.route.api("POST", "/users/@me/channels", { recipient_id: "111" })).toEqual({ id: "tg:77" });
  });

  it("words with pictures and videos go as one album with the words as its caption, in the topic", async () => {
    const album = vi.spyOn(native, "telegramSendAlbum").mockResolvedValue([{ message_id: 61 }, { message_id: 62 }]);
    const api = vi.spyOn(native, "telegramApi").mockResolvedValue({ message_id: 60 });
    expect(await telegram.route.sendFiles("tg:-100~3", ["/a.png", "/b.mp4"], "**끝났어요**\n시안 두 개예요")).toEqual(["61", "62"]);
    expect(album).toHaveBeenCalledWith("-100", ["/a.png", "/b.mp4"], { caption: "끝났어요\n시안 두 개예요", entities: [{ type: "bold", offset: 0, length: 4 }], thread: 3 });
    expect(api).not.toHaveBeenCalled();
    const one = vi.spyOn(native, "telegramSendFile").mockResolvedValue({ message_id: 63 });
    expect(await telegram.route.sendFiles("tg:-100~3", ["/a.png"], "끝났어요")).toEqual(["63"]);
    expect(one).toHaveBeenCalledWith("-100", "/a.png", { caption: "끝났어요", thread: 3 });
    expect(await telegram.route.sendFiles("tg:-100~3", ["/a.png", "/b.mp4"], "가".repeat(1100))).toEqual(["60", "61", "62"]);
    expect(last(album.mock.calls)[2]).toEqual({ caption: undefined, thread: 3 });
    album.mockRejectedValueOnce(new Error("이 파일들은 한 묶음으로 보낼 수 없어요"));
    one.mockClear();
    await telegram.route.sendFiles("tg:5", ["/a.png", "/c.pdf"], "끝났어요");
    expect(one.mock.calls).toEqual([["5", "/a.png", { caption: "끝났어요", thread: undefined }], ["5", "/c.pdf", { caption: undefined, thread: undefined }]]);
  });

  it("a reply carries what it replies to, its files too, however old it is", () => {
    const m = telegram.incoming({ message_id: 90, from: { id: 5, first_name: "HR" }, chat, date: 2, text: "이게 최종본 맞나?", reply_to_message: { message_id: 7, from: { id: 999 }, chat, date: 1, caption: "광고 영상이에요", video: { file_id: "V1", file_name: "ad.mp4" } } });
    expect(m.quoted).toEqual({ id: "7", who: SELF, name: "메타몽", text: "광고 영상이에요", files: ["tg-file:V1:ad.mp4"] });
    const topic = telegram.incoming({ message_id: 91, message_thread_id: 3, is_topic_message: true, from: owner, chat, date: 2, text: "안녕", reply_to_message: { message_id: 3, chat, date: 1 } });
    expect(topic.quoted).toBeUndefined();
  });

  it("pictures and videos go together, documents after them, and it remembers what it sent", async () => {
    telegram.recent.clear();
    const album = vi.spyOn(native, "telegramSendAlbum").mockResolvedValue([{ message_id: 71 }, { message_id: 72 }]);
    const one = vi.spyOn(native, "telegramSendFile").mockResolvedValue({ message_id: 73 });
    expect(await telegram.route.sendFiles("tg:-100~3", ["/r.mp4", "/caption.txt", "/shots.jpg"], "완성했습니다")).toEqual(["71", "72", "73"]);
    expect(album.mock.calls[0]).toEqual(["-100", ["/r.mp4", "/shots.jpg"], { caption: "완성했습니다", thread: 3 }]);
    expect(one.mock.calls).toEqual([["-100", "/caption.txt", { caption: undefined, thread: 3 }]]);
    const kept = await telegram.route.history("tg:-100~3");
    expect(kept.map((m) => [m.id, m.content, m.files])).toEqual([["71", "완성했습니다", ["r.mp4"]], ["72", "", ["shots.jpg"]], ["73", "", ["caption.txt"]]]);
  });

  it("files sent with the discord tool go with their words as one message, on the reply", async () => {
    const one = vi.spyOn(native, "telegramSendFile").mockResolvedValue({ message_id: 80 });
    const api = vi.spyOn(native, "telegramApi").mockResolvedValue(true);
    expect(await telegram.route.api("POST", "/channels/tg:-100/messages", { content: "여기요", message_reference: { message_id: "9" } }, ["/a.png"])).toEqual({ id: "80" });
    expect(one).toHaveBeenCalledWith("-100", "/a.png", { caption: "여기요", thread: undefined, replyTo: 9 });
    expect(api).not.toHaveBeenCalled();
  });

  it("keeps the group's talk over a restart", async () => {
    vi.useFakeTimers();
    try {
      let disk = "";
      vi.spyOn(native, "engineInfo").mockResolvedValue({ enginePath: null, engineVersion: null, dataDir: "/data", home: "/Users/me" });
      vi.spyOn(native, "fsRead").mockImplementation(async () => ({ text: disk, binary: false }) as never);
      vi.spyOn(native, "fsKeep").mockImplementation(async (_p, text) => ((disk = text), 1));
      await telegram.forget();
      await telegram.restore();
      telegram.onUpdate({ update_id: 1, message: { message_id: 31, from: { id: 5, first_name: "HR" }, chat, date: 1_700_000_000, text: "환불 기준이 뭐예요" } });
      telegram.onUpdate({ update_id: 2, edited_message: { message_id: 31, from: { id: 5, first_name: "HR" }, chat, date: 1_700_000_000, text: "환불 기준이 뭐예요?" } });
      expect(got).toHaveLength(1);
      await telegram.forget();
      expect(await telegram.route.history("tg:-100")).toEqual([]);
      await telegram.restore();
      expect((await telegram.route.history("tg:-100")).map((m) => m.content)).toEqual(["환불 기준이 뭐예요?"]);
      expect(await telegram.route.search!("tg:-100", { text: "환불" })).toMatchObject({ total: 1, messages: [{ id: "31" }] });
    } finally {
      await telegram.forget();
      vi.useRealTimers();
    }
  });

  it("a file that cannot go up takes neither the words nor the other files with it", async () => {
    vi.spyOn(native, "telegramSendAlbum").mockRejectedValue("이 파일들은 한 묶음으로 보낼 수 없어요");
    const one = vi.spyOn(native, "telegramSendFile").mockImplementation(async (_c, path) => (path === "/big.mp4" ? Promise.reject("텔레그램 봇은 50MB까지만 올릴 수 있어요 (big.mp4, 77MB)") : { message_id: 90 }));
    const api = vi.spyOn(native, "telegramApi").mockResolvedValue({ message_id: 91 });
    expect(await telegram.route.sendFiles("tg:5", ["/big.mp4", "/a.png"], "완성했어요")).toEqual(["90"]);
    expect(last(one.mock.calls)).toEqual(["5", "/a.png", { caption: "완성했어요", thread: undefined }]);
    expect(api).toHaveBeenCalledWith("sendMessage", { chat_id: "5", text: "첨부 실패 · big.mp4 · 텔레그램은 파일 하나에 50MB까지만 올릴 수 있어요." });
    api.mockClear();
    expect(await telegram.route.sendFiles("tg:5", ["/big.mp4"], "완성했어요")).toEqual(["91"]);
    expect((api.mock.calls[0][1] as any).text).toBe("완성했어요");
    await expect(telegram.route.sendFiles("tg:5", ["/big.mp4"])).rejects.toContain("50MB");
    await expect(telegram.route.api("POST", "/channels/tg:5/messages", { content: "여기요" }, ["/big.mp4", "/a.png"])).rejects.toThrow("못 올린 파일만 다시 보내 주세요: big.mp4");
  });

  it("several pictures sent at once are one message, whichever of them carries the words", async () => {
    vi.useFakeTimers();
    try {
      const from = { id: 5, first_name: "HR" };
      telegram.onUpdate({ update_id: 1, message: { message_id: 41, media_group_id: "g", from, chat, date: 1, photo: [{ file_id: "A" }], caption: "@metamong_bot 이걸로 만들어줘", caption_entities: [{ type: "mention", offset: 0, length: 13 }] } });
      telegram.onUpdate({ update_id: 2, message: { message_id: 42, media_group_id: "g", from, chat, date: 1, video: { file_id: "B" } } });
      expect(got).toHaveLength(0);
      vi.advanceTimersByTime(telegram.ALBUM.ms);
      expect(got).toHaveLength(1);
      expect((got[0] as any).message).toMatchObject({ id: "41", mentions: [SELF], files: ["tg-file:A:photo.jpg", "tg-file:B:video.mp4"] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens its own video from this Mac when someone replies to it, and fetches it when the file has changed since", async () => {
    vi.spyOn(native, "telegramSendFile").mockResolvedValue({ message_id: 95, video: { file_id: "SENT", file_unique_id: "U1", file_size: 30_000_000 } });
    const fetched = vi.spyOn(native, "telegramSaveFile").mockResolvedValue("/data/reel.mp4");
    const stat = vi.spyOn(native, "farStat").mockResolvedValue({ size: 30_000_000, modified: 1, dir: false });
    await telegram.route.sendFiles("tg:-100", ["/out/reel.mp4"], "완성");
    const m = telegram.incoming({ message_id: 96, from: { id: 5 }, chat, date: 2, text: "이게 최종본?", reply_to_message: { message_id: 95, from: { id: 999 }, chat, date: 1, video: { file_id: "AGAIN", file_unique_id: "U1", file_name: "reel.mp4" } } });
    expect(await telegram.route.saveFile(m.quoted!.files[0])).toBe("/out/reel.mp4");
    stat.mockResolvedValue({ size: 5, modified: 2, dir: false });
    expect(await telegram.route.saveFile(m.quoted!.files[0])).toBe("/data/reel.mp4");
    expect(fetched).toHaveBeenCalledWith("AGAIN", "reel.mp4");
  });

  it("reacts with an emoji Telegram takes", () => {
    expect(telegram.reactionOf("❤️")).toBe("❤");
    expect(telegram.reactionOf("😂")).toBe("🤣");
    expect(telegram.reactionOf("👍")).toBe("👍");
  });

  it("a thread is a forum topic where topics are on, and refused elsewhere so the work stays in the chat", async () => {
    const api = vi.spyOn(native, "telegramApi").mockImplementation(async (method: string, body: any) => (method === "getChat" ? { id: body.chat_id, is_forum: body.chat_id === "-100" } : method === "createForumTopic" ? { message_thread_id: 9 } : true));
    expect(await telegram.route.api("POST", "/channels/tg:-100/messages/1/threads", { name: "배포" })).toEqual({ id: "tg:-100~9" });
    await expect(telegram.route.api("POST", "/channels/tg:-200/messages/1/threads", { name: "배포" })).rejects.toThrow("토픽");
    await telegram.route.api("PATCH", "/channels/tg:-100~9", { name: "✅ 배포", archived: true });
    expect(api.mock.calls.map((c) => c[0])).toContain("closeForumTopic");
  });

  it("the owner's DM with the bot reaches the agent as the owner, and a click comes back as the button's own id", async () => {
    const api = vi.spyOn(native, "telegramApi").mockImplementation(async () => ({ message_id: 50 }));
    telegram.onUpdate({ update_id: 1, message: { message_id: 1, from: owner, chat: { id: 77, type: "private" }, date: 1, text: "안녕" } });
    expect(got[0]).toMatchObject({ kind: "message", message: { channel: "tg:77", author: { id: "111" }, content: "안녕", guild: null } });
    await telegram.route.api("POST", "/channels/tg:77/messages", { content: "고를래?", components: rows });
    const board = (last(api.mock.calls)[1] as any).reply_markup.inline_keyboard[0];
    telegram.onUpdate({ update_id: 2, callback_query: { id: "q1", from: owner, data: board[1].callback_data, message: { message_id: 50, chat: { id: 77, type: "private" }, date: 1 } } });
    expect(got[1]).toMatchObject({ kind: "interaction", interaction: { kind: "component", custom_id: "ondra:pick:d1:merge", message: "50", channel: "tg:77", user: { id: "111" } } });
    await telegram.route.reply("tg:q1", { content: "이미 답한 질문이에요", flags: 64 });
    expect(api).toHaveBeenLastCalledWith("answerCallbackQuery", { callback_query_id: "q1", text: "이미 답한 질문이에요" });
  });

  it("a button that opens a form asks its fields one by one in the chat", async () => {
    vi.spyOn(native, "telegramApi").mockImplementation(async () => ({ message_id: 60 }));
    vi.spyOn(native, "discordModalSet");
    await native.discordModalSet("ondra:own:d1", { custom_id: "ondra:ownsent:d1", title: "배포할까?", components: [{ type: 1, components: [{ type: 4, custom_id: "a", label: "답", required: true }] }] });
    await telegram.route.api("POST", "/channels/tg:77/messages", { content: "고를래?", components: rows });
    const board = (last(vi.mocked(native.telegramApi).mock.calls)[1] as any).reply_markup.inline_keyboard[0];
    telegram.onUpdate({ update_id: 3, callback_query: { id: "q2", from: owner, data: board[2].callback_data, message: { message_id: 60, chat: { id: 77, type: "private" }, date: 1 } } });
    await vi.waitFor(() => expect(vi.mocked(native.telegramApi).mock.calls.some((c) => (c[1] as any)?.text === "답")).toBe(true));
    telegram.onUpdate({ update_id: 4, message: { message_id: 61, from: owner, chat: { id: 77, type: "private" }, date: 2, text: "내일 해" } });
    await vi.waitFor(() => expect(last(got)).toMatchObject({ kind: "interaction", interaction: { kind: "modal", custom_id: "ondra:ownsent:d1", fields: { a: "내일 해" } } }));
    await native.discordModalSet("ondra:own:d1", null);
  });
});

describe("Slack", () => {
  beforeEach(() => slack.setMe({ user: "UBOT", bot: "BBOT", team: "회사", teamId: "T1" }));

  it("reads Slack's markup: its own mention, people, channels, links", () => {
    expect(slack.fromSlack("<@UBOT> <@UOWNER|성윤> <#C1|general> <https://x.dev|x> &lt;3")).toEqual({ text: `<@${SELF}> <@111> #general https://x.dev <3`, mentions: [SELF, "111"] });
    expect(slack.toSlack("**됐어** <@111> <#sl:C9>")).toBe("*됐어* <@UOWNER> <#C9>");
  });

  it("a thread reply is its own channel, and the bot's own messages are its own", () => {
    const m = slack.shaped({ type: "message", user: "U2", text: "ㅇㅋ", ts: "2.0", thread_ts: "1.0", parent_user_id: "UBOT", channel: "C1" }, "C1", { name: "민수" });
    expect(m.channel).toBe("sl:C1~1.0");
    expect(m.guild).toBe("sl:T1");
    expect(m.reply_to).toBe(SELF);
    expect(slack.shaped({ type: "message", bot_id: "BBOT", text: "hi", ts: "3.0" }, "D1", { name: "bot" }).author.id).toBe(SELF);
  });

  it("turns buttons and menus into blocks, and a chosen one into a check", () => {
    const b = slack.blocks("고를래?", rows) as any[];
    expect(b[0]).toEqual({ type: "section", text: { type: "mrkdwn", text: "고를래?" } });
    expect(b[1].elements.map((e: any) => e.action_id)).toEqual(["ondra:pick:d1:pr", "ondra:pick:d1:merge", "ondra:own:d1"]);
    const menu = slack.blocks("", [{ type: 1, components: [{ type: 3, custom_id: "ondra:field:d1:0", options: [{ label: "환경: 운영", value: "운영", default: true }, { label: "환경: 개발", value: "개발" }] }] }]) as any[];
    expect(menu[0].elements[0]).toMatchObject({ type: "static_select", action_id: "ondra:field:d1:0", initial_option: { value: "운영" } });
    const done = slack.blocks("고를래?", [{ type: 1, components: [{ type: 2, style: 3, label: "합치기", custom_id: "x", disabled: true }] }]) as any[];
    expect(done[1]).toEqual({ type: "context", elements: [{ type: "mrkdwn", text: "✓ 합치기" }] });
  });

  it("a form is a Slack modal that remembers where it came from", () => {
    const v = slack.slackModal({ custom_id: "ondra:ownsent:d1", title: "배포할까? 길게 쓴 제목이 잘려요", components: [{ type: 1, components: [{ type: 4, custom_id: "a", label: "답", style: 2, required: true }] }] }, { channel: "sl:C1", message: "1.0" }) as any;
    expect(v.title.text.length).toBeLessThanOrEqual(24);
    expect(v.blocks[0]).toMatchObject({ type: "input", block_id: "a", optional: false, element: { type: "plain_text_input", multiline: true } });
    expect(JSON.parse(v.private_metadata)).toEqual({ channel: "sl:C1", message: "1.0", custom_id: "ondra:ownsent:d1" });
  });

  it("a message and a click reach the agent; a modal sent back carries its fields", async () => {
    vi.spyOn(native, "slackApi").mockImplementation(async (method: string) => (method === "users.info" ? { user: { name: "lyu", profile: { display_name: "성윤" } } } : method === "conversations.info" ? { channel: { name: "general" } } : { ok: true }));
    slack.onEvent("events_api", { event: { type: "message", user: "UOWNER", text: "<@UBOT> 배포해", ts: "5.0", channel: "C1", channel_type: "channel" } });
    await vi.waitFor(() => expect(got[0]).toMatchObject({ kind: "message", message: { channel: "sl:C1", author: { id: "111", name: "성윤" }, content: `<@${SELF}> 배포해`, mentions: [SELF] } }));
    slack.onEvent("interactive", { type: "block_actions", user: { id: "UOWNER" }, channel: { id: "C1" }, message: { ts: "6.0" }, actions: [{ action_id: "ondra:field:d1:0", type: "static_select", selected_option: { value: "운영" } }] });
    await vi.waitFor(() => expect(got[1]).toMatchObject({ kind: "interaction", interaction: { kind: "component", custom_id: "ondra:field:d1:0", values: ["운영"], message: "6.0" } }));
    slack.onEvent("interactive", { type: "view_submission", user: { id: "UOWNER" }, view: { private_metadata: JSON.stringify({ custom_id: "ondra:ownsent:d1", channel: "sl:C1", message: "6.0" }), state: { values: { a: { v: { value: "내일" } } } } } });
    await vi.waitFor(() => expect(got[2]).toMatchObject({ kind: "interaction", interaction: { kind: "modal", custom_id: "ondra:ownsent:d1", fields: { a: "내일" } } }));
  });

  it("knows common emoji by their Slack names", () => {
    expect(slack.emojiName("👍")).toBe("+1");
    expect(slack.emojiName("❤️")).toBe("heart");
    expect(slack.emojiName(":party_parrot:")).toBe("party_parrot");
    expect(slack.emojiName("🦄")).toBeUndefined();
  });
});

describe("iMessage", () => {
  const row = (over: Partial<native.IMessageRow> = {}): native.IMessageRow => ({ row: 1, guid: "G1", chat: "iMessage;-;+8210", ident: "+8210", title: "", group: false, handle: "+8210", mine: false, text: "안녕", files: [], at: 1_700_000_000_000, reaction: false, ...over });

  it("the owner's text reaches the agent as the owner; its own and taps don't", () => {
    imessage.onRow(row());
    imessage.onRow(row({ guid: "G2", mine: true }));
    imessage.onRow(row({ guid: "G3", reaction: true }));
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: "message", message: { channel: "im:iMessage;-;+8210", guild: null, author: { id: "111" } } });
  });

  it("a group chat reads as a place others share", () => {
    const m = imessage.shaped(row({ chat: "iMessage;+;chat1", group: true, handle: "+8299", title: "가족" }));
    expect(m.guild).toBe("im:iMessage;+;chat1");
    expect(m.author.id).toBe("im:+8299");
  });

  it("a question goes out with its choices numbered, to answer by number", async () => {
    const send = vi.spyOn(native, "imessageSend").mockResolvedValue();
    await imessage.route.api("POST", "/channels/im:iMessage;-;+8210/messages", { content: "🔒 배포\n-# Ondra 앱에서 답해도 돼요", components: rows });
    expect(send).toHaveBeenCalledWith("iMessage;-;+8210", "🔒 배포\nOndra 앱에서 답해도 돼요\n1. PR로 올리기\n2. 합치기");
    expect(await imessage.route.api("POST", "/users/@me/channels", { recipient_id: "111" })).toEqual({ id: "im:iMessage;-;+8210" });
  });
});

describe("the engine's Discord calls reach the right messenger", () => {
  it("routes by the id's prefix, and leaves Discord's own ids alone", async () => {
    const route = { ...telegram.route, send: vi.fn(async () => ["9"]), api: vi.fn(async () => ({ id: "9" })) };
    native.setChatRoute("tg", route);
    try {
      expect(await native.discordSend("tg:5", "hi")).toEqual(["9"]);
      expect(route.send).toHaveBeenCalledWith("tg:5", "hi", undefined, undefined);
      await native.discordApi("PATCH", "/channels/tg:5/messages/9", { components: [] });
      expect(route.api).toHaveBeenCalledWith("PATCH", "/channels/tg:5/messages/9", { components: [] }, undefined);
      native.setOwnerDmRoute((to) => (to === "111" ? "tg:77" : undefined));
      expect(await native.discordApi("POST", "/users/@me/channels", { recipient_id: "111" })).toEqual({ id: "tg:77" });
      expect(await native.discordApi("POST", "/users/@me/channels", { recipient_id: "tg:5" })).toEqual({ id: "9" });
      await expect(native.discordSend("sl:C1", "hi")).rejects.toThrow("꺼져 있어요");
    } finally {
      native.setChatRoute("tg", undefined);
      native.setOwnerDmRoute(undefined);
    }
  });
});

describe("changing messengers from another device", () => {
  it("saves a token on the device that runs the agent", async () => {
    const { setAgentShared } = await import("../appSettings");
    const tg = vi.spyOn(native, "telegramTokenSet").mockResolvedValue(undefined as never);
    const sl = vi.spyOn(native, "slackTokenSet").mockResolvedValue(undefined as never);
    setState("settings", "agent", "on", false);
    await setAgentShared("agent.messengerToken", { slot: "telegram", value: " 1:abc " });
    await setAgentShared("agent.messengerToken", { slot: "slackApp", value: "xapp-1" });
    expect(tg).toHaveBeenCalledWith("1:abc");
    expect(sl).toHaveBeenCalledWith("app", "xapp-1");
    await expect(setAgentShared("agent.messengerToken", { slot: "discord", value: "x" })).rejects.toThrow("bad request");
    await expect(setAgentShared("agent.messengerToken", { slot: "telegram", value: "" })).rejects.toThrow("bad request");
  });

  it("switches a messenger, unlinks an owner and picks where questions go", async () => {
    const { setAgentShared } = await import("../appSettings");
    setState("settings", "agent", { on: false, name: "메타몽", ownerId: "tg:77", owners: { telegram: "77", slack: "UOWNER" }, dmOn: "telegram" });
    await setAgentShared("agent.messengerOn", { via: "slack", on: false });
    expect(state.settings.agent?.messengers?.slack).toBe(false);
    await setAgentShared("agent.dmOn", "slack");
    expect(state.settings.agent?.dmOn).toBe("slack");
    await setAgentShared("agent.unlink", "telegram");
    expect(state.settings.agent?.owners).toEqual({ slack: "UOWNER" });
    expect(state.settings.agent?.ownerId).toBeUndefined();
    await expect(setAgentShared("agent.dmOn", "kakao")).rejects.toThrow("bad request");
    await expect(setAgentShared("agent.messengerOn", { via: "discord", on: true })).rejects.toThrow("bad request");
  });

  it("hands out a link code made on that device", async () => {
    const { setAgentShared } = await import("../appSettings");
    const code = String(await setAgentShared("agent.claim", true));
    expect(code).toMatch(/^\d{6}$/);
    expect(tryClaim("telegram", "99", code)).toBe(true);
  });
});

describe("pictures and places from other messengers", () => {
  it("sends a Telegram photo on to the device that does the work", async () => {
    const { withPictures } = await import("../discord");
    const far = await import("../far");
    vi.spyOn(native, "discordSaveFile").mockResolvedValue("/here/attachments/telegram/1-photo.jpg");
    const sent = vi.spyOn(far, "sendFiles").mockResolvedValue(["/there/uploads/photo.jpg"]);
    const text = await withPictures("이거 봐\ntg-file:AB:photo.jpg", ["tg-file:AB:photo.jpg"], { host: "h1" });
    expect(sent).toHaveBeenCalledWith("h1", ["/here/attachments/telegram/1-photo.jpg"]);
    expect(text).toBe("이거 봐\n\n첨부한 파일:\n- /there/uploads/photo.jpg");
  });

  it("says so when a photo can't be fetched instead of leaving a link nobody can open", async () => {
    const { withPictures } = await import("../discord");
    vi.spyOn(native, "discordSaveFile").mockRejectedValue(new Error("too big"));
    const text = await withPictures("봐\ntg-file:AB:photo.jpg", ["tg-file:AB:photo.jpg"]);
    expect(text).not.toContain("tg-file:");
    expect(text).toContain("could not be fetched: too big");
  });

  it("follows a channel's place inside its topics and threads", async () => {
    const { placeFor } = await import("../agentPlaces");
    setState("spaces", [{ id: "s1", label: "일", path: "/w" } as never, { id: "s2", label: "딴", path: "/x" } as never]);
    const a = { on: true, name: "메타몽", space: "s1", places: [{ channel: "tg:-100", space: "s2" }] };
    expect(placeFor(a, "tg:-100~7")).toEqual(placeFor(a, "tg:-100"));
    expect(placeFor(a, "tg:-200~7")).toEqual(placeFor(a, undefined));
  });

  it("lets another device pick a messenger channel as a place", async () => {
    const { checkedPlaces } = await import("../appSettings");
    expect(checkedPlaces([{ channel: "tg:-100" }, { channel: "sl:C1" }, { channel: "im:chat123" }, { channel: "123" }]).map((p) => p.channel)).toEqual(["tg:-100", "sl:C1", "im:chat123", "123"]);
    expect(() => checkedPlaces([{ channel: "tg:-100~7" }])).toThrow("bad request");
    expect(() => checkedPlaces([{ channel: "xx:1" }])).toThrow("bad request");
  });
});
