import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reconcile } from "solid-js/store";
import * as native from "../lib/native";
import { freshState, setState, taskById } from "../state/store";
import type { Task } from "../state/types";
import { handle } from "./bridge";
import { endChat } from "./captain";
import { channelOf } from "./discord";
import { resetWorkLog, workTick } from "./workLog";

const job = (extra: Partial<Task> = {}) => ({
  id: "root", space: "home", status: "running", title: "Review", webhook: "event", routine: "r", agent: { channel: "100" }, entries: [], ...extra,
}) as Task;
const open = (worker = "root") => handle({ op: "job_thread", worker, args: { name: "Issue 2", channel: "999", id: "root" } });

describe("webhook job delivery", () => {
  beforeEach(() => {
    setState(reconcile(freshState()));
    setState("settings", "agent", { on: true, name: "Bot" });
    setState("routines", [{ id: "r", agent: { channel: "100" } } as never]);
    resetWorkLog();
    vi.spyOn(native, "discordApi").mockResolvedValue({ id: "200", type: 11, parent_id: "100" });
    vi.spyOn(native, "discordTyping").mockResolvedValue();
    vi.spyOn(native, "discordSend").mockResolvedValue(["message"]);
    vi.spyOn(native, "discordSendFile").mockResolvedValue(["file"]);
  });
  afterEach(() => vi.restoreAllMocks());

  it("does not send or schedule an end reply for an unconfirmed job even when it fails", async () => {
    setState("tasks", [job(), job({ id: "child", parentId: "root", webhook: undefined })]);
    await workTick(1);
    expect(native.discordTyping).not.toHaveBeenCalled();
    expect(channelOf("child")).toBeUndefined();
    setState("tasks", 0, { status: "failed", error: "error" });
    expect(endChat(taskById("root")!)).toBeUndefined();
    await workTick(2);
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("opens once in the configured channel and never replays the initial inspection", async () => {
    setState("tasks", [job({ agent: { channel: "100", room: "999" } }), job({ id: "child", parentId: "root", webhook: undefined })]);
    await workTick(1);
    const add = (id: string, text: string) => setState("tasks", 0, "entries", (entries): Task["entries"] => [
      ...entries, { kind: "text", at: 2, id, text }, { kind: "tool", at: 2, id: `${id}-read`, tool: { kind: "read", name: "read", target: "x" } },
    ]);
    add("before", "Inspecting ![](/tmp/private.png)");
    await Promise.all([open(), open()]);
    await open();
    expect(native.discordApi).toHaveBeenCalledTimes(1);
    expect(native.discordApi).toHaveBeenCalledWith("POST", "/channels/100/threads", expect.objectContaining({ name: "Issue 2", type: 11 }));
    expect(channelOf("root")).toBe("200");
    expect(channelOf("child")).toBe("200");
    add("after", "Fixing");
    await workTick(3);
    expect(vi.mocked(native.discordSend).mock.calls).toEqual([["200", "Fixing"]]);
    expect(native.discordSendFile).not.toHaveBeenCalled();
    expect(vi.mocked(native.discordTyping).mock.calls).toEqual([["200"]]);
    setState("tasks", 0, "status", "done");
    expect(endChat(taskById("root")!)).toEqual({ project: "@agent" });
  });

  it("never falls back after an API failure or a mismatched thread", async () => {
    setState("tasks", [job()]);
    const api = vi.mocked(native.discordApi).mockRejectedValueOnce(new Error("denied"));
    const invalid = [{ id: "100" }, { id: 100 }, { id: "200", parent_id: "999" }, { id: "200", type: 0 }];
    for (const response of invalid) api.mockResolvedValueOnce(response);
    for (let i = 0; i <= invalid.length; i++) {
      expect(await open()).toHaveProperty("error");
      expect(channelOf("root")).toBeUndefined();
      expect(endChat(taskById("root")!)).toBeUndefined();
      await workTick();
    }
    expect(native.discordTyping).not.toHaveBeenCalled();
    expect(native.discordSend).not.toHaveBeenCalled();
  });

  it("only accepts a running webhook root as the caller", async () => {
    setState("tasks", [job(), job({ id: "child", parentId: "root" }), job({ id: "ordinary", webhook: undefined }), job({ id: "old", status: "done" })]);
    for (const worker of ["child", "ordinary", "old", "captain:home"]) expect(await open(worker)).toHaveProperty("error");
    expect(native.discordApi).not.toHaveBeenCalled();
    expect(channelOf("ordinary")).toBe("100");
  });
});
