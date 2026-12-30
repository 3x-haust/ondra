import { beforeEach, describe, expect, it, vi } from "vitest";

const H = "c".repeat(64);
const native = vi.hoisted(() => ({ remoteCmd: vi.fn(async (_cmd: Record<string, unknown>) => {}), openExternal: vi.fn(async () => {}), revealPath: vi.fn(async () => {}) }));
vi.mock("../lib/native", async (orig) => ({ ...(await orig<object>()), ...native }));
vi.mock("../ui/taskMenu", () => ({ openMenuAt: vi.fn() }));

import { setMirror } from "../state/mirror";
import { setState } from "../state/store";
import { browserTarget, setBrowserTarget, setView } from "../state/ui";
import { openLink } from "../ui/links";
import { closePort, forwardForLogin, loginPort, loopbackPort, throughHost } from "./farPorts";
import { onPeer } from "./hosts";

let locals: Record<number, number | string> = {};
const sent = (cmd: string) => native.remoteCmd.mock.calls.map(([c]) => c).filter((c) => c.cmd === cmd);
const calls = () => sent("peer-send").map((c) => (c.data as { fn: string }).fn);

beforeEach(() => {
  locals = {};
  setState("settings", "hosts", [{ id: H, name: "맥북프로" }]);
  setMirror("hosts", H, { status: "ok", projects: [], tasks: [] });
  onPeer({ ev: "peer", peer: H, state: "ok" });
  native.remoteCmd.mockReset().mockImplementation(async (c) => {
    if (c.cmd === "peer-send") {
      const d = c.data as { seq?: number; fn?: string };
      if (d.seq) queueMicrotask(() => onPeer({ ev: "peer-msg", peer: H, data: { t: "ret", seq: d.seq, value: true } }));
    } else if (c.cmd === "forward") {
      const got = locals[Number(c.port)] ?? c.port;
      queueMicrotask(() => onPeer({ ev: "forward", peer: H, port: c.port, n: c.n, ...(typeof got === "number" ? { local: got } : { error: got }) }));
    }
  });
  native.revealPath.mockClear();
  setBrowserTarget(null);
  setState("spaces", (l) => [...l.filter((s) => s.id !== `h:${H}:home`), { id: `h:${H}:home`, label: "개인", folder: "~", rules: "", host: H }]);
  setState("space", "home");
  setView({ name: "main" });
});

describe("a port of a connected device", () => {
  it("knows this computer's own addresses, and the port a login comes back to", () => {
    expect(loopbackPort("http://localhost:3000/a")).toBe(3000);
    expect(loopbackPort("http://[::1]:8080")).toBe(8080);
    expect(loopbackPort("https://app.localhost")).toBe(443);
    expect(loopbackPort("https://localhost.example.com:3000")).toBeUndefined();
    expect(loopbackPort("file:///localhost")).toBeUndefined();
    expect(loginPort("https://auth.example.com/authorize?client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback")).toBe(1455);
    expect(loginPort("https://auth.example.com/authorize?redirect_uri=https%3A%2F%2Fexample.com%2Fcb")).toBeUndefined();
  });

  it("asks the host once, keeps the address when its number is free here and changes it when it isn't", async () => {
    expect(await throughHost(H, "http://localhost:3000/a?b#c")).toBe("http://localhost:3000/a?b#c");
    expect(await throughHost(H, "http://localhost:3000/other")).toBe("http://localhost:3000/other");
    expect(calls()).toEqual(["app.portOpen"]);
    locals[5173] = 50_123;
    expect(await throughHost(H, "http://0.0.0.0:5173/x")).toBe("http://localhost:50123/x");
    expect(await throughHost(H, "http://localhost:50123/x")).toBe("http://localhost:50123/x");
    expect(await throughHost(H, "https://example.com")).toBe("https://example.com");
    expect(await throughHost(undefined, "http://localhost:3000")).toBe("http://localhost:3000");
    expect(sent("forward")).toHaveLength(2);
  });

  it("asks again after the forward ends or the connection is made anew", async () => {
    await throughHost(H, "http://localhost:3000");
    onPeer({ ev: "forward-end", peer: H, port: 3000 });
    await throughHost(H, "http://localhost:3000");
    onPeer({ ev: "peer", peer: H, state: "ok" });
    await throughHost(H, "http://localhost:3000");
    expect(sent("forward")).toHaveLength(3);
  });

  it("holds the very port of a login and lets it go after", async () => {
    const url = "https://auth.example.com/?redirect_uri=http://localhost:1455/cb";
    const done = await forwardForLogin(H, url);
    expect(sent("forward")[0]).toMatchObject({ peer: H, port: 1455, exact: true });
    done!();
    expect(sent("unforward")).toEqual([{ cmd: "unforward", peer: H, port: 1455 }]);
    closePort(H, 1455);
    expect(sent("unforward")).toHaveLength(1);
    locals[1455] = "port in use";
    expect(await forwardForLogin(H, url)).toBeUndefined();
    expect(await forwardForLogin(H, "https://example.com")).toBeUndefined();
  });

  it("opens a localhost link of a far workspace through that device, and this one's own as before", async () => {
    openLink("http://localhost:4000/");
    expect(browserTarget()).toBe("http://localhost:4000/");
    expect(sent("forward")).toHaveLength(0);
    setBrowserTarget(null);
    setState("space", `h:${H}:home`);
    locals[4000] = 50_400;
    openLink("http://localhost:4000/");
    await vi.waitFor(() => expect(browserTarget()).toBe("http://localhost:50400/"));
    openLink("/srv/app/a.ts:3", { event: { metaKey: true } });
    await vi.waitFor(() => expect(calls()).toContain("far.reveal"));
    expect(native.revealPath).not.toHaveBeenCalled();
  });
});
