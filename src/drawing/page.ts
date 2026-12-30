import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { CaptureUpdateAction, Excalidraw, MainMenu, restoreElements } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import "../styles/drawing.css";
import { fontsHere } from "./kit";
import type { El, Scene } from "./scene";
import { keepInStep, type Disk } from "./sync";

export interface Opening {
  disk: Disk;
  every: number;
  dark: boolean;
  lang: "ko" | "en";
  failed: (e: unknown) => void;
  link: (url: string) => void;
}
export interface Opened {
  dark: (on: boolean) => void;
  flush: () => Promise<void>;
}

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH: string | string[] | undefined;
    openDrawing?: (o: Opening) => Promise<Opened>;
  }
}

fontsHere();
type Elements = Parameters<ExcalidrawImperativeAPI["updateScene"]>[0]["elements"];
type Files = Parameters<ExcalidrawImperativeAPI["addFiles"]>[0];
const loose = (list: El[]) => list as unknown as NonNullable<Elements>;

window.openDrawing = async (o) => {
  let api: ExcalidrawImperativeAPI | undefined;
  let looked = false;
  let turn: (on: boolean) => void = () => {};

  const show = () => api?.scrollToContent(undefined, { fitToViewport: true, viewportZoomFactor: 0.94, maxZoom: 1, canvasOffsets: { top: 72, bottom: 64 }, animate: false });
  const sync = keepInStep(
    o.disk,
    {
      now: () => ({
        source: "",
        elements: [...api!.getSceneElements()] as unknown as El[],
        appState: { viewBackgroundColor: api!.getAppState().viewBackgroundColor },
        files: api!.getFiles() as unknown as Record<string, unknown>,
      }),
      clean: (s) => ({ ...s, elements: restoreElements(loose(s.elements), null, { repairBindings: true }) as unknown as El[] }),
      put: (s) => {
        const here = new Map(api!.getSceneElementsIncludingDeleted().map((e) => [e.id, e]));
        const elements = s.elements.map((e) => {
          const was = here.get(e.id);
          return !was || (was as unknown) === e ? e : { ...e, version: Math.max(was.version, e.version ?? 1) + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) };
        });
        api!.addFiles(Object.values(s.files) as unknown as Files);
        api!.updateScene({ elements: loose(elements), appState: { viewBackgroundColor: String(s.appState.viewBackgroundColor ?? "#ffffff") }, captureUpdate: CaptureUpdateAction.NEVER });
        if (!looked) show();
      },
      busy: () => {
        const s = api?.getAppState();
        return !s || s.cursorButton === "down" || !!s.editingTextElement || !!s.multiElement;
      },
    },
    o.failed,
  );

  let pressed = 0;
  window.addEventListener("pointerdown", () => {
    clearTimeout(pressed);
    pressed = window.setTimeout(() => (pressed = 0), 200);
  }, true);
  window.addEventListener("focus", (e) => void (pressed && e.target === window && e.stopImmediatePropagation()), true);

  const first: Scene = await sync.open();
  const ready = new Promise<void>((done) => {
    function Page() {
      const [dark, setDark] = useState(o.dark);
      turn = setDark;
      return h(
        Excalidraw,
        {
          excalidrawAPI: (a) => {
            api = a;
            done();
          },
          initialData: {
            elements: loose(first.elements),
            appState: { viewBackgroundColor: String(first.appState.viewBackgroundColor ?? "#ffffff") },
            files: first.files as never,
            scrollToContent: true,
          },
          theme: dark ? "dark" : "light",
          langCode: o.lang === "ko" ? "ko-KR" : "en",
          aiEnabled: false,
          handleKeyboardGlobally: true,
          UIOptions: { canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, clearCanvas: false, toggleTheme: false } },
          onLinkOpen: (e, event) => {
            event.preventDefault();
            if (e.link) o.link(e.link);
          },
        },
        h(MainMenu, null, h(MainMenu.DefaultItems.SearchMenu), h(MainMenu.DefaultItems.Help), h(MainMenu.DefaultItems.ChangeCanvasBackground)),
      );
    }
    createRoot(document.querySelector("#drawing")!).render(h(Page));
  });
  await ready;
  requestAnimationFrame(show);

  for (const kind of ["pointerdown", "keydown", "paste", "drop"]) window.addEventListener(kind, () => sync.touch(), true);
  for (const kind of ["pointerdown", "wheel", "keydown"]) window.addEventListener(kind, () => void (looked = true), true);
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.code !== "KeyS") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    void sync.flush();
  }, true);
  window.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || !(e.metaKey || e.ctrlKey) || window.parent === window) return;
    const { key, code, metaKey, ctrlKey, shiftKey, altKey } = e;
    if (!window.parent.dispatchEvent(new KeyboardEvent("keydown", { key, code, metaKey, ctrlKey, shiftKey, altKey, cancelable: true }))) e.preventDefault();
  });
  setInterval(() => void sync.step(), o.every);
  document.addEventListener("visibilitychange", () => document.hidden && void sync.flush());
  window.addEventListener("pagehide", () => void sync.flush());
  return { dark: (on) => turn(on), flush: () => sync.flush() };
};
