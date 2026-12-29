import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { browserStreamPort } from "../lib/native";

export const FIT_MS = 1500;

export function useBrowserStream(job: () => { id: string; space?: string } | undefined, opts: { fps?: number } = {}) {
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

  const stop = () => {
    gen++;
    clearTimeout(timer);
    clearTimeout(holdTimer);
    held = undefined;
    ws?.close();
    ws = undefined;
  };
  const connect = async (id: string, space: string | undefined, g: number) => {
    const port = await browserStreamPort(id, space);
    if (g !== gen) return;
    if (!port) return void (timer = setTimeout(() => connect(id, space, g), tries++ < 6 ? 700 : 2500));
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
        } else if (msg.type === "url" && msg.url) setUrl(msg.url);
      } catch {
      }
    };
    sock.onclose = () => {
      if (g === gen) timer = setTimeout(() => connect(id, space, g), 2500);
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
        if (id && j) void connect(id, j.space, gen);
      },
    ),
  );
  onCleanup(stop);

  const click = (fx: number, fy: number) => {
    if (ws?.readyState !== WebSocket.OPEN) return;
    const x = Math.round(fx * size().w);
    const y = Math.round(fy * size().h);
    for (const eventType of ["mousePressed", "mouseReleased"]) ws.send(JSON.stringify({ type: "input_mouse", eventType, x, y, button: "left", clickCount: 1 }));
  };
  const fit = (w: number, h: number) => {
    const next = { width: Math.floor(w), height: Math.floor(h) };
    if (next.width < 50 || next.height < 50 || (area && area.width === next.width && area.height === next.height)) return;
    area = next;
    sendArea();
  };
  return { frame, size, url, click, fit };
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
