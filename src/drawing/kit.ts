import { applyEdits, type Edits } from "./edit";
import type { El, Scene } from "./scene";

type Lib = typeof import("@excalidraw/excalidraw");
type Elements = Parameters<Lib["exportToBlob"]>[0]["elements"];

const MOST = 1568;
let loading: Promise<Lib> | undefined;

export const fontsHere = () => void (window.EXCALIDRAW_ASSET_PATH = new URL("/excalidraw/", location.href).href);

export function drawingLib(): Promise<Lib> {
  fontsHere();
  return (loading ??= import("@excalidraw/excalidraw").catch((e) => {
    loading = undefined;
    throw e;
  }));
}

const loose = (list: El[]) => list as unknown as Elements;

export function inRange(range: string, codes: number[]): boolean {
  return range.split(",").some((part) => {
    const [low, high = low] = part.trim().replace(/^U\+/i, "").split("-");
    const from = parseInt(low.replace(/\?/g, "0"), 16);
    const to = parseInt(high.replace(/\?/g, "F"), 16);
    return codes.some((c) => c >= from && c <= to);
  });
}

async function fontsFor(lib: Lib, texts: string[]) {
  if (!texts.length) return;
  const elements = lib.convertToExcalidrawElements([{ type: "text", x: 0, y: 0, text: texts.join(" ") }]);
  await lib.exportToCanvas({ elements, files: null, maxWidthOrHeight: 16 });
  const codes = [...new Set(texts.join(""))].map((c) => c.codePointAt(0)!);
  const needed = [...document.fonts].filter((f) => f.status !== "loaded" && inRange(f.unicodeRange, codes));
  await Promise.allSettled(needed.map((f) => f.load()));
}

export async function edited(scene: Scene, edits: Edits): Promise<{ scene: Scene; dropped: string[] }> {
  const lib = await drawingLib();
  const clean = { ...scene, elements: lib.restoreElements(loose(scene.elements), null, { repairBindings: true }) as unknown as El[] };
  await fontsFor(lib, [...clean.elements, ...(edits.add ?? []), ...(edits.change ?? [])].map((e) => e.text ?? "").filter(Boolean));
  const build = (skeletons: Record<string, unknown>[]) =>
    lib.convertToExcalidrawElements(skeletons as unknown as Parameters<Lib["convertToExcalidrawElements"]>[0], { regenerateIds: false }) as unknown as El[];
  const next = applyEdits(clean, edits, build, () => crypto.randomUUID().slice(0, 8));
  const elements = lib.restoreElements(loose(next.scene.elements.map(({ index: _index, ...e }) => e as El)), null) as unknown as El[];
  return { ...next, scene: { ...next.scene, elements } };
}

export async function pictureOf(scene: Scene): Promise<string> {
  const lib = await drawingLib();
  await fontsFor(lib, scene.elements.map((e) => e.text ?? "").filter(Boolean));
  const blob = await lib.exportToBlob({
    elements: loose(scene.elements),
    files: scene.files as Parameters<Lib["exportToBlob"]>[0]["files"],
    appState: { exportBackground: true, viewBackgroundColor: String(scene.appState.viewBackgroundColor ?? "#ffffff") },
    exportPadding: 24,
    mimeType: "image/png",
    getDimensions: (width: number, height: number) => {
      const scale = Math.min(2, MOST / Math.max(width, height));
      return { width: width * scale, height: height * scale, scale };
    },
  });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
