import { beforeEach, describe, expect, it, vi } from "vitest";
import { beginRun, followRun, runNow, stopRun } from "./farRuns";
import { callbackPort } from "./farOpen";
import { ghCode } from "./ghLogin";
import { plain } from "./ptyRun";
import { signInUrl } from "./services";
import { askApp } from "../state/shelf";

vi.mock("../state/shelf", () => ({ askApp: vi.fn() }));
const ask = vi.mocked(askApp);
const settled = () => new Promise((f) => setTimeout(f, 0));

describe("long work on another device, begun with one call and followed with short ones", () => {
  beforeEach(() => {
    ask.mockReset();
    ask.mockImplementation(async (_host, fn, args) => (fn === "run" ? runNow(args[0] as string) : stopRun(args[0] as string)) as never);
  });

  it("answers at once and says how it goes until it ends", async () => {
    let finish!: (v: string) => void;
    let say!: (o: Record<string, unknown>) => void;
    const { run } = beginRun((s) => ((say = s), new Promise<string>((f) => (finish = f))));
    say({ done: 1 });
    say({ total: 3 });
    expect(runNow(run)).toEqual({ said: { done: 1, total: 3 } });
    finish("moved");
    await settled();
    expect(runNow(run)).toEqual({ said: { done: 1, total: 3 }, end: { ok: "moved" } });
    expect(runNow(run)).toEqual({ said: {}, gone: true });
  });

  it("outlives a dropped connection", async () => {
    const { run } = beginRun(async (say) => (say({ url: "https://x" }), { ok: true }));
    ask.mockRejectedValueOnce(new Error("disconnected"));
    const heard: unknown[] = [];
    await expect(followRun("h", run, (s) => heard.push(s.url), { every: 1 })).resolves.toEqual({ ok: true });
    expect(heard).toEqual(["https://x"]);
  });

  it("gives back why it failed, and stops the work when the asker leaves", async () => {
    const failed = beginRun(async () => { throw new Error("peer"); });
    await expect(followRun("h", failed.run, undefined, { every: 1 })).rejects.toThrow("peer");
    const stop = vi.fn();
    const waiting = beginRun((_say, onStop) => (onStop(stop), new Promise(() => {})));
    await expect(followRun("h", waiting.run, undefined, { every: 1, left: () => true })).rejects.toThrow("cancelled");
    await settled();
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("what a sign-in on another device prints", () => {
  it("finds GitHub's one-time code past the terminal colors", () => {
    const out = plain("\x1b[0;33m!\x1b[0m One-time code (\x1b[0;1;39mAB12-CD34\x1b[0m) copied to clipboard\r\nOpen this URL to continue in your web browser: https://github.com/login/device\r\n");
    expect(ghCode(out)).toEqual({ code: "AB12-CD34", uri: "https://github.com/login/device" });
    expect(ghCode("Did you know")).toBeUndefined();
  });

  it("takes a service's address only once all of it is there", () => {
    const start = 'Sign in to MCP server "linear" in your browser:\nhttps://mcp.linear.app/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A41234%2Fcb';
    expect(signInUrl(start)).toBeUndefined();
    const url = signInUrl(`${start}&state=1\nIf the browser`)!;
    expect(url.endsWith("&state=1")).toBe(true);
    expect(callbackPort(url)).toBe(41234);
  });

  it("knows no callback port in an address that comes back somewhere else", () => {
    expect(callbackPort("https://a.com/?redirect_uri=https%3A%2F%2Fb.com%3A99%2Fcb")).toBeUndefined();
    expect(callbackPort("https://github.com/login/device")).toBeUndefined();
    expect(callbackPort("nonsense")).toBeUndefined();
  });
});
