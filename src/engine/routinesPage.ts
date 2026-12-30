import { ownSpaces, projectsShown, state } from "../state/store";
import type { Routine, RoutineWhen, SpaceId } from "../state/types";
import { inLang, t, type Lang } from "../i18n";
import { addRoutine, removeRoutine, routineById, routineLine, runRoutine, runsOf, saveRoutine } from "./routines";
import { EVENT_LABEL, MIN_EVERY, validTime } from "./routineTime";

export interface FarRoutinesPage {
  spaces: { id: string; label: string }[];
  routines: Routine[];
  lines: Record<string, string>;
  projects: Record<string, { id: string; label: string }[]>;
  names: Record<string, string>;
  lasts?: Record<string, string>;
}

const mine = (r: Routine) => !r.agent && !r.draft && ownSpaces().some((s) => s.id === r.space);

export function routinesPage(l: Lang): FarRoutinesPage {
  return inLang(l, () => {
    const routines = (state.routines ?? []).filter(mine);
    const projects: FarRoutinesPage["projects"] = {};
    const names: Record<string, string> = {};
    for (const s of ownSpaces()) {
      projects[s.id] = projectsShown(s.id).map((p) => {
        names[p.id] = p.name;
        return { id: p.id, label: p.host ? `${p.name} · ${p.hostName ?? t("기기")}` : p.name };
      });
    }
    return { spaces: ownSpaces().map((s) => ({ id: s.id, label: t(s.label) })), routines, lines: Object.fromEntries(routines.map((r) => [r.id, routineLine(r)])), projects, names, lasts: Object.fromEntries(routines.flatMap((r) => { const last = r.lastTask && (runsOf(r.id).slice(-1)[0]?.id ?? r.lastTask); return last ? [[r.id, last]] : []; })) };
  });
}

const bad = () => new Error("bad request");
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}

function checkWhen(v: unknown, alarm: boolean): RoutineWhen {
  const w = (v ?? {}) as Record<string, unknown>;
  if (w.kind === "daily") {
    const days = w.days === undefined ? undefined : (w.days as unknown[]);
    need(typeof w.time === "string" && validTime(w.time) && (days === undefined || (Array.isArray(days) && days.every((d) => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6))));
    return { kind: "daily", time: w.time, ...(days?.length && days.length < 7 ? { days: [...new Set(days as number[])].sort() } : {}) };
  }
  if (w.kind === "every") {
    need(typeof w.minutes === "number" && Number.isInteger(w.minutes) && w.minutes >= MIN_EVERY && w.minutes <= 7 * 1440);
    return { kind: "every", minutes: w.minutes };
  }
  if (w.kind === "once") {
    need(typeof w.at === "number" && Number.isFinite(w.at) && w.at > Date.now() - 60_000);
    return { kind: "once", at: w.at };
  }
  need(!alarm && w.kind === "event" && typeof w.event === "string" && w.event in EVENT_LABEL && (w.filter === undefined || (typeof w.filter === "string" && w.filter.length <= 200)));
  return { kind: "event", event: w.event as never, ...(w.filter ? { filter: w.filter as string } : {}) };
}

export function checkPatch(space: SpaceId, alarm: boolean, v: unknown): Partial<Routine> {
  const p = (v ?? {}) as Record<string, unknown>;
  const out: Partial<Routine> = {};
  if ("title" in p) need(typeof p.title === "string"), (out.title = p.title.trim().slice(0, 80) || t("루틴"));
  if ("prompt" in p) need(typeof p.prompt === "string" && p.prompt.trim() && p.prompt.length <= 20_000), (out.prompt = (p.prompt as string).trim());
  if ("project" in p) {
    need(p.project === undefined || p.project === null || (typeof p.project === "string" && projectsShown(space).some((x) => x.id === p.project)));
    out.project = (p.project as string | null | undefined) || undefined;
  }
  if ("when" in p) out.when = checkWhen(p.when, alarm);
  if ("mode" in p) need(p.mode === "continue" || p.mode === "fresh"), (out.mode = p.mode as Routine["mode"]);
  if ("quiet" in p) need(typeof p.quiet === "boolean"), (out.quiet = p.quiet as boolean);
  if ("enabled" in p) need(typeof p.enabled === "boolean"), (out.enabled = p.enabled as boolean);
  if ("snoozeAt" in p) need(p.snoozeAt === undefined || p.snoozeAt === null), (out.snoozeAt = undefined);
  return out;
}

export type RoutineChange = { save: string; patch: unknown } | { add: { space: string; alarm?: boolean; patch: unknown } } | { remove: string } | { run: string; open?: boolean };

export function routineChange(c: RoutineChange, l: Lang): string | { job: string } | undefined {
  need(c && typeof c === "object");
  if ("add" in c) {
    const a = c.add ?? ({} as never);
    need(ownSpaces().some((s) => s.id === a.space));
    const alarm = a.alarm === true;
    const p = checkPatch(a.space, alarm, a.patch);
    need(p.prompt && p.when && (p.when.kind !== "event" || p.project));
    addRoutine({ space: a.space, title: alarm ? p.prompt.slice(0, 80) : p.title ?? p.prompt.slice(0, 40), prompt: p.prompt, when: p.when, mode: alarm ? "fresh" : (p.mode ?? "continue"), quiet: alarm ? false : (p.quiet ?? true), ...(alarm ? {} : { project: p.project }), ...(alarm ? { alarm: true } : {}), enabled: true });
    return;
  }
  const id = "save" in c ? c.save : "remove" in c ? c.remove : "run" in c ? c.run : undefined;
  const r = typeof id === "string" ? routineById(id) : undefined;
  need(r && mine(r));
  if ("remove" in c) return void removeRoutine(r.id);
  if ("run" in c) {
    need(!r.alarm);
    const job = runRoutine(r.id, { manual: true });
    if (!job) return undefined;
    return c.open === true ? { job } : inLang(l, () => t("시작했어요"));
  }
  const p = checkPatch(r.space, !!r.alarm, c.patch);
  need(!(p.when?.kind === "event" && !(p.project ?? r.project)));
  saveRoutine(r.id, p);
}
