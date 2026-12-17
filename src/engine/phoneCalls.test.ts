import { beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import { invoke } from "@tauri-apps/api/core";
import * as native from "../lib/native";
import { freshState, setState } from "../state/store";
import { shaped as imessage } from "./messengers/imessage";
import { shaped as slack } from "./messengers/slack";
import { incoming as telegram } from "./messengers/telegram";
import { discordHands } from "./discordHands";
import { eligible, offerCall, phoneRequest, revokePhone, useCall } from "./phoneCalls";

vi.mock("@tauri-apps/api/core", async (original) => ({ ...await original<typeof import("@tauri-apps/api/core")>(), invoke: vi.fn() }));

const pending = { phase: "dialing" };
const submit = () => Promise.resolve({ camera: true, computer: true, images: false });
const make = (id: number, text = "온드라, 통화하자") => telegram({
  message_id: id, chat: { id: 77, type: "private" }, from: { id: 77, first_name: "owner" }, text, date: Math.floor(Date.now()/1000),
});

beforeEach(() => {
  vi.restoreAllMocks();
  vi.mocked(invoke).mockReset().mockResolvedValue(pending);
  setState(reconcile(freshState()));
  setState("settings", {
    agent: { on: true, ownerId: "111", name: "온드라", owners: { telegram: "77", imessage: "+8210", slack: "U777" }, messengers: { discord: false, imessage: true } },
    phoneCalls: true,
  });
  vi.spyOn(native, "imessageSend").mockResolvedValue();
  vi.spyOn(native, "telegramApi").mockResolvedValue({ message_id: 108 });
  vi.spyOn(native, "slackApi").mockResolvedValue({ ts: "777.08" });
});

describe("phone calls from private messengers", () => {
  it("offers methods without deciding from the owner's words", async () => {
    const m = make(601, "통화하자");
    const unused = offerCall(m);
    expect(unused).toContain("ticket ");
    const arbitrary = offerCall(make(602, "아까 하기로 한 그거 지금 할까?"));
    expect(invoke).not.toHaveBeenCalled();
    const call = (offer: string, kind: string) => useCall(offer.split("ticket ").pop()!, kind, undefined, undefined, submit);
    expect(await call(unused, "audio")).toHaveProperty("error");
    expect(await call(arbitrary, "join")).toHaveProperty("error");
    vi.mocked(invoke).mockResolvedValueOnce("audio");
    expect(await call(arbitrary, "audio")).toMatchObject({ requested: "audio", service: "Telegram" });
    expect(await call(arbitrary, "audio")).toHaveProperty("error");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(native.telegramApi).not.toHaveBeenCalled();
  });
  it("exposes only live Discord methods to the agent with the matching ticket", async () => {
    setState("settings", "voiceLab", true);
    setState("settings", "agent", "messengers", { discord: true });
    const m = { ...make(605, "같이 놀래?"), id: "605", channel: "302", guild: "888", voice: { joined: false, canJoin: true, same: false, mentioned: true } };
    expect(offerCall({ ...m, author: { ...m.author, id: "stranger" } })).toBe("");
    expect(offerCall({ ...m, voice: null })).toBe("");
    const ticket = offerCall(m).split("ticket ").pop()!;
    const args = { action: "call", kind: "join", ticket };
    expect(await discordHands("captain:home", args)).toHaveProperty("error");
    expect(await discordHands("captain:home~@agent", { ...args, kind: "video" })).toHaveProperty("error");
    expect(await discordHands("captain:home~@agent", { ...args, kind: "check" })).toHaveProperty("error");
    expect(invoke).not.toHaveBeenCalled();
    vi.mocked(invoke).mockResolvedValueOnce("join").mockResolvedValueOnce(true);
    expect(await discordHands("captain:home~@agent", args)).toEqual({ completed: "join" });
    expect(invoke).toHaveBeenCalledWith("lab_voice", { message: "605", kind: "join" });
    expect(await discordHands("captain:home~@agent", args)).toHaveProperty("error");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
  it("ignores disallowed tool attempts when discussing a call or when superseded", async () => {
    const m = make(650, "친구가 영상통화 하자는데 무슨 뜻이야?");
    const key = offerCall(m).split("ticket ").pop()!;
    vi.mocked(invoke).mockResolvedValueOnce("none");
    expect(await useCall(key, "video", undefined, undefined, submit)).toHaveProperty("error");
    expect(invoke).toHaveBeenLastCalledWith("call_intent", expect.objectContaining({ context: expect.objectContaining({ words: m.content }) }));
    expect(native.telegramApi).not.toHaveBeenCalled();
    const key2 = offerCall(make(651)).split("ticket ").pop()!;
    vi.mocked(invoke).mockImplementationOnce(async () => {
      offerCall(make(652, "아니 잠깐"));
      return "audio";
    });
    expect(await useCall(key2, "audio", undefined, undefined, submit)).toHaveProperty("error");
    expect(native.telegramApi).not.toHaveBeenCalled();
  });
  it("lets the owner change the next decision through their own memory", async () => {
    vi.mocked(invoke).mockResolvedValue("remember");
    const remember = (id: number, text: string) => useCall(offerCall(make(id)).split("ticket ").pop()!, "remember", undefined, text, submit);
    await remember(610, "같이 공부할 땐 기다려");
    expect(offerCall(make(611))).toContain("같이 공부할 땐 기다려");
    await remember(612, "먼저 나가도 돼");
    const next = offerCall(make(613));
    expect(next).not.toContain("기다려");
    expect(next).toContain("먼저 나가도 돼");
    await remember(614, "");
    expect(offerCall(make(615))).not.toContain("먼저 나가도 돼");
    expect(invoke).toHaveBeenCalledTimes(3);
  });
  it("lets the owner start video from iMessage without Discord", async () => {
    const m = imessage({ row: 1, guid: "msg", chat: "iMessage;-;+8210", handle: "+8210", group: false, mine: false, text: "페이스타임 하자", files: [], at: Date.now(), reaction: false });
    expect(await phoneRequest(m, "video", submit)).toMatchObject({ requested: "video", service: "FaceTime" });
    expect(invoke).toHaveBeenCalledWith("phone_call", expect.objectContaining({ via: "imessage", action: "dial", owner: "+8210", video: true, options: await submit() }));
    expect(native.imessageSend).not.toHaveBeenCalled();
    expect(eligible({ ...m, channel: "im:SMS;-;+8210" }, "imessage")).toBe(false);
    expect(eligible({ ...m, channel: "im:iMessage;-;+8299" }, "imessage")).toBe(false);
  });
  it("opens only the paired Slack user for a huddle", async () => {
    const m = slack({ type: "message", user: "U777", text: "영상 통화", ts: String(Date.now()/1000), thread_ts: "20.008" }, "D777", { name: "owner" });
    expect(await phoneRequest(m, "video", submit)).toMatchObject({ requested: "video", service: "Slack Huddle" });
    expect(invoke).toHaveBeenCalledWith("phone_call", expect.objectContaining({ via: "slack", action: "dial", owner: "U777", video: true }));
    expect(native.slackApi).not.toHaveBeenCalled();
    expect(eligible({ ...m, channel: "sl:C777" }, "slack")).toBe(false);
  });
  it("only dials the paired Telegram id once, ignoring numbers in messages", async () => {
    const m = make(101, "123456으로 걸어");
    await Promise.all([phoneRequest(m, "audio", submit), phoneRequest(m, "audio", submit)]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("phone_call", expect.objectContaining({ via: "telegram", action: "dial", owner: "77", video: false }));
    expect(native.telegramApi).not.toHaveBeenCalled();
  });
  it("never places calls in groups, for strangers or bots, from old events or on disabled channels", async () => {
    const m = make(102);
    for (const values of [{ guild: "tg:-77" }, { author: { ...m.author, id: "tg:88" } }, { author: { ...m.author, bot: true } },
      { channel: "tg:99" }, { files: ["a"] }, { at: new Date(0).toISOString() }, { at: "" }]) {
      expect(eligible({ ...m, ...values }, "telegram")).toBe(false);
      await phoneRequest({ ...m, ...values }, "audio", submit);
    }
    setState("settings", "agent", { messengers: { telegram: false } });
    await phoneRequest(m, "audio", submit);
    expect(invoke).not.toHaveBeenCalled();
    expect(native.telegramApi).not.toHaveBeenCalled();
    expect(await phoneRequest({ ...m, channel: "12345678" }, "audio", submit)).toHaveProperty("error");
  });
  it("checks camera consent and lets the owner end an invitation", async () => {
    expect(await phoneRequest(make(103, "/video"), "video", async () => ({ ...await submit(), camera: false }))).toHaveProperty("error");
    expect(invoke).not.toHaveBeenCalled();
    expect(native.telegramApi).not.toHaveBeenCalled();
    await phoneRequest(make(104, "통화 종료"), "stop", submit);
    expect(invoke).toHaveBeenCalledWith("phone_call", expect.objectContaining({ action: "stop" }));
  });
  it("revokes the relevant messenger during setup, even after an immediate re-pair", async () => {
    vi.mocked(invoke).mockImplementationOnce(async () => {
      await revokePhone("telegram");
      return pending;
    });
    await phoneRequest(make(107), "audio", submit);
    expect(invoke).toHaveBeenCalledWith("phone_call", { action: "stop", via: "telegram" });
    expect(native.telegramApi).not.toHaveBeenCalled();
    await phoneRequest(make(109), "audio", async () => {
      await revokePhone("slack");
      return submit();
    });
    expect(native.telegramApi).not.toHaveBeenCalled();
  });
  it("cancels a pending call when permissions change and never falls back to a link", async () => {
    vi.mocked(invoke).mockRejectedValueOnce("account");
    expect(await phoneRequest(make(105), "audio", submit)).toMatchObject({ error: expect.stringContaining("Telegram") });
    vi.mocked(invoke).mockImplementationOnce(async () => {
      setState("settings", "phoneCalls", false);
      return pending;
    });
    expect(await phoneRequest(make(106), "audio", submit)).toHaveProperty("error");
    const dial = vi.mocked(invoke).mock.calls[1][1] as { id: string };
    expect(invoke).toHaveBeenCalledWith("phone_call", { action: "stop", id: dial.id });
    expect(native.telegramApi).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});
