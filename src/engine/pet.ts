import { createEffect, on } from "solid-js";
import { onEvent, petDelete, petImport, petOpened, petSay, petSet, type PetConfig, type PetWord } from "../lib/native";
import { toast } from "../state/ui";
import { t } from "../i18n";
import { decisionFor, setState, state, taskById } from "../state/store";
import type { Decision, Task } from "../state/types";
import { startTalk } from "./petTalk";

export const PET_SIZE = 88;
export const MAX_PETS = 5;
const petIds = () => {
  const p = state.settings.pet;
  const ids = p?.ids?.length ? p.ids : [p?.id || "default"];
  return ids.slice(0, MAX_PETS);
};
export const petConfig = (): PetConfig => ({
  on: !!state.settings.pet?.on,
  ids: petIds(),
  size: state.settings.pet?.size ?? PET_SIZE,
  names: state.settings.pet?.names,
  sizes: state.settings.pet?.sizes,
  v: state.settings.pet?.v,
  hands: !!state.settings.pet?.hands,
  talk: !!state.settings.pet?.talk,
});

export type LabKey = "talk" | "hands";
export const labOn = (cfg: PetConfig, key: LabKey) => !!cfg.on && !!cfg.hands && !!cfg[key];
export const labPatch = (key: LabKey, on: boolean): Partial<PetConfig> => (key === "talk" ? { talk: on } : { hands: on, talk: on, ...(on ? { on: true } : {}) });

export function togglePet(ids: string[], id: string): string[] {
  if (ids.includes(id)) return ids.length > 1 ? ids.filter((x) => x !== id) : ids;
  return [...ids, id].slice(-MAX_PETS);
}

function petAsk(d: Decision | undefined) {
  if (!d || d.ui || !d.options.length || d.options.length > 3) return undefined;
  return { decisionId: d.id, question: d.question, options: d.options.map((o) => ({ id: o.id, label: o.label, primary: o.primary })) };
}

export function petWord(t: Pick<Task, "id" | "status" | "parentId" | "title">, was: string | undefined, at = Date.now(), d?: Decision): PetWord | undefined {
  if (t.parentId || !was || was === t.status) return undefined;
  if (t.status === "done") return { kind: "done", taskId: t.id, title: t.title, at };
  if (t.status === "waiting") return { kind: "waiting", taskId: t.id, title: t.title, at, ask: petAsk(d) };
  if (t.status === "failed") return { kind: "failed", taskId: t.id, title: t.title, at };
  if (was === "waiting") return { kind: "clear", taskId: t.id };
  return undefined;
}

export function tellPet(t: Task, was: string | undefined) {
  if (!state.settings.pet?.on) return;
  const w = petWord(t, was, Date.now(), decisionFor(t.id));
  if (w) void petSay(w).catch(() => {});
}

export function wearPet(id: string) {
  const clean = id.trim().replace(/[^\w.-]/g, "").slice(0, 64);
  if (!clean) return;
  const ids = petIds();
  setState("settings", "pet", { ...petConfig(), on: true, ids: ids.includes(clean) ? ids : [...ids, clean].slice(-MAX_PETS), v: Date.now() });
}
export type { PetConfig };

export async function removePet(id: string) {
  await petDelete(id);
  const ids = petConfig().ids.filter((x) => x !== id);
  const names = { ...(state.settings.pet?.names ?? {}) };
  const sizes = { ...(state.settings.pet?.sizes ?? {}) };
  delete names[id];
  delete sizes[id];
  setState("settings", "pet", { ...petConfig(), ids: ids.length ? ids : ["default"], names, sizes });
}

export const pickPet = (id: string) => setState("settings", "pet", { ...petConfig(), on: true, ids: togglePet(petIds(), id) });

export function startPet(open: (t: Task) => void, openSettings: () => void) {
  startTalk();
  createEffect(on(() => JSON.stringify(petConfig()), () => void petSet(petConfig()).catch(() => {})));
  createEffect(
    on(
      () => state.tasks.filter((t) => t.status === "running" && !t.parentId).length,
      (n) => state.settings.pet?.on && void petSay({ kind: "busy", n }).catch(() => {}),
    ),
  );
  const told = new Set<string>();
  createEffect(
    on(
      () => state.decisions.map((d) => d.id).join(","),
      () => {
        if (!state.settings.pet?.on) return;
        for (const d of state.decisions) {
          if (told.has(d.id)) continue;
          told.add(d.id);
          const t = taskById(d.taskId);
          if (t && !t.parentId && t.status === "waiting") void petSay({ kind: "waiting", taskId: t.id, title: t.title, at: Date.now(), ask: petAsk(d) }).catch(() => {});
        }
      },
    ),
  );
  void onEvent<{ taskId?: string; settings?: boolean }>("pet:open", ({ taskId, settings }) => {
    if (settings) return openSettings();
    const t = taskId ? taskById(taskId) : undefined;
    if (t) open(t);
  });
  const takeOpened = async () => {
    for (const path of await petOpened().catch(() => [])) {
      const file = path.split("/").pop() ?? path;
      try {
        wearPet(await petImport(path));
        toast(t("{file} 펫을 가져와서 화면에 띄웠어요", { file }));
      } catch (e) {
        toast(`${file}: ${String(e)}`, "bad");
      }
    }
  };
  void takeOpened();
  void onEvent("pet:opened", () => void takeOpened());
  void onEvent<{ answer?: { decisionId: string; optionId: string }; hide?: boolean }>("pet:tell", ({ answer, hide }) => {
    if (hide) setState("settings", "pet", { ...petConfig(), on: false });
    if (answer) void import("./tasks").then((m) => m.decide(answer.decisionId, answer.optionId));
  });
}
