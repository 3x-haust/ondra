import { joinMode, splitMode } from "../../extensions/lib/modes";
import { androidSdkStatus, toolStatus } from "../lib/native";
import type { RemoteModels } from "../ui/ModelPicker";
import { accountById, ownSpaces, state, updateAccount } from "../state/store";
import type { Reviewer } from "../state/types";
import { inLang, t, type Lang } from "../i18n";
import { browserComponent, componentNote, componentOf } from "./components";
import { connectionOf, connModelLabel, effortLevels, modeLists, speedsFor } from "./connections";
import { reviewersFor } from "./crosscheck";
import { effortFor, setModelEffort } from "./models";
import { modelsNow, refreshModels } from "./modelList";
import { engine } from "./rpc";
import { available, checkUpdate, installNow, jobsWorking, restartNow, restartQueued, restartWhenIdle, updateNote, updateReady, updateStatus, updateTrouble } from "./update";
import { ring } from "./sound";
import { setZoom, zoom, ZOOMS } from "../state/zoom";
import { version as appVersion } from "../../package.json";

export interface FarModelRow {
  id: string;
  label: string;
  note?: string;
  model: string;
  thinking: string;
  efforts: Record<string, string>;
  remote: RemoteModels;
}
export interface FarGeneral {
  zoom: number;
  models: FarModelRow[];
  checks: { dir: string; rule: string; project: string; command: string; off: boolean }[];
  review: { spaces: { id: string; label: string }[]; now: string; list: Record<string, Reviewer[]>; accounts: { id: string; space: string; label: string; brand: string; remote: RemoteModels }[] };
  parts: { title: string; value: string; warn?: boolean }[];
  update: { version: string; note: string; available?: string; ready: boolean; queued: boolean; busy: boolean; checking: boolean; working: boolean; restart?: boolean; trouble?: { at: number; why: string } };
}

const bad = () => new Error("bad request");
function need(ok: unknown): asserts ok {
  if (!ok) throw bad();
}

const mine = (id: unknown) => {
  const a = typeof id === "string" ? accountById(id) : undefined;
  return a && a.providers.length > 0 && ownSpaces().some((s) => s.id === a.space) ? a : undefined;
};
const signed = () => state.accounts.filter((a) => mine(a.id));

const brand = (p = "") => (/anthropic|claude/.test(p) ? "claude" : /codex|chatgpt|openai/.test(p) ? "openai" : /gemini|google/.test(p) ? "googlegemini" : /copilot/.test(p) ? "githubcopilot" : "");

function remoteOf(id: string, name: string): RemoteModels {
  const models = modelsNow(id) ?? [];
  const direct = !!connectionOf(id);
  return {
    models,
    auto: accountById(id)?.model || undefined,
    name,
    ...modeLists(id, models),
    ...(direct ? { names: Object.fromEntries(models.flatMap((m) => { const n = connModelLabel(id, m); return n ? [[m, n]] : []; })) } : {}),
  };
}

let version = "";

export async function generalRead(l: Lang): Promise<FarGeneral> {
  const { accountName } = await import("../ui/AccountPicker");
  const { whichAccount } = await import("../views/Settings");
  for (const a of signed()) if (!modelsNow(a.id)) await refreshModels(a.id).catch(() => {});
  const st = await toolStatus().catch(() => null);
  const android = await androidSdkStatus().catch(() => null);
  version ||= await import("@tauri-apps/api/app").then((m) => m.getVersion()).catch(() => appVersion);
  return inLang(l, () => {
    const part = (title: string, v: string | null | undefined, ready: boolean | undefined, component?: string) => {
      const note = componentNote(component ? componentOf(component) : undefined);
      return note ? { title, value: note } : !ready ? { title, value: t("없음|missing"), warn: true } : { title, value: v && v !== "dev" ? v : t("준비됨") };
    };
    const analyzer = componentOf("binary-analysis");
    const parts = [
      part(t("에이전트"), engine.info.engineVersion, engine.ready, "engine"),
      part(t("브라우저"), st?.browserVersion, !!st?.browserVersion && st?.chromeReady, browserComponent()),
      part(t("앱 조작"), st?.desktopVersion, !!st?.desktopVersion),
      ...(android
        ? [android.busy
            ? { title: t("Android SDK"), value: android.busy === "emulator" ? t("받는 중 {p}%", { p: android.percent }) : t("준비 중") }
            : android.adb ? { title: t("Android SDK"), value: android.emulator ? t("준비됨") : "adb" } : { title: t("Android SDK"), value: t("없음|missing"), warn: true }]
        : []),
      ...(analyzer ? [part(t("바이너리 분석"), analyzer.version.split("-")[0], analyzer.state === "ready", "binary-analysis")] : []),
    ];
    const note = updateNote();
    const accounts = signed().map((a) => ({ id: a.id, space: a.space, label: accountName(a, true), brand: brand(a.providers[0]), remote: remoteOf(a.id, accountName(a, true)) }));
    return {
      zoom: zoom(),
      models: signed()
        .sort((x, y) => Number(y.space === state.space) - Number(x.space === state.space))
        .map((a) => ({ id: a.id, label: accountName(a, true), note: whichAccount(a), model: a.model ?? "", thinking: effortFor(a.id) || "", efforts: Object.fromEntries((modelsNow(a.id) ?? []).map((m) => [m, effortFor(a.id, m) || ""])), remote: remoteOf(a.id, accountName(a, true)) })),
      checks: [],
      review: {
        spaces: ownSpaces().map((s) => ({ id: s.id, label: t(s.label) })),
        now: ownSpaces().some((s) => s.id === state.space) ? state.space : (ownSpaces()[0]?.id ?? ""),
        list: Object.fromEntries(ownSpaces().map((s) => [s.id, reviewersFor(s.id)])),
        accounts,
      },
      parts,
      update: { version, note, ...(available() ? { available: available()! } : {}), ready: !!updateReady() && updateReady() === available(), queued: !!restartQueued(), busy: updateStatus() === "installing", checking: updateStatus() === "checking", working: jobsWorking(), restart: true, ...(updateTrouble() ? { trouble: updateTrouble()! } : {}) },
    };
  });
}

function checkModel(id: string, model: unknown, effort: unknown): [string, string] {
  need(typeof model === "string" && (!model || (modelsNow(id) ?? []).includes(model)));
  const m = model || accountById(id)?.model || "";
  const known = effortLevels(id, m) ?? [];
  const levels = connectionOf(id) ? known : ["off", "minimal", "low", "medium", "high", "xhigh", "max", ...known];
  const { effort: level, speed } = splitMode(typeof effort === "string" ? effort : "");
  need(effort === undefined || effort === "" || (joinMode(level, speed) === effort && levels.includes(level) && (!speed || speedsFor(id, m).includes(speed))));
  return [model, (effort as string | undefined) ?? ""];
}

const ANSWER_FIRST = 400;
const soon = (go: () => unknown) => void setTimeout(() => void Promise.resolve(go()).catch(() => {}), ANSWER_FIRST);

export async function generalWrite(v: unknown): Promise<unknown> {
  const o = (v ?? {}) as Record<string, unknown>;
  switch (o.op) {
    case "zoom":
      need(ZOOMS.includes(o.z as never));
      return setZoom(o.z as number);
    case "model": {
      const a = mine(o.id);
      need(a);
      const [m, e] = checkModel(a.id, o.model, o.effort);
      return updateAccount(a.id, (x) => setModelEffort(x, m, e));
    }
    case "reviewers": {
      const { MAX_REVIEWERS, setReviewers } = await import("../views/ReviewSettings");
      need(ownSpaces().some((s) => s.id === o.space) && Array.isArray(o.list) && o.list.length <= MAX_REVIEWERS);
      const list = (o.list as Record<string, unknown>[]).map((r): Reviewer => {
        const a = mine(r?.account);
        need(a && a.space === o.space);
        const [m, e] = checkModel(a.id, r.model, r.thinking);
        return { account: a.id, model: m, ...(e ? { thinking: e } : {}) };
      });
      return setReviewers(o.space as string, list);
    }
    case "update":
      if (o.do === "check") return void checkUpdate();
      if (o.do === "install") return soon(installNow);
      if (o.do === "whenIdle") return soon(() => restartWhenIdle());
      if (o.do === "restart") return soon(restartNow);
      need(o.do === "restartIdle");
      return soon(() => restartWhenIdle(restartNow));
    case "ring":
      return ring("done", { test: true });
  }
  throw bad();
}
