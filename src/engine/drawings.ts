import { fsRead, fsWrite } from "../lib/native";
import type { Edits } from "../drawing/edit";
import { listScene, troubles } from "../drawing/look";
import { isDrawing, parseScene, sceneText, type Scene } from "../drawing/scene";

const list = <T,>(v: unknown) => (Array.isArray(v) && v.length ? (v as T[]) : undefined);

export async function drawingHands(a: Record<string, unknown>): Promise<unknown> {
  const path = String(a.path ?? "");
  if (!isDrawing(path)) return { error: "path must be an .excalidraw file" };
  const edits: Edits = { add: list(a.add), change: list(a.change), remove: list(a.remove) };
  const draws = !!(edits.add || edits.change || edits.remove);
  const { edited, pictureOf } = await import("../drawing/kit");
  let scene: Scene | undefined;
  let dropped: string[] = [];
  for (let i = 0; !scene; i++) {
    const file = await fsRead(path);
    if (file.text === null) return { error: file.binary ? "that isn't a drawing" : "the drawing is too big" };
    let now: Scene;
    try {
      now = parseScene(file.text);
    } catch (e) {
      return { error: `can't read the drawing: ${e instanceof Error ? e.message : e}` };
    }
    if (!draws) {
      scene = now;
      break;
    }
    const next = await edited(now, edits);
    try {
      await fsWrite(path, sceneText(next.scene), file.modified);
      ({ scene, dropped } = next);
    } catch (e) {
      if (i >= 4 || !String(e).includes("CHANGED")) throw e;
    }
  }
  return {
    list: listScene(scene),
    troubles: troubles(scene),
    ...(dropped.length ? { dropped } : {}),
    ...(scene.elements.length ? { picture: await pictureOf(scene) } : {}),
  };
}
