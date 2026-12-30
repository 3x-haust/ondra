import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { fsRead, globalSkills, skillList } from "../lib/native";
import { state } from "../state/store";
import type { SpaceId } from "../state/types";
import { skillsIn } from "./memory";
import { askHost } from "./hosts";

interface MenuSkill {
  name: string;
  description: string;
  from: "bundled" | "mine" | "user";
}

const [found, setFound] = createSignal<MenuSkill[]>([]);
let at = 0;

export function skillDescription(md: string): string {
  const fm = /^---\n([\s\S]*?)\n---/.exec(md)?.[1] ?? "";
  const m = /^description:\s*(?:[>|][-+]?\s*\n((?:[ \t]+.*\n?)+)|(.*))/m.exec(fm);
  if (!m) return "";
  return (m[1] ?? m[2] ?? "").replace(/\s+/g, " ").replace(/^["']|["']$/g, "").trim();
}

export function menuHidden(md: string): boolean {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(md)?.[1] ?? "";
  return /^[ \t]+ondra-menu:[ \t]*["']?hidden["']?[ \t]*$/m.test(fm);
}

async function load() {
  const [own, user] = await Promise.all([skillList().catch(() => []), globalSkills().catch(() => [])]);
  const bundled = await Promise.all(
    own.map(async (f) => {
      const md = (await fsRead(f.path).catch(() => ({ text: "" }))).text ?? "";
      return menuHidden(md) ? undefined : { name: f.name, description: skillDescription(md), from: "bundled" as const };
    }),
  );
  setFound([...bundled.filter((s) => s !== undefined), ...user.map((g) => ({ name: g.name, description: g.description, from: "user" as const }))]);
}

const mine = (space: SpaceId) => skillsIn(space).map((s) => ({ name: s.name, description: s.description, from: "mine" as const }));
const once = (list: MenuSkill[]) => {
  const seen = new Set<string>();
  return list.filter((s) => s.name && !seen.has(s.name) && !!seen.add(s.name));
};

export async function skillsFor(space: SpaceId): Promise<MenuSkill[]> {
  if (Date.now() - at > 60_000 || !found().length) {
    at = Date.now();
    await load();
  }
  return once([...mine(space), ...found()]);
}

const [far, setFar] = createStore<Record<string, MenuSkill[]>>({});
const farAt = new Map<string, number>();

export function menuSkills(on?: { host: string; task?: string; project?: string; space?: string }): MenuSkill[] {
  if (on) {
    const key = `${on.host}|${on.task ?? ""}|${on.project ?? ""}|${on.space ?? ""}`;
    if (Date.now() - (farAt.get(key) ?? 0) > 60_000) {
      farAt.set(key, Date.now());
      void askHost<MenuSkill[]>(on.host, "far.skills", [{ task: on.task, project: on.project, space: on.space }])
        .then((l) => void (Array.isArray(l) && setFar(key, l)))
        .catch(() => {});
    }
    return far[key] ?? [];
  }
  if (Date.now() - at > 60_000) {
    at = Date.now();
    void load();
  }
  return once([...mine(state.space), ...found()]);
}
