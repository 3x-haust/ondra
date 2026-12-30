import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import { Type } from "typebox";

const URL_ = process.env.ONDRA_BRIDGE;
const TOKEN = process.env.ONDRA_BRIDGE_TOKEN;
const WORKER = process.env.APP_WORKER_ID;

const BLANK = JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} }, null, 2);
const said = (text: string, details: Record<string, unknown>) => ({ content: [{ type: "text", text }], details });
const pair = () => Type.Array(Type.Number(), { minItems: 2, maxItems: 2 });

const looks = (fresh: boolean) => ({
  x: Type.Optional(Type.Number()),
  y: Type.Optional(Type.Number()),
  width: Type.Optional(Type.Number({ description: fresh ? "160 when left out; words wrap inside and the shape grows down" : "stays when left out" })),
  height: Type.Optional(Type.Number({ description: fresh ? "80 when left out" : "stays when left out" })),
  text: Type.Optional(Type.String({ description: "the words in a shape, on an arrow, or of a text" })),
  size: Type.Optional(Type.Number({ description: "font size (20)" })),
  from: Type.Optional(Type.String({ description: "arrow: id it starts at" })),
  to: Type.Optional(Type.String({ description: "arrow: id it points to" })),
  via: Type.Optional(Type.Array(pair(), { description: "arrow: [x, y] corners on the way, to go around a shape; they stay where they are when a shape moves" })),
  points: Type.Optional(Type.Array(pair(), { description: "a free line or arrow: every [x, y]" })),
  heads: Type.Optional(Type.String({ description: "end | both | none" })),
  color: Type.Optional(Type.String({ description: "line and text: black (default), red, blue, green, orange, gray or #hex" })),
  fill: Type.Optional(Type.String({ description: "none (default), red, blue, green, yellow, orange, gray or #hex" })),
  dash: Type.Optional(Type.Boolean()),
});

export default function (pi: any) {
  if (!URL_ || !TOKEN || !WORKER) return;
  pi.registerTool({
    name: "drawing",
    label: "Drawing",
    exposure: "deferred",
    executionMode: "sequential",
    description: [
      "Draw in an Excalidraw file (.excalidraw) and see it: every call returns the drawing as a picture, what is in it with ids, and what overlaps. The user can have the same file open in Ondra and draw in it too; both sides' changes are kept. Use this, not write or edit, for .excalidraw files.",
      "path alone only looks. add puts in new shapes (the file is made if it isn't there), change edits shapes by id (give only what changes; arrows and words follow a moved shape; from or to aims an arrow at another one and keeps its words). To put a step in between, move the later shapes with change in the same call, remove takes ids.",
      "x grows right, y grows down, in pixels; about 160x80 per box, 100 or more between boxes, 160 or more where an arrow between them has words. Give shapes short ids so arrows can name them in from and to: ends are worked out for you.",
      "Look at the picture after drawing and fix what overlaps, is cut or reads badly. Few shapes, short words, plain black lines; colour only what must stand out.",
      "To show it to the user, link the file by its absolute path.",
    ].join("\n"),
    promptSnippet: "Draw and see Excalidraw drawings (.excalidraw)",
    parameters: Type.Object({
      path: Type.String({ description: "absolute path of the .excalidraw file" }),
      add: Type.Optional(
        Type.Array(Type.Object({ id: Type.Optional(Type.String()), type: Type.Optional(Type.String({ description: "rectangle (default) | ellipse | diamond | text | arrow | line" })), ...looks(true) })),
      ),
      change: Type.Optional(Type.Array(Type.Object({ id: Type.String(), ...looks(false) }))),
      remove: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_id: string, p: any, signal: AbortSignal | undefined, _up: unknown, ctx: any) {
      const path = resolve(ctx?.cwd ?? process.cwd(), String(p.path).replace(/^~(?=\/)/, homedir()));
      if (!/\.excalidraw$/i.test(path)) return said("drawing failed: path must end in .excalidraw", { ok: false });
      if (!existsSync(path)) {
        if (!p.add?.length) return said(`drawing failed: no file ${path}`, { ok: false });
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, BLANK, { flag: "wx" });
      }
      const res = await fetch(URL_!, {
        method: "POST",
        headers: { "content-type": "application/json", "x-token": TOKEN! },
        body: JSON.stringify({ op: "drawing", worker: WORKER, args: { path, add: p.add, change: p.change, remove: p.remove } }),
        signal,
      });
      const r: any = await res.json();
      if (r?.error) return said(`drawing failed, nothing changed: ${r.error}`, { ok: false, path });
      const text = [
        path,
        r.dropped?.length ? `Also removed, their shape is gone: ${r.dropped.join(", ")}` : "",
        r.troubles?.length ? `Fix:\n${r.troubles.map((x: string) => `- ${x}`).join("\n")}` : "Nothing overlaps.",
        `In it:\n${r.list}`,
      ].filter(Boolean).join("\n\n");
      return {
        content: [{ type: "text", text }, ...(r.picture ? [{ type: "image", data: r.picture, mimeType: "image/png" }] : [])],
        details: { ok: true, path },
      };
    },
  });
}
