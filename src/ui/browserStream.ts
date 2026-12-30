import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { browserStreamPort } from "../lib/native";
import { farStreamPort } from "../engine/farBrowser";
import { primaryKey } from "../lib/shortcuts";
import { keyMessages, textMessages, type StreamKey } from "./streamKeys";

export const FIT_MS = 1500;
const COPY_MS = 5000;
export interface Spot { x: number; y: number }

export interface StreamJob { id: string; space?: string; host?: string }
export const streamPort = (j: StreamJob) => (j.host ? farStreamPort(j.host, j.id) : browserStreamPort(j.id, j.space));

export function useBrowserStream(job: () => StreamJob | undefined, opts: { fps?: number } = {}) {
  const [frame, setFrame] = createSignal<string | null>(null);
  const [size, setSize] = createSignal({ w: 1280, h: 800 });
  const [url, setUrl] = createSignal("");
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gen = 0;
  let area: { width: number; height: number } | undefined;
  let askedAt = 0;
  const sendArea = () => {
    if (area && ws?.readyState === WebSocket.OPEN) (ws.send(JSON.stringify({ type: "viewport", ...area })), (askedAt = Date.now()));
  };
  const stale = (w: unknown) => !!area && typeof w === "number" && Math.abs(w - Math.min(Math.max(area.width, 320), 3840)) > 4 && Date.now() - askedAt < FIT_MS;
  let held: { src: string; w: number; h: number } | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  const show = (src: string, w?: number, h?: number) => {
    held = undefined;
    clearTimeout(holdTimer);
    setFrame(src);
    if (w) setSize({ w, h: h ?? size().h });
  };
  let tries = 0;
  let asks = 0;
  const copies = new Map<number, (text: string) => void>();

  const stop = () => {
    gen++;
    clearTimeout(timer);
    clearTimeout(holdTimer);
    held = undefined;
    ws?.close();
    ws = undefined;
  };
  const connect = async (j: StreamJob, g: number) => {
    const port = await streamPort(j);
    if (g !== gen) return;
    if (!port) return void (timer = setTimeout(() => connect(j, g), tries++ < 6 ? 700 : 2500));
    const sock = new WebSocket(`ws://127.0.0.1:${port}/?maxFps=${opts.fps ?? 10}`);
    ws = sock;
    sock.onopen = sendArea;
    sock.onmessage = (m) => {
      try {
        const msg = JSON.parse(m.data);
        if (msg.type === "frame") {
          const src = `data:image/jpeg;base64,${msg.data}`;
          if (stale(msg.metadata?.deviceWidth)) {
            held = { src, w: msg.metadata.deviceWidth, h: msg.metadata.deviceHeight };
            clearTimeout(holdTimer);
            holdTimer = setTimeout(() => held && show(held.src, held.w, held.h), Math.max(0, askedAt + FIT_MS - Date.now()));
            return;
          }
          show(src, msg.metadata?.deviceWidth, msg.metadata?.deviceHeight);
        } else if (msg.type === "copied") {
          copies.get(msg.id)?.(String(msg.text ?? ""));
        } else if (msg.type === "url" && msg.url) setUrl(msg.url);
      } catch {
      }
    };
    sock.onclose = () => {
      if (g === gen) timer = setTimeout(() => connect(j, g), 2500);
    };
  };
  createEffect(
    on(
      () => job()?.id,
      (id) => {
        stop();
        tries = 0;
        setFrame(null);
        setUrl("");
        const j = job();
        if (id && j) void connect({ id, space: j.space, host: j.host }, gen);
      },
    ),
  );
  onCleanup(stop);

  const say = (m: Record<string, unknown>) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
  const at = (p: Spot) => ({ x: Math.round(p.x * size().w), y: Math.round(p.y * size().h) });
  const mouse = (eventType: "mousePressed" | "mouseReleased" | "mouseMoved", p: Spot, o: { down?: boolean; clicks?: number; shift?: boolean } = {}) =>
    say({ type: "input_mouse", eventType, ...at(p), button: eventType !== "mouseMoved" || o.down ? "left" : "none", clickCount: eventType === "mouseMoved" ? 0 : (o.clicks ?? 1), modifiers: o.shift ? 8 : 0 });
  const wheel = (p: Spot, deltaX: number, deltaY: number) => say({ type: "input_mouse", eventType: "mouseWheel", ...at(p), deltaX, deltaY });
  const key = (e: StreamKey) => {
    const list = keyMessages(e, primaryKey(e));
    list?.forEach(say);
    return !!list;
  };
  const type = (text: string) => textMessages(text).forEach(say);
  const fit = (w: number, h: number) => {
    const next = { width: Math.floor(w), height: Math.floor(h) };
    if (next.width < 50 || next.height < 50 || (area && area.width === next.width && area.height === next.height)) return;
    area = next;
    sendArea();
  };
  const copy = (): Promise<string> =>
    new Promise((done) => {
      const id = ++asks;
      const end = (text: string) => (clearTimeout(late), copies.delete(id), done(text));
      const late = setTimeout(end, COPY_MS, "");
      copies.set(id, end);
      if (!say({ type: "copy", id }) && ws?.readyState !== WebSocket.OPEN) end("");
    });
  const cut = async () => {
    const text = await copy();
    if (text) key({ key: "Backspace", code: "Backspace", shiftKey: false, altKey: false, metaKey: false, ctrlKey: false });
    return text;
  };
  return { frame, size, url, mouse, wheel, key, type, fit, copy, cut };
}

export const paintStill = (src: string, show: () => void) => {
  const im = new Image();
  im.src = src;
  return im
    .decode()
    .catch(() => {})
    .then(() => {
      show();
      return new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
};
