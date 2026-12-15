import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LocalVision } from "../../extensions/lib/computer-live-local";
import { LiveCodex } from "../../extensions/lib/computer-live-codex";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, existsSync: (file: string) => file.startsWith("/reader/reading/") || fs.existsSync(file) };
});

class FakeProcess extends EventEmitter {
  stdin = new PassThrough();
  stdout = new PassThrough();
  kill = vi.fn();
  requests: any[] = [];
  constructor() {
    super();
    this.stdin.on("data", data => this.requests.push(JSON.parse(data.toString())));
    spawn.mockReturnValueOnce(this);
  }
  reply(value: unknown) { this.stdout.write(JSON.stringify(value) + "\n"); }
}

const frame = { revision: 3, ticket: "local-only", data: "pixel", available: ["One"] };
const options = { goal: "Match", buttons: ["One", "Two"] };

afterEach(() => {
  spawn.mockReset();
  vi.unstubAllEnvs();
});

describe("live local worker", () => {
  it("requests the numbered reader only when it has every file and an unpaired numeric menu", () => {
    const reader = new LocalVision("/reader"), plain = new LocalVision("/fixture");
    const numbered = { goal: "Find a caption", buttons: Array.from({ length: 24 }, (_, i) => String(i)) };
    expect(reader.detail(numbered)).toBe("labels");
    expect(plain.detail(numbered)).toBe("dense");
    expect(reader.detail({ ...numbered, buttons: ["1", "04"] })).toBeUndefined();
    expect(reader.detail({ ...numbered, buttons: ["1", "12", "30"] })).toBe("labels");
    expect(reader.detail({ ...numbered, compare: true })).toBeUndefined();
    expect(reader.detail({ ...numbered, goal: undefined })).toBeUndefined();
    expect(reader.detail({ arrows: true, goal: "Track" })).toBeUndefined();
    expect(reader.detail(options)).toBeUndefined();
  });

  it.each(["preview", "Delete", "구매", undefined, ""])("checks caption safety and clears a numbered session after %s", async caption => {
    const p = new FakeProcess(), model = new LocalVision("/reader");
    const labels = ["12", "34"];
    const ready = model.open({ goal: "Find the requested label", buttons: labels }, new AbortController().signal);
    p.reply({ ready: true });
    await ready;
    const result = model.predict({ ...frame, available: labels });
    expect(p.requests[0]).toMatchObject({ numbered: true, labels });
    p.reply({ frame: 3, choice: 2, score: 0.99, caption, ms: 30 });
    expect(await result).toEqual({ frame: 3, choice: caption === "preview" ? 2 : 0, score: caption === "preview" ? .99 : 0, ms: 30 });
    model.close();
    expect(p.requests.at(-1)).toEqual({ clear: true });
    model.stop();
  });

  it("uses a light tile worker, commits by revision and clears the board at close", async () => {
    const p = new FakeProcess(), model = new LocalVision("/reader");
    const opts = { arrows: true, tiles: 4, region: { x: 0, y: 0, width: 1, height: 1 } };
    expect(() => new LocalVision("/fixture").detail(opts)).toThrow("number recognition");
    expect(model.detail(opts)).toBe("tiles");
    const ready = model.open(opts, new AbortController().signal);
    expect(spawn.mock.calls[0][1]).toContain("--tiles");
    p.reply({ ready: true });
    await ready;
    const result = model.predict(frame);
    p.reply({ frame: 3, choice: 1, score: 0.99, ms: 22 });
    expect(await result).toMatchObject({ choice: 1 });
    expect(p.requests).toEqual([{ frame: 3, tiles: 4, data: frame.data, labels: ["left", "right", "up", "down"] }]);
    model.acted(frame);
    model.close();
    expect(p.requests.slice(1)).toEqual([{ commit: frame.revision }, { clear: true }]);
    expect(model.needsWarmup(options)).toBe(true);
    model.stop();
  });

  it("starts offline, joins a warmup and sends only the images and rule", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fixture");
    vi.stubEnv("ONDRA_SECRET_NAMES", "private");
    const p = new FakeProcess(), model = new LocalVision("/fixture");
    const warm = model.warm();
    const ready = model.open(options, new AbortController().signal);
    p.reply({ ready: true });
    await Promise.all([warm, ready]);
    expect(spawn).toHaveBeenCalledOnce();
    const [file, args, config] = spawn.mock.calls[0];
    expect(file).toBe("/fixture/venv/bin/python");
    expect(args.slice(0, 2)).toEqual(["-I", "-B"]);
    expect(config.env.HF_HUB_OFFLINE).toBe("1");
    expect(config.env).not.toHaveProperty("OPENAI_API_KEY");
    expect(config.env).not.toHaveProperty("ONDRA_SECRET_NAMES");
    await expect(model.predict(frame, frame)).rejects.toThrow("frame order");
    const result = model.predict(frame, { ...frame, revision: 2, data: "earlier" });
    expect(p.requests).toEqual([{ frame: 3, data: "pixel", before: "earlier", labels: options.buttons, goal: options.goal }]);
    p.reply({ frame: 3, choice: 1, score: 0.99, ms: 112 });
    expect(await result).toMatchObject({ choice: 1 });
    model.close();
    expect(p.kill).not.toHaveBeenCalled();
    model.stop();
    expect(p.kill).toHaveBeenCalledOnce();
  });

  it.each([{ frame: 7 }, { score: 2 }, { choice: -1 }, { ms: -1 }])("rejects invalid model output %j and ends the worker", async bad => {
    const p = new FakeProcess(), model = new LocalVision("/fixture");
    const ready = model.open(options, new AbortController().signal);
    p.reply({ ready: true });
    await ready;
    const result = model.predict(frame);
    p.reply({ frame: 3, choice: 1, score: 1, ms: 10, ...bad });
    await expect(result).rejects.toThrow("invalid decision");
    expect(p.kill).toHaveBeenCalledOnce();
  });

  it("cancels an unfinished prediction then ignores the retired worker", async () => {
    const p = new FakeProcess(), cancel = new AbortController(), model = new LocalVision("/fixture");
    const ready = model.open({ arrows: true, motion: "follow" }, cancel.signal);
    expect(spawn.mock.calls[0][1]).toContain("--motion");
    p.reply({ ready: true });
    await ready;
    const result = model.predict(frame, { ...frame, revision: 2 });
    cancel.abort();
    await expect(result).rejects.toThrow("cancelled");
    expect(p.kill).toHaveBeenCalledOnce();
    const next = new FakeProcess();
    const started = model.open(options, new AbortController().signal);
    p.reply({ ready: true });
    p.emit("close");
    next.reply({ ready: true });
    await started;
    expect(next.kill).not.toHaveBeenCalled();
    model.stop();
  });
});

function server(type: string, usedPercent?: number) {
  const p = new FakeProcess();
  p.stdin.on("data", chunk => {
    const { id, method } = JSON.parse(chunk.toString());
    if (!id) return;
    const replies: Record<string, unknown> = {
      initialize: {},
      "account/read": { account: { type } },
      "account/rateLimits/read": { rateLimits: { primary: { usedPercent } } },
      "thread/start": { thread: { id: "t" }, model: "gpt-6.1-terra", modelProvider: "openai" },
      "turn/start": { turn: { id: "a" } },
      "turn/steer": { turnId: "a" },
    };
    queueMicrotask(() => p.reply({ id, result: replies[method] }));
  });
  return p;
}

describe("live Codex transport", () => {
  it.each([["apiKey", 5], ["chatgpt", 95], ["chatgpt", undefined]] as const)("rejects account %s and usage %s before any image", async (account, used) => {
    const p = server(account, used), model = new LiveCodex();
    try {
      await expect(model.open(options, new AbortController().signal)).rejects.toThrow(/login|quota/);
      expect(p.requests.some(r => r.method === "thread/start" || r.method.startsWith("turn/"))).toBe(false);
    } finally { model.close(); }
    expect(p.kill).toHaveBeenCalled();
  });

  it("rechecks the subscription and keeps updates on the same ephemeral turn", async () => {
    const p = server("chatgpt", 4), model = new LiveCodex();
    try {
      await model.open(options, new AbortController().signal);
      await model.start(frame, 0);
      expect(await model.update({ ...frame, revision: 4, data: "latest" })).toBe(true);
      expect(p.requests.filter(r => r.method === "account/rateLimits/read")).toHaveLength(3);
      expect(p.requests.find(r => r.method === "thread/start").params).toMatchObject({ ephemeral: true, sandbox: "read-only" });
      const update = p.requests.find(r => r.method === "turn/steer");
      expect(update.params).toMatchObject({ expectedTurnId: "a", threadId: "t" });
      expect(JSON.stringify(update.params)).not.toContain("local-only");
      p.reply({ method: "item/completed", params: { threadId: "t", turnId: "a", item: {
        type: "agentMessage", text: JSON.stringify({ frame: 4, choice: 1 }),
      } } });
      p.reply({ method: "turn/completed", params: { threadId: "t", turn: { id: "a", status: "completed" } } });
      expect(model.answer()).toEqual({ frame: 4, choice: 1 });
      expect(await model.update(frame)).toBe(false);
    } finally { model.close(); }
  });
});
