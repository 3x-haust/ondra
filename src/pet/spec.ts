import { ACTS, type Act } from "./brain";
import idle from "./default/idle.gif";
import walk from "./default/walk.gif";
import sit from "./default/sit.gif";
import sleep from "./default/sleep.gif";
import fall from "./default/fall.gif";
import drag from "./default/drag.gif";
import happy from "./default/happy.gif";
import alert from "./default/alert.gif";
import sad from "./default/sad.gif";
import work from "./default/work.gif";
import climb from "./default/climb.gif";
import cling from "./default/cling.gif";
import poke from "./default/poke.gif";
import play from "./default/play.gif";
import greet from "./default/greet.gif";

export interface PetSpec {
  id: string;
  name: string;
  faces: "left" | "right";
  actions: Partial<Record<Act, string>>;
  paw?: { x: number; y: number };
}

export const BUILTIN: PetSpec = { id: "default", name: "온디", faces: "right", paw: { x: 0.43, y: 0.36 }, actions: { idle, walk, sit, sleep, fall, drag, happy, alert, sad, work, climb, cling, poke, play, greet } };

export const drawnAs = (natural: number, shown: number): "auto" | "pixelated" => (natural > shown * 1.3 ? "auto" : "pixelated");

export function parseSpec(id: string, json: string, src: (file: string) => string): PetSpec | null {
  let j: any;
  try {
    j = JSON.parse(json);
  } catch {
    return null;
  }
  const actions: Partial<Record<Act, string>> = {};
  for (const a of ACTS) {
    const f = j?.actions?.[a];
    if (typeof f === "string" && /^[\w.-]+\.(gif|png|webp)$/i.test(f) && !f.startsWith(".")) actions[a] = src(f);
  }
  if (!actions.idle) return null;
  return { id, name: typeof j.name === "string" && j.name.trim() ? j.name.trim().slice(0, 40) : id, faces: j.faces === "left" ? "left" : "right", actions };
}

export function bodyBox(rgba: Uint8ClampedArray, w: number, h: number, alpha = 40): { l: number; r: number; t: number; b: number } | null {
  let l = w, r = -1, t = -1, b = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] <= alpha) continue;
      if (t < 0) t = y;
      b = y;
      if (x < l) l = x;
      if (x > r) r = x;
    }
  }
  return t < 0 ? null : { l, r, t, b };
}

export const bodyHeight = (rgba: Uint8ClampedArray, w: number, h: number, alpha = 40) => {
  const box = bodyBox(rgba, w, h, alpha);
  return box ? box.b - box.t + 1 : null;
};

export interface PictureBody {
  w: number;
  h: number;
  box: { l: number; r: number; t: number; b: number };
}

export async function pictureBody(src: string): Promise<PictureBody | null> {
  const im = new Image();
  im.crossOrigin = "anonymous";
  const ok = await new Promise<boolean>((done) => {
    im.onload = () => done(true);
    im.onerror = () => done(false);
    im.src = src;
  });
  const w = im.naturalWidth, h = im.naturalHeight;
  if (!ok || !w || !h) return null;
  const whole = { w, h, box: { l: 0, r: w - 1, t: 0, b: h - 1 } };
  try {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    if (!x) return whole;
    x.drawImage(im, 0, 0);
    const box = bodyBox(x.getImageData(0, 0, w, h).data, w, h);
    return box ? { w, h, box } : whole;
  } catch {
    return whole;
  }
}
