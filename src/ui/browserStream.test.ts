import { describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import * as native from "../lib/native";

class FakeSocket {
  static last: FakeSocket;
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: () => void;
  constructor(public url: string) {
    FakeSocket.last = this;
  }
  send(s: string) {
    this.sent.push(s);
  }
  close() {}
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  frame(data: string, w: number) {
    this.onmessage?.({ data: JSON.stringify({ type: "frame", data, metadata: { deviceWidth: w, deviceHeight: 800 } }) });
  }
}

describe("the browser stream in a pane", () => {
  it("a frame laid out for another size is passed over while the page refits, and shown after all if none fits", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(native, "browserStreamPort").mockResolvedValue(4000);
    const { useBrowserStream, FIT_MS } = await import("./browserStream");
    let s!: ReturnType<typeof useBrowserStream>;
    createRoot(() => {
      const [job] = createSignal({ id: "t1" });
      s = useBrowserStream(job);
    });
    await vi.waitFor(() => expect(FakeSocket.last).toBeTruthy());
    s.fit(400, 600);
    FakeSocket.last.open();
    expect(JSON.parse(FakeSocket.last.sent[0])).toEqual({ type: "viewport", width: 400, height: 600 });
    FakeSocket.last.frame("old", 1280);
    expect(s.frame()).toBeNull();
    FakeSocket.last.frame("fit", 400);
    expect(s.frame()).toBe("data:image/jpeg;base64,fit");
    vi.useFakeTimers();
    s.fit(700, 600);
    FakeSocket.last.frame("wide", 1280);
    expect(s.frame()).toBe("data:image/jpeg;base64,fit");
    vi.advanceTimersByTime(FIT_MS + 10);
    expect(s.frame()).toBe("data:image/jpeg;base64,wide");
    vi.useRealTimers();
  });

  it("asks the page for the selected text, and cuts only when there is some", async () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    vi.spyOn(native, "browserStreamPort").mockResolvedValue(4000);
    const { useBrowserStream } = await import("./browserStream");
    FakeSocket.last = undefined as never;
    let s!: ReturnType<typeof useBrowserStream>;
    createRoot(() => (s = useBrowserStream(() => ({ id: "t2" }))));
    await vi.waitFor(() => expect(FakeSocket.last).toBeTruthy());
    await expect(s.copy()).resolves.toBe("");
    FakeSocket.last.open();
    const sent = () => FakeSocket.last.sent.map((x) => JSON.parse(x));
    const answer = (text: string) => FakeSocket.last.onmessage?.({ data: JSON.stringify({ type: "copied", id: sent().filter((m) => m.type === "copy").slice(-1)[0].id, text }) });
    const copied = s.copy();
    answer("고른 글");
    await expect(copied).resolves.toBe("고른 글");
    const none = s.cut();
    answer("");
    await expect(none).resolves.toBe("");
    expect(sent().some((m) => m.type === "input_keyboard")).toBe(false);
    const cut = s.cut();
    answer("지울 글");
    await expect(cut).resolves.toBe("지울 글");
    expect(sent().filter((m) => m.type === "input_keyboard").map((m) => m.key)).toEqual(["Backspace", "Backspace"]);
  });
});
