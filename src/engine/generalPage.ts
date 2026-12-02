// This device's Settings › 일반 rows the shared settings (engine/appSettings.ts) don't carry, for a
// connected device's Settings drawn the same (views/Settings.tsx General): its screen size, the
// default model of each account, its own checks, the models that review, what it runs with and its
// update. Read in that device's language; a change checked here as the page here would make it.
import { androidSdkStatus, toolStatus } from "../lib/native";
import type { RemoteModels } from "../ui/ModelPicker";
import { accountById, ownSpaces, state, updateAccount } from "../state/store";
import type { Reviewer } from "../state/types";
import { inLang, t, type Lang } from "../i18n";
import { componentNote, componentOf } from "./components";
import { connectionOf, connModelLabel, effortLevels } from "./connections";
import { reviewersFor } from "./crosscheck";
import { command, loadLocalChecks, localChecks, setCheckOff } from "./localChecks";
import { effortFor, setModelEffort } from "./models";
import { modelsNow, refreshModels } from "./modelList";
import { engine, tilde } from "./rpc";
import { available, checkedAt, checkUpdate, installNow, jobsWorking, restartQueued, restartWhenIdle, updateProgress, updateReady, updateStatus } from "./update";
import { setZoom, zoom, ZOOMS } from "../state/zoom";
import { version as appVersion } from "../../package.json";

export interface FarModelRow {
  id: string;
  label: string;
  model: string;
  thinking: string;
  /** the effort each model is set to */
  efforts: Record<string, string>;
  remote: RemoteModels;
}
export interface FarGeneral {
  zoom: number;
  models: FarModelRow[];
  checks: { dir: string; rule: string; project: string; command: string; off: boolean }[];
  review: { spaces: { id: string; label: string }[]; now: string; list: Record<string, Reviewer[]>; accounts: { id: string; space: string; label: string; brand: string; remote: RemoteModels }[] };
  parts: { title: string; value: string; warn?: boolean }[];
  update: { version: string; note: string; available?: string; ready: boolean; queued: boolean; busy: boolean; checking: boolean; working: boolean };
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

/** the service an account logs in to, for its mark (views/ReviewSettings.tsx) */
const brand = (p = "") => (/anthropic|claude/.test(p) ? "claude" : /codex|chatgpt|openai/.test(p) ? "openai" : /gemini|google/.test(p) ? "googlegemini" : /copilot/.test(p) ? "githubcopilot" : "");

function remoteOf(id: string, name: string): RemoteModels {
  const models = modelsNow(id) ?? [];
  const direct = !!connectionOf(id);
  return {
    models,
    auto: accountById(id)?.model || undefined,
    name,
    ...(direct ? { levels: Object.fromEntries(models.flatMap((m) => { const l = effortLevels(id, m); return l ? [[m, l]] : []; })) } : {}),
    ...(direct ? { names: Object.fromEntries(models.flatMap((m) => { const n = connModelLabel(id, m); return n ? [[m, n]] : []; })) } : {}),
  };
}

let version = "";

export async function generalRead(l: Lang): Promise<FarGeneral> {
  const { accountName } = await import("../ui/AccountPicker");
  for (const a of signed()) if (!modelsNow(a.id)) await refreshModels(a.id).catch(() => {});
  await loadLocalChecks().catch(() => {});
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
      part(t("브라우저"), st?.browserVersion, !!st?.browserVersion && st?.chromeReady, "chrome"),
      part(t("앱 조작"), st?.desktopVersion, !!st?.desktopVersion),
      ...(android
        ? [android.busy
            ? { title: t("Android SDK"), value: android.busy === "emulator" ? t("받는 중 {p}%", { p: android.percent }) : t("준비 중") }
            : android.adb ? { title: t("Android SDK"), value: android.emulator ? t("준비됨") : "adb" } : { title: t("Android SDK"), value: t("없음|missing"), warn: true }]
        : []),
      ...(analyzer ? [part(t("바이너리 분석"), analyzer.version.split("-")[0], analyzer.state === "ready", "binary-analysis")] : []),
    ];
    const v = available() ?? "";
    const p = updateProgress();
    const note =
      updateStatus() === "checking" ? t("확인 중")
      : p !== null ? t("{v} 받는 중", { v }) + (p < 0 ? "" : ` ${p}%`)
      : updateStatus() === "installing" ? t("다시 시작하는 중")
      : restartQueued() ? t("작업이 끝나면 다시 시작해요")
      : updateReady() && updateReady() === available() ? t("{v} 준비됨", { v })
      : available() ? t("{v} 있음", { v })
      : checkedAt() ? t("최신 버전")
      : "";
    const accounts = signed().map((a) => ({ id: a.id, space: a.space, label: accountName(a, true), brand: brand(a.providers[0]), remote: remoteOf(a.id, accountName(a, true)) }));
    return {
      zoom: zoom(),
      models: signed()
        .sort((x, y) => Number(y.space === state.space) - Number(x.space === state.space))
        .map((a) => ({ id: a.id, label: accountName(a, true), model: a.model ?? "", thinking: effortFor(a.id) || "", efforts: Object.fromEntries((modelsNow(a.id) ?? []).map((m) => [m, effortFor(a.id, m) || ""])), remote: remoteOf(a.id, accountName(a, true)) })),
      checks: localChecks().map((c) => ({ dir: c.dir, rule: c.rule, project: tilde(c.project), command: command(c), off: !!c.off })),
      review: {
        spaces: ownSpaces().map((s) => ({ id: s.id, label: t(s.label) })),
        now: ownSpaces().some((s) => s.id === state.space) ? state.space : (ownSpaces()[0]?.id ?? ""),
        list: Object.fromEntries(ownSpaces().map((s) => [s.id, reviewersFor(s.id)])),
        accounts,
      },
      parts,
      update: { version, note, ...(available() ? { available: available()! } : {}), ready: !!updateReady() && updateReady() === available(), queued: !!restartQueued(), busy: updateStatus() === "installing", checking: updateStatus() === "checking", working: jobsWorking() },
    };
  });
}

/** a model of the account's (none: its own), and an effort it takes */
function checkModel(id: string, model: unknown, effort: unknown): [string, string] {
  need(typeof model === "string" && (!model || (modelsNow(id) ?? []).includes(model)));
  const m = model || accountById(id)?.model || "";
  const levels = connectionOf(id) ? (effortLevels(id, m) ?? []) : ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  need(effort === undefined || effort === "" || (typeof effort === "string" && levels.includes(effort)));
  return [model, (effort as string | undefined) ?? ""];
}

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
    case "check": {
      const c = localChecks().find((x) => x.dir === o.dir);
      need(c && typeof o.on === "boolean");
      return setCheckOff(c, !o.on);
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
      if (o.do === "check") return checkUpdate(true);
      if (o.do === "install") return installNow();
      need(o.do === "whenIdle");
      return restartWhenIdle();
  }
  throw bad();
}
