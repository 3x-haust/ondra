import { mergeScenes, parseScene, sameScene, sceneText, type Scene } from "./scene";

export interface Disk {
  stat: () => Promise<number | null>;
  read: () => Promise<{ text: string; modified: number }>;
  write: (text: string, expect: number) => Promise<number>;
}
export interface Sheet {
  now: () => Scene;
  clean: (s: Scene) => Scene;
  put: (s: Scene) => void;
  busy: () => boolean;
}

const copy = (s: Scene): Scene => ({ ...s, elements: s.elements.map((e) => ({ ...e })) });

export function keepInStep(disk: Disk, sheet: Sheet, failed: (e: unknown) => void) {
  let base: Scene | undefined;
  let seen = 0;
  let touched = false;
  let running: Promise<void> | undefined;

  const pull = async () => {
    const { text, modified } = await disk.read();
    let theirs: Scene;
    try {
      theirs = sheet.clean(parseScene(text));
    } catch (e) {
      if (!base) throw e;
      return false;
    }
    if (base) sheet.put(copy(mergeScenes(base, copy(sheet.now()), theirs)));
    base = theirs;
    seen = modified;
    return true;
  };

  const save = async () => {
    for (let i = 0; i < 4; i++) {
      const mine = copy(sheet.now());
      if (!base || !touched || sameScene(base, mine)) return;
      try {
        seen = await disk.write(sceneText({ ...mine, source: base.source, appState: { ...base.appState, ...mine.appState } }), seen);
        base = mine;
        return;
      } catch (e) {
        if (!String(e).includes("CHANGED")) return failed(e);
        if (!(await pull())) return;
      }
    }
  };

  const step = async () => {
    if (!base || sheet.busy()) return;
    const at = await disk.stat().catch(() => null);
    if (at && at !== seen && !sheet.busy()) await pull().catch(() => {});
    if (!sheet.busy()) await save();
  };

  return {
    open: async () => {
      await pull();
      return copy(base!);
    },
    touch: () => void (touched = true),
    isTouched: () => touched,
    step: () => (running ??= step().finally(() => (running = undefined))),
    flush: () => save(),
  };
}
