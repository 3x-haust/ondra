import { flushLog, logError, logInfo } from "../lib/log";
import { flushTelemetry, track } from "../lib/telemetry";
import { createSignal } from "solid-js";
import { checkForUpdate, installUpdate, onUpdateProgress, prepareUpdate, restartApp } from "../lib/native";
import { dropToast, toast } from "../state/ui";
import { flushState, state, setQuitting } from "../state/store";
import { t } from "../i18n";

const FIRST = 5_000;
const EVERY = 3 * 60_000;
const AGAIN = 30_000;
const IDLE_LOOK = 3_000;
let shown = "";
let notice = 0;
let lastCheck = 0;
let preparing: { version: string; done: Promise<boolean> } | null = null;

type UpdateState = "idle" | "checking" | "latest" | "installing";
const [status, setStatus] = createSignal<UpdateState>("idle");
const [available, setAvailable] = createSignal<string | null>(null);
const [checkedAt, setCheckedAt] = createSignal(0);
const [progress, setProgress] = createSignal<number | null>(null);
const [ready, setReady] = createSignal<string | null>(null);
const [queued, setQueued] = createSignal(false);
const [trouble, setTrouble] = createSignal<{ at: number; why: string } | null>(null);
export { trouble as updateTrouble, available, checkedAt, progress as updateProgress, queued as restartQueued, ready as updateReady, status as updateStatus };

export const jobsWorking = () => state.tasks.some((t) => !t.parentId && t.status === "running");

let idle: ReturnType<typeof setInterval> | undefined;
export function restartWhenIdle(go: () => unknown = installNow) {
  if (!jobsWorking()) return void go();
  if (queued()) return;
  setQueued(true);
  let quiet = 0;
  idle = setInterval(() => {
    quiet = jobsWorking() ? 0 : quiet + 1;
    if (quiet >= 2) void go();
  }, IDLE_LOOK);
}
const unqueue = () => {
  clearInterval(idle);
  idle = undefined;
  setQueued(false);
};

void onUpdateProgress((p) => setProgress(p.percent));

function prepare(version: string): Promise<boolean> {
  if (ready() === version) return Promise.resolve(true);
  if (preparing && preparing.version !== version) return preparing.done.then(() => prepare(version));
  if (!preparing) {
    const done = prepareUpdate()
      .catch(() => false)
      .then((ok) => {
        preparing = null;
        setProgress(null);
        if (ok) setReady(version);
        return ok;
      });
    preparing = { version, done };
  }
  return preparing.done;
}

export async function checkUpdate(manual = false) {
  if (status() === "checking" || status() === "installing") return;
  lastCheck = Date.now();
  setStatus("checking");
  const next = await checkForUpdate().catch(() => null);
  setCheckedAt(Date.now());
  setAvailable(next?.version ?? null);
  setStatus(next ? "idle" : "latest");
  if (!next) {
    if (manual) toast(t("최신 버전이에요"));
    return;
  }
  if (notice && shown && shown !== next.version) { dropToast(notice); notice = 0; }
  const ok = await prepare(next.version);
  if (!ok || queued() || (next.version === shown && !manual)) return;
  shown = next.version;
  if (notice) dropToast(notice);
  const action = jobsWorking()
    ? {
        label: t("작업 끝나면 다시 시작"),
        run: () => {
          restartWhenIdle();
          if (queued()) toast(t("작업이 끝나면 다시 시작해요"));
        },
      }
    : { label: t("다시 시작|update"), run: () => void installNow() };
  if (manual) notice = toast(t("{v} 업데이트 준비됨", { v: next.version }), "info", action, { ms: 8_000 });
}

export async function installNow() {
  if (status() === "installing") return;
  unqueue();
  setTrouble(null);
  setStatus("installing");
  if (notice) dropToast(notice);
  try {
    if (preparing) await preparing.done;
    if (!ready()) {
      const next = await checkForUpdate().catch(() => null);
      setCheckedAt(Date.now());
      if (next) setAvailable(next.version);
    }
    await flushState().catch(() => {});
    setQuitting(true);
    logInfo("update", `installing ${available() ?? "update"}`);
    track("update_installed", { ok: true });
    flushLog();
    await flushTelemetry();
    await installUpdate();
  } catch (e) {
    setQuitting(false);
    logError("update", `install failed: ${e instanceof Error ? e.message : String(e)}`);
    track("update_installed", { ok: false });
    setStatus("idle");
    setProgress(null);
    const why = e instanceof Error ? e.message : String(e);
    const offline = /fetch|network|timed? ?out|connect|dns|release json|status code|50\d/i.test(why);
    setTrouble({ at: Date.now(), why: offline ? "" : why });
    toast(updateFailed({ why: offline ? "" : why }), "bad");
  }
}

export const updateFailed = (f: { why: string }) => (f.why ? t("업데이트하지 못했어요 · {why}", { why: f.why }) : t("업데이트 서버가 잠시 응답하지 않아요. 조금 뒤 다시 눌러 주세요"));

export async function restartNow() {
  if (status() === "installing") return;
  unqueue();
  setStatus("installing");
  try {
    await flushState().catch(() => {});
    setQuitting(true);
    logInfo("update", "restarting");
    flushLog();
    await flushTelemetry();
    await restartApp();
  } catch (e) {
    setQuitting(false);
    setStatus("idle");
    logError("update", `restart failed: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}

export function freshen() {
  if (!lastCheck || Date.now() - lastCheck > AGAIN) void checkUpdate();
}

export function startUpdates() {
  setTimeout(() => void checkUpdate(), FIRST);
  setInterval(() => void checkUpdate(), EVERY);
  window.addEventListener("focus", () => {
    if (lastCheck) freshen();
  });
}

export const updateNote = () => {
  const v = available() ?? "";
  const p = progress();
  if (status() === "checking") return t("확인 중");
  if (p !== null) return t("{v} 받는 중", { v }) + (p < 0 ? "" : ` ${p}%`);
  if (status() === "installing") return t("다시 시작하는 중");
  if (queued()) return t("작업이 끝나면 다시 시작해요");
  if (v) return ready() === v ? t("{v} 준비됨", { v }) : t("{v} 있음", { v });
  return checkedAt() ? t("최신 버전") : "";
};
