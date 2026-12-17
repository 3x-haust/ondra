import { afterEach, describe, expect, it, vi } from "vitest";
import { connectedVision, type VisionContext } from "../../extensions/lib/computer-live-connected";
import { runLive, VisionUnavailable, type LiveHost, type LiveSample } from "../../extensions/lib/computer-live";

const options = { goal: "Select the highlighted button", buttons: ["A", "B"] };
const sample = (n = 1): LiveSample => ({ ticket: "t" + n, revision: n, available: options.buttons, data: "png" + n });
const reply = (text: string) => ({ stopReason: "stop", content: [{ type: "text", text }] });
function context() {
  return {
    model: { provider: "anthropic", id: "demo", input: ["text", "image"] },
    modelRegistry: {
      isUsingOAuth: vi.fn(() => true),
      streamSimple: vi.fn((_model: unknown, _request: any, _params: any) => ({ result: async () => reply('{"frame":1,"choice":1}') })),
    },
  } satisfies VisionContext;
}
const host = (read: () => number): LiveHost => ({
  sample: vi.fn(async () => sample(read())),
  act: vi.fn(async () => false),
  end: vi.fn(async () => {}),
});

afterEach(() => vi.restoreAllMocks());

describe("connected live vision", () => {
  it("requires a connected remote model with image input and checks authentication again before sending", async () => {
    const ctx = context();
    expect(connectedVision()).toBeUndefined();
    expect(connectedVision({ ...ctx, model: { ...ctx.model, provider: "another" } })).toBeDefined();
    expect(connectedVision({ ...ctx, model: { ...ctx.model, baseUrl: "http://localhost:8080" } })).toBeUndefined();
    const remote = { ...ctx.model, provider: "direct-custom", baseUrl: "https://models.example.org/v1" };
    const registry = { ...ctx.modelRegistry, isUsingOAuth: () => false, getAvailable: () => [remote] };
    expect(connectedVision({ model: remote, modelRegistry: registry })).toBeDefined();
    expect(connectedVision({ model: { ...remote, id: "other" }, modelRegistry: registry })).toBeUndefined();
    expect(connectedVision({ ...ctx, model: { ...ctx.model, input: ["text"] } })).toBeUndefined();
    const model = connectedVision(ctx)!;
    await model.open(options, new AbortController().signal);
    ctx.modelRegistry.isUsingOAuth.mockReturnValue(false);
    expect(connectedVision(ctx)).toBeUndefined();
    await expect(model.predict(sample())).rejects.toBeInstanceOf(VisionUnavailable);
    expect(ctx.modelRegistry.streamSimple).not.toHaveBeenCalled();
  });

  it("preserves temporal order, with only the goal and the permitted choices in the model context", async () => {
    const ctx = context();
    const model = connectedVision(ctx)!;
    await model.open({ ...options, compare: true }, new AbortController().signal);
    await model.predict({ ...sample(3), available: ["A"] }, sample(1));
    const [[, input, params]] = ctx.modelRegistry.streamSimple.mock.calls;
    expect(input.messages).toHaveLength(1);
    const [meta, ...images] = input.messages[0].content;
    expect(JSON.parse(meta.text)).toEqual({
      frame: 3, previous: 1, goal: options.goal,
      choices: [{ choice: 1, label: "A", available: true }, { choice: 2, label: "B", available: false }],
    });
    expect(images.map((frame: { data: string }) => frame.data)).toEqual(["png1", "png3"]);
    expect(params.signal).toBeInstanceOf(AbortSignal);
    await expect(model.predict(sample(3), sample(3))).rejects.toThrow("verified");
    model.close();
    await expect(model.predict(sample(4))).rejects.toThrow("verified");
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledOnce();
  });

  it("cancels a pending request immediately and reads only the newest complete frame", async () => {
    const ctx = context(), stale = new AbortController(), h = host(() => 5);
    const latest = sample(5);
    h.sample = vi.fn(async () => latest).mockResolvedValueOnce({ ...sample(), stale: stale.signal });
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({
      result: () => new Promise(() => queueMicrotask(() => stale.abort())),
    })).mockImplementationOnce(() => ({ result: async () => reply('{"frame":5,"choice":2}') }));
    const report = await runLive(options, h, connectedVision(ctx));
    expect(report).toMatchObject({ actions: ["B"], cancelled: 1, discarded: 1, turns: 2 });
    const calls = ctx.modelRegistry.streamSimple.mock.calls;
    expect(calls[0][2].signal.aborted).toBe(true);
    expect(calls.map(([, data]) => data.messages[0].content[1].data)).toEqual(["png1", "png5"]);
    expect(h.act).toHaveBeenCalledOnce();
    expect(h.act).toHaveBeenCalledWith(latest, "B", false, expect.any(AbortSignal));
    expect(h.end).toHaveBeenCalledOnce();
  });

  it("checks identical window pixels again without restarting the same pending prediction", async () => {
    const ctx = context(), h = host(() => 1), change = new AbortController();
    const first = { ...sample(), sourceWindow: 7, stale: change.signal };
    const next = { ...sample(4), data: first.data, sourceWindow: 7, stale: new AbortController().signal };
    let complete!: (value: ReturnType<typeof reply>) => void;
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({
      result: () => new Promise(resolve => { complete = resolve; queueMicrotask(() => change.abort()); }),
    }));
    h.sample = vi.fn(async () => {
      complete(reply('{"frame":1,"choice":2}'));
      return next;
    }).mockResolvedValueOnce(first);
    const report = await runLive(options, h, connectedVision(ctx));
    expect(report).toMatchObject({ actions: ["B"], cancelled: 0, reconfirmed: 1, turns: 1, frames: 2 });
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledOnce();
    expect(h.act).toHaveBeenCalledExactlyOnceWith(next, "B", false, expect.any(AbortSignal));
  });

  it.each([
    ["a different window", { sourceWindow: 9 }],
    ["an unavailable button", { available: ["B"] }],
    ["changed pixels", { data: "pnG1" }],
    ["a missing window identity", { sourceWindow: undefined }],
  ] as const)("supersedes pending work on %s", async (_, difference) => {
    const ctx = context(), h = host(() => 1), change = new AbortController();
    const first = { ...sample(), sourceWindow: 7, stale: change.signal };
    const next = { ...sample(3), data: first.data, sourceWindow: 7, ...difference };
    h.sample = vi.fn(async (): Promise<LiveSample> => ({ ...next, available: [...next.available] })).mockResolvedValueOnce(first);
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({
      result: () => new Promise(() => queueMicrotask(() => change.abort())),
    })).mockImplementationOnce(() => ({ result: async () => reply('{"frame":3,"choice":2}') }));
    const report = await runLive(options, h, connectedVision(ctx));
    expect(report).toMatchObject({ actions: ["B"], cancelled: 1, reconfirmed: 0, turns: 2 });
    expect(ctx.modelRegistry.streamSimple.mock.calls[0][2].signal.aborted).toBe(true);
    expect(h.act).toHaveBeenCalledExactlyOnceWith(next, "B", false, expect.any(AbortSignal));
  });

  it("propagates a failed inspection while the provider is still thinking", async () => {
    const ctx = context(), h = host(() => 1), change = new AbortController();
    h.sample = vi.fn(async (): Promise<LiveSample> => { throw Error("target lost"); })
      .mockResolvedValueOnce({ ...sample(), sourceWindow: 7, stale: change.signal });
    ctx.modelRegistry.streamSimple.mockImplementation(() => ({
      result: () => new Promise(() => queueMicrotask(() => change.abort())),
    }));
    await expect(runLive(options, h, connectedVision(ctx))).rejects.toThrow("target lost");
    expect(ctx.modelRegistry.streamSimple.mock.calls[0][2].signal.aborted).toBe(true);
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
  });

  it("counts cancelled frames against the same subscription limit", async () => {
    const ctx = context(), h = host(() => 1);
    let n = 0;
    let stale = new AbortController();
    h.sample = vi.fn(async () => {
      stale = new AbortController();
      return { ...sample(++n), stale: stale.signal };
    });
    ctx.modelRegistry.streamSimple.mockImplementation(() => ({
      result: () => new Promise(() => queueMicrotask(() => stale.abort())),
    }));
    expect(await runLive(options, h, connectedVision(ctx))).toMatchObject({
      actions: [], cancelled: 3, turns: 3, reason: "decision limit",
    });
    expect(h.act).not.toHaveBeenCalled();
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledTimes(3);
    expect(h.end).toHaveBeenCalledOnce();
  });

  it("does not send a frame invalidated during encoding", async () => {
    const ctx = context(), stale = new AbortController(), h = host(() => 1);
    stale.abort();
    h.sample = vi.fn(async () => sample()).mockResolvedValueOnce({ ...sample(0), stale: stale.signal });
    const report = await runLive(options, h, connectedVision(ctx));
    expect(report).toMatchObject({ actions: ["A"], discarded: 1, turns: 1 });
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledOnce();
    expect(h.act).toHaveBeenCalledOnce();
  });

  it("user cancellation wins a simultaneous window change", async () => {
    const ctx = context(), h = host(() => 1);
    const user = new AbortController(), stale = new AbortController();
    h.sample = vi.fn(async () => ({ ...sample(), stale: stale.signal }));
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({
      result: () => new Promise(() => queueMicrotask(() => { stale.abort(); user.abort(); })),
    }));
    await expect(runLive(options, h, connectedVision(ctx), user.signal)).rejects.toHaveProperty("name", "AbortError");
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
    expect(ctx.modelRegistry.streamSimple).toHaveBeenCalledOnce();
  });

  it("throws out stale images and limits requests if the screen never settles", async () => {
    const ctx = context();
    let number = 0;
    const h = host(() => ++number);
    const report = await runLive(options, h, connectedVision(ctx));
    expect(report).toMatchObject({ reason: "decision limit", turns: 3, discarded: 3, actions: [] });
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
  });

  it("only acts on a new decision after the captured window changes", async () => {
    const ctx = context();
    let frame = 1;
    const h = host(() => frame);
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({
      result: async () => { frame++; return reply('{"frame":1,"choice":1}'); },
    })).mockImplementationOnce(() => ({ result: async () => reply('{"frame":2,"choice":2}') }));
    const result = await runLive(options, h, connectedVision(ctx));
    expect(result).toMatchObject({ engine: "connected", actions: ["B"], discarded: 1 });
    expect(h.act).toHaveBeenCalledOnce();
    expect(h.act).toHaveBeenCalledWith(sample(2), "B", false, expect.any(AbortSignal));
  });

  it("does not retry a delivered action even if the next prediction fails", async () => {
    const ctx = context();
    let frame = 1;
    const h = host(() => frame);
    h.act = vi.fn(async () => { frame++; return false; });
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({ result: async () => reply('{"frame":1,"choice":1}') }))
      .mockImplementationOnce(() => { throw new Error("network"); });
    const report = await runLive({ ...options, limit: 2 }, h, connectedVision(ctx));
    expect(report.actions).toEqual(["A"]);
    expect(report.reason).toContain("interrupted");
    expect(h.act).toHaveBeenCalledOnce();
  });

  it.each(['{"frame":1,"choice":-1}', '{"frame":1,"choice":3}', '{"frame":1,"choice":1,"extra":"send"}', "A"])("fails closed on %s", async text => {
    const ctx = context();
    ctx.modelRegistry.streamSimple.mockImplementation(() => ({ result: async () => reply(text) }));
    const h = host(() => 1);
    await expect(runLive(options, h, connectedVision(ctx))).rejects.toThrow("Invalid connected");
    expect(h.act).not.toHaveBeenCalled();
  });

  it("stops on uncertainty and ignores a tool request", async () => {
    const ctx = context(), h = host(() => 1);
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({ result: async () => reply('{"frame":1,"choice":0}') }));
    expect((await runLive(options, h, connectedVision(ctx))).actions).toEqual([]);
    ctx.modelRegistry.streamSimple.mockImplementationOnce(() => ({ result: async () => ({ ...reply('{"frame":1,"choice":1}'), stopReason: "toolUse" }) }));
    await expect(runLive(options, h, connectedVision(ctx))).rejects.toThrow("safe decision");
    expect(h.act).not.toHaveBeenCalled();
  });

  it.each(["cancel", "timeout"])("interrupts a provider that ignores %s", async reason => {
    const ctx = context(), h = host(() => 1);
    const user = new AbortController(), timeout = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
    ctx.modelRegistry.streamSimple.mockImplementation(() => ({
      result: () => new Promise(() => queueMicrotask(() => (reason === "timeout" ? timeout : user).abort())),
    }));
    const result = runLive(options, h, connectedVision(ctx), user.signal);
    if (reason === "timeout") await expect(result).rejects.toBeInstanceOf(VisionUnavailable);
    else await expect(result).rejects.toHaveProperty("name", "AbortError");
    expect(h.act).not.toHaveBeenCalled();
    expect(h.end).toHaveBeenCalledOnce();
  });
});
