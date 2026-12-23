import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState } from "../state/store";
import * as discord from "./discord";
import { chatIds, discordHands } from "./discordHands";

describe("the Discord agent's hands", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("settings", "agent", { on: true, name: "메타몽", ownerId: "1" });
    vi.spyOn(native, "discordGuilds").mockResolvedValue([{ id: "g1", name: "작업방" }] as never);
  });

  it("are its own chat's only: not the user's main, not a job", async () => {
    expect(await discordHands("captain:home~@agent", { action: "servers" })).toEqual({ servers: [{ id: "g1", name: "작업방" }] });
    expect(await discordHands("captain:home", { action: "servers" })).toHaveProperty("error");
    expect(await discordHands("captain:home~ondra", { action: "servers" })).toHaveProperty("error");
    expect(await discordHands("t123", { action: "servers" })).toHaveProperty("error");
  });

  it("read a channel's recent messages, oldest first, its own marked", async () => {
    vi.spyOn(discord, "botUserId").mockReturnValue("b1");
    const history = vi.spyOn(native, "discordHistory").mockResolvedValue([
      { id: "m1", channel: "c1", author: { id: "1", name: "주인", bot: false }, content: "지워봐", mentions: [], files: [], at: "t1" },
      { id: "m2", channel: "c1", author: { id: "b1", name: "메타몽", bot: true }, content: "-# 진행", mentions: [], reply_msg: "m1", files: [], at: "t2" },
    ]);
    expect(await discordHands("captain:home~@agent", { action: "read", channel: "c1", limit: 5, before: "m9" })).toEqual({
      messages: [
        { id: "m1", at: "t1", from: "주인", fromId: "1", text: "지워봐" },
        { id: "m2", at: "t2", from: "메타몽", fromId: "b1", you: true, replyTo: "m1", text: "-# 진행" },
      ],
    });
    expect(history).toHaveBeenCalledWith("c1", "m9", 5);
    expect(await discordHands("captain:home~@agent", { action: "read" })).toHaveProperty("error");
  });

  it("search finds what someone said however far back, waiting while Discord still indexes the server", async () => {
    vi.useFakeTimers();
    vi.spyOn(discord, "botUserId").mockReturnValue("b1");
    const hit = { id: "m7", channel_id: "c1", timestamp: "t7", content: "ㅋㅋ 몰라 나 잠", author: { id: "783", username: "jw", global_name: "정원" } };
    const api = vi.spyOn(native, "discordApi")
      .mockResolvedValueOnce({ message: "Index not yet available. Try again later", code: 110000, retry_after: 2 } as never)
      .mockResolvedValueOnce({ total_results: 30, messages: [[hit]] } as never);
    const found = discordHands("captain:home~@agent", { action: "search", server: "g1", from: "783" });
    await vi.advanceTimersByTimeAsync(2100);
    expect(await found).toEqual({ total: 30, messages: [{ id: "m7", channel: "c1", at: "t7", from: "정원", fromId: "783", text: "ㅋㅋ 몰라 나 잠" }], more: expect.any(String) });
    expect(api).toHaveBeenLastCalledWith("GET", "/guilds/g1/messages/search?author_id=783");
    expect(await discordHands("captain:home~@agent", { action: "search", server: "g1" })).toHaveProperty("error");
    vi.useRealTimers();
  });

  it("delete one message or several, saying which failed", async () => {
    vi.spyOn(native, "discordApi").mockRejectedValue("디스코드가 거절했어요 (403 Forbidden): Missing Permissions");
    const del = vi.spyOn(native, "discordDelete").mockImplementation(async (_c, id) => {
      if (id === "m3") throw "디스코드가 거절했어요 (404 Not Found): Unknown Message";
    });
    expect(await discordHands("captain:home~@agent", { action: "delete_messages", channel: "c1", message: "m1" })).toEqual({ deleted: ["m1"] });
    expect(await discordHands("captain:home~@agent", { action: "delete_messages", channel: "c1", messages: ["m2", "m3"] })).toEqual({
      deleted: ["m2"],
      failed: { m3: "디스코드가 거절했어요 (404 Not Found): Unknown Message" },
    });
    expect(del).toHaveBeenCalledWith("c1", "m2");
    expect(await discordHands("captain:home~@agent", { action: "delete_messages", messages: ["m1"] })).toHaveProperty("error");
    expect(await discordHands("captain:home~@agent", { action: "delete_messages", channel: "c1", messages: Array.from({ length: 101 }, (_, i) => `x${i}`) })).toHaveProperty("error");
    expect(del).toHaveBeenCalledTimes(3);
  });

  it("delete with a channel and messages takes the messages away, never the channel", async () => {
    const gone = vi.spyOn(native, "discordChannelDelete").mockResolvedValue();
    const del = vi.spyOn(native, "discordDelete").mockResolvedValue();
    const api = vi.spyOn(native, "discordApi").mockResolvedValue(undefined as never);
    const messages = Array.from({ length: 15 }, (_, i) => `15760810672476693${String(i).padStart(2, "0")}`);
    expect(await discordHands("captain:home~@agent", { action: "delete", channel: "1576072833891836045", messages })).toEqual({ deleted: messages });
    expect(api).toHaveBeenCalledWith("POST", "/channels/1576072833891836045/messages/bulk-delete", { messages });
    expect(await discordHands("captain:home~@agent", { action: "delete", channel: "c1", message: "m1" })).toEqual({ deleted: ["m1"] });
    expect(del).toHaveBeenCalledWith("c1", "m1");
    expect(await discordHands("captain:home~@agent", { action: "delete", channel: "c1" })).toHaveProperty("error");
    expect(await discordHands("captain:home~@agent", { action: "delete_channel", channel: "c1", messages: ["m1"] })).toHaveProperty("error");
    expect(gone).not.toHaveBeenCalled();
    expect(await discordHands("captain:home~@agent", { action: "delete_channel", channels: ["c1", "c2"] })).toEqual({ deleted: ["c1", "c2"] });
    expect(gone).toHaveBeenCalledTimes(2);
  });

  it("several messages at once that Discord won't take in bulk (older than two weeks) go one by one", async () => {
    vi.spyOn(native, "discordApi").mockRejectedValue("디스코드가 거절했어요 (400 Bad Request): You can only bulk delete messages that are under 14 days old.");
    const del = vi.spyOn(native, "discordDelete").mockResolvedValue();
    expect(await discordHands("captain:home~@agent", { action: "delete_messages", channel: "c1", messages: ["m1", "m2", "m1"] })).toEqual({ deleted: ["m1", "m2"] });
    expect(del).toHaveBeenCalledTimes(2);
  });

  it("everything else a bot can do: buttons and files, edits, reactions, a slash command's answer, any API call", async () => {
    const api = vi.spyOn(native, "discordApi").mockImplementation(async () => ({ id: "m9" }));
    const react = vi.spyOn(native, "discordReact").mockResolvedValue();
    const reply = vi.spyOn(native, "discordInteractionReply").mockResolvedValue({ id: "r1" });
    const rows = [{ type: 1, components: [{ type: 2, style: 1, label: "배포", custom_id: "deploy" }] }];
    expect(await discordHands("captain:home~@agent", { action: "send", channel: "c1", text: "할까?", components: rows, files: ["/tmp/a.png"] })).toEqual({ sent: ["m9"], attached: ["a.png"] });
    expect(api).toHaveBeenLastCalledWith("POST", "/channels/c1/messages", { content: "할까?", components: rows, allowed_mentions: { parse: [] } }, ["/tmp/a.png"]);
    vi.spyOn(native, "farStat").mockResolvedValue({ dir: false, modified: 1, size: 2048 });
    await discordHands("captain:home~@agent", { action: "send", channel: "c1", text: "판 올렸어\n![](/tmp/metachess/board.png)", components: rows });
    expect(api).toHaveBeenLastCalledWith("POST", "/channels/c1/messages", { content: "판 올렸어", components: rows, allowed_mentions: { parse: [] } }, ["/tmp/metachess/board.png"]);
    await discordHands("captain:home~@agent", { action: "edit", channel: "c1", message: "m9", components: [] });
    expect(api).toHaveBeenLastCalledWith("PATCH", "/channels/c1/messages/m9", { components: [], allowed_mentions: { parse: [] } });
    await discordHands("captain:home~@agent", { action: "react", channel: "c1", message: "m9", emoji: "👍" });
    expect(react).toHaveBeenCalledWith("c1", "m9", "👍");
    await discordHands("captain:home~@agent", { action: "respond", interaction: "i1", text: "됨" });
    expect(reply).toHaveBeenCalledWith("i1", { content: "됨", allowed_mentions: { parse: [] } }, false);
    await discordHands("captain:home~@agent", { action: "api", method: "put", path: "/channels/c1/pins/m9" });
    expect(api).toHaveBeenLastCalledWith("PUT", "/channels/c1/pins/m9", undefined, undefined);
    expect(await discordHands("captain:home~@agent", { action: "api", path: "https://evil.example" })).toHaveProperty("error");
    api.mockResolvedValueOnce({ id: "w1", token: "SECRET", channel_id: "c1" });
    expect(await discordHands("captain:home~@agent", { action: "api", method: "POST", path: "/channels/c1/webhooks", body: { name: "x" } })).toEqual({ result: { id: "w1", channel_id: "c1" } });
  });

  it("takes a Telegram message link or a bare group id, and searches there without going to Discord", async () => {
    expect(chatIds({ message: "https://t.me/c/3573607802/478/12515" })).toMatchObject({ channel: "tg:-1003573607802~478", message: "12515" });
    expect(chatIds({ channel: "tg:-1001~2", messages: ["t.me/c/1/2/8", "9"] })).toMatchObject({ channel: "tg:-1001~2", messages: ["8", "9"] });
    expect(chatIds({ channel: "-1003573607802~478" })).toEqual({ channel: "tg:-1003573607802~478" });
    expect(chatIds({ channel: "1575415328895148085" })).toEqual({ channel: "1575415328895148085" });
    const api = vi.spyOn(native, "discordApi").mockClear();
    const search = vi.fn(async () => ({ total: 1, messages: [{ id: "5", channel: "tg:-1001~2", author: { id: "tg:8", name: "HR", bot: false }, content: "환불", mentions: [], files: [], at: "t5" }] }));
    native.setChatRoute("tg", { search } as never);
    try {
      expect(await discordHands("captain:home~@agent", { action: "search", server: "-1001", text: "환불" })).toMatchObject({ total: 1, messages: [{ id: "5", from: "HR" }] });
      expect(search).toHaveBeenCalledWith("tg:-1001", expect.objectContaining({ text: "환불" }));
      expect(api).not.toHaveBeenCalled();
    } finally {
      native.setChatRoute("tg", undefined);
    }
  });
});
