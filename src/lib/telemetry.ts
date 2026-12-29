import { logWarn, redact } from "./log";

const KEY: string = import.meta.env.VITE_POSTHOG_KEY ?? "";
const HOST = "https://us.i.posthog.com";
const SURVEY: string = import.meta.env.VITE_POSTHOG_SURVEY ?? "";
export const canTrack = !!KEY;
export const canSendFeedback = !!KEY && !!SURVEY;
const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
const ID = "ondra.telemetry.id";

export const VIEWS = ["main", "task", "board", "devices", "prs", "memory", "results", "changes", "settings", "agent"] as const;
export const PANEL_TABS = ["new", "flow", "side", "artifacts", "changes", "pr", "files", "terminal", "browser", "overview", "preview", "reverse", "issues", "device"] as const;
export const KINDS = ["job", "subagent", "review", "answer"] as const;
const PROVIDERS = ["anthropic", "openai", "openai-codex", "google", "openrouter", "xai", "groq", "mistral", "deepseek", "github-copilot", "bedrock", "vertex", "azure", "ollama", "other", "none"] as const;
const MODELS = ["claude-fable", "claude-mythos", "claude-opus", "claude-sonnet", "claude-haiku", "claude", "gpt-6", "gpt-5", "gpt", "o-series", "gemini-pro", "gemini-flash", "gemini", "grok", "deepseek", "qwen", "llama", "mistral", "kimi", "glm", "other", "none"] as const;
export const EFFORTS = ["auto", "off", "minimal", "low", "medium", "high", "xhigh", "max", "persistent"] as const;
export const PERMISSIONS = ["ask", "auto", "full"] as const;
export const WEIGHTS = ["light", "heavy"] as const;
export const THEMES = ["system", "dark", "light"] as const;
const FAULTS = ["network", "auth", "usage_limit", "context_limit", "refused", "engine_exit", "timeout", "no_model", "unknown"] as const;
export const COMMANDS = ["feedback", "btw", "side", "flow", "changes", "files", "terminal", "browser", "pause", "resume", "retry", "start", "done", "merge", "discard", "rename", "ask", "auto", "full", "remember", "memory", "settings", "clear", "compact", "stop", "task", "main", "skill", "other"] as const;
const WHERE = ["main", "task"] as const;

type In<T extends readonly string[]> = T[number];
export interface Job {
  kind: In<typeof KINDS>;
  provider: In<typeof PROVIDERS>;
  model: In<typeof MODELS>;
  effort: In<typeof EFFORTS>;
  permission: In<typeof PERMISSIONS>;
  weight: In<typeof WEIGHTS>;
}
export interface Events {
  app_launched: { first_launch: boolean; onboarded: boolean };
  app_active: { minutes: number };
  settings_snapshot: {
    spaces_n: number; accounts_n: number; tasks_n: number; memories_n: number; skills_n: number;
    anthropic_connected: boolean; openai_connected: boolean; google_connected: boolean; other_connected: boolean;
    isolate_on: boolean; learn_on: boolean; watch_prs_on: boolean; github_write_on: boolean; focus_guard_on: boolean; links_inside: boolean;
    permission: In<typeof PERMISSIONS>; theme: In<typeof THEMES>;
  };
  onboarding_finished: { signed_in: boolean };
  view_opened: { view: In<typeof VIEWS> };
  panel_opened: { tab: In<typeof PANEL_TABS> };
  command_used: { name: In<typeof COMMANDS> };
  message_sent: { where: In<typeof WHERE> };
  decision_answered: { waited_s: number };
  job_started: Job & { isolated: boolean; from_issue: boolean };
  job_finished: Job & { ok: boolean; seconds: number; tokens: number; subagents_n: number; unverified_n: number; ended_by_user: boolean };
  job_failed: Job & { reason: In<typeof FAULTS>; seconds: number };
  job_merged: { hours_open: number };
  job_discarded: { hours_open: number };
  update_installed: { ok: boolean };
  feedback_sent: { with_log: boolean };
  telemetry_off: Record<string, never>;
}
type EventName = keyof Events;
export const EVENTS_DOC = "docs/TELEMETRY.md";
type Kind = "number" | "boolean" | readonly string[];

const JOB: Record<keyof Job, Kind> = { kind: KINDS, provider: PROVIDERS, model: MODELS, effort: EFFORTS, permission: PERMISSIONS, weight: WEIGHTS };
export const SHAPES: { [K in EventName]: Record<keyof Events[K], Kind> } = {
  app_launched: { first_launch: "boolean", onboarded: "boolean" },
  app_active: { minutes: "number" },
  settings_snapshot: {
    spaces_n: "number", accounts_n: "number", tasks_n: "number", memories_n: "number", skills_n: "number",
    anthropic_connected: "boolean", openai_connected: "boolean", google_connected: "boolean", other_connected: "boolean",
    isolate_on: "boolean", learn_on: "boolean", watch_prs_on: "boolean", github_write_on: "boolean", focus_guard_on: "boolean", links_inside: "boolean",
    permission: PERMISSIONS, theme: THEMES,
  },
  onboarding_finished: { signed_in: "boolean" },
  view_opened: { view: VIEWS },
  panel_opened: { tab: PANEL_TABS },
  command_used: { name: COMMANDS },
  message_sent: { where: WHERE },
  decision_answered: { waited_s: "number" },
  job_started: { ...JOB, isolated: "boolean", from_issue: "boolean" },
  job_finished: { ...JOB, ok: "boolean", seconds: "number", tokens: "number", subagents_n: "number", unverified_n: "number", ended_by_user: "boolean" },
  job_failed: { ...JOB, reason: FAULTS, seconds: "number" },
  job_merged: { hours_open: "number" },
  job_discarded: { hours_open: "number" },
  update_installed: { ok: "boolean" },
  feedback_sent: { with_log: "boolean" },
  telemetry_off: {},
};

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export function vet(name: string, props: unknown): string | null {
  if (!own(SHAPES, name)) return `unknown event ${name}`;
  const shape = SHAPES[name as EventName] as Record<string, Kind>;
  if (!props || typeof props !== "object" || Array.isArray(props)) return `${name}: not an object`;
  const given = props as Record<string, unknown>;
  for (const key of Object.keys(given)) if (!own(shape, key)) return `${name}: unknown property ${key}`;
  for (const [key, kind] of Object.entries(shape)) {
    if (!own(given, key)) return `${name}: missing ${key}`;
    const v = given[key];
    if (kind === "number" ? typeof v !== "number" || !Number.isFinite(v) : kind === "boolean" ? typeof v !== "boolean" : typeof v !== "string" || !kind.includes(v)) return `${name}: ${key} is not ${typeof kind === "string" ? `a ${kind}` : "in its set"}`;
  }
  return null;
}

export const pick = <T extends readonly string[]>(set: T, v: unknown, fallback: T[number]): T[number] => (typeof v === "string" && set.includes(v) ? v : fallback);

const FAMILY: [RegExp, In<typeof MODELS>][] = [
  [/fable/, "claude-fable"], [/mythos/, "claude-mythos"], [/opus/, "claude-opus"], [/sonnet/, "claude-sonnet"], [/haiku/, "claude-haiku"], [/claude/, "claude"],
  [/gpt-?6/, "gpt-6"], [/gpt-?5/, "gpt-5"], [/gpt/, "gpt"], [/(^|[/-])o[1-9](-|$)/, "o-series"],
  [/gemini.*pro/, "gemini-pro"], [/gemini.*flash/, "gemini-flash"], [/gemini/, "gemini"],
  [/grok/, "grok"], [/deepseek/, "deepseek"], [/qwen/, "qwen"], [/llama/, "llama"], [/mistral|codestral|devstral/, "mistral"], [/kimi|moonshot/, "kimi"], [/glm/, "glm"],
];
export function modelOf(id: string | undefined): { provider: In<typeof PROVIDERS>; model: In<typeof MODELS> } {
  const [head, ...rest] = (id ?? "").toLowerCase().split("/");
  if (!rest.length) return { provider: "none", model: "none" };
  const name = rest.join("/");
  return { provider: pick(PROVIDERS, head, "other"), model: FAMILY.find(([re]) => re.test(name))?.[1] ?? "other" };
}

const FAULT: [RegExp, In<typeof FAULTS>][] = [
  [/context|too long|maximum.*tokens|prompt is too/i, "context_limit"],
  [/rate.?limit|quota|usage limit|overloaded|\b429\b|credit|billing/i, "usage_limit"],
  [/unauthori[sz]ed|\b401\b|\b403\b|api.?key|log ?in|sign ?in|credential|oauth|expired/i, "auth"],
  [/model.*(not found|unsupported|does not exist)|no model|unknown model/i, "no_model"],
  [/fetch failed|network|ECONN|ENOTFOUND|EAI_AGAIN|socket|\b50[234]\b|bad gateway|unavailable/i, "network"],
  [/timed? ?out|timeout/i, "timeout"],
  [/bad request|\b400\b|invalid_request/i, "refused"],
  [/exit|종료|terminated|killed|signal/i, "engine_exit"],
];
export const faultOf = (message: string | undefined): In<typeof FAULTS> => FAULT.find(([re]) => re.test(message ?? ""))?.[1] ?? "unknown";

interface Sent {
  event: string;
  properties: Record<string, unknown>;
  timestamp: string;
}
const QUEUE_MAX = 200;
const queue: Sent[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let on = () => false;
let common: Record<string, unknown> = {};
let person: Record<string, unknown> = {};

const live = () => canTrack && inTauri && !import.meta.env.DEV && !location.search.includes("fixture");

export function uuid7(now = Date.now()): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  for (let i = 0; i < 6; i++) b[i] = Math.floor(now / 2 ** (8 * (5 - i))) % 256;
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function installId(store: Pick<Storage, "getItem" | "setItem"> = localStorage): { id: string; first: boolean } {
  try {
    const had = store.getItem(ID);
    if (had) return { id: had, first: false };
    const id = crypto.randomUUID();
    store.setItem(ID, id);
    return { id, first: true };
  } catch {
    return { id: "", first: false };
  }
}

export function shape(event: string, props: Record<string, unknown>, id: string, at = new Date()): Sent {
  return { event, properties: { ...common, ...(event === "app_launched" ? person : {}), ...props, distinct_id: id, $process_person_profile: true }, timestamp: at.toISOString() };
}

const post = (batch: Sent[]) =>
  fetch(`${HOST}/batch/`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ api_key: KEY, batch }), keepalive: true, signal: AbortSignal.timeout(15_000) }).then((r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  });

let sending = false;
export async function flushTelemetry() {
  clearTimeout(timer);
  timer = undefined;
  if (sending || !queue.length) return;
  sending = true;
  const batch = queue.splice(0, 50);
  try {
    await post(batch);
  } catch {
    queue.unshift(...batch);
    if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX);
  }
  sending = false;
}

function enqueue(event: string, props: Record<string, unknown>) {
  if (!live() || !on()) return;
  const { id } = installId();
  if (!id) return;
  queue.push(shape(event, props, id));
  if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX);
  if (queue.length >= 20) void flushTelemetry();
  else timer ??= setTimeout(() => void flushTelemetry(), 10_000);
}

export function track<K extends EventName>(name: K, props: Events[K]) {
  const wrong = vet(name, props);
  if (wrong) return refused(wrong);
  enqueue(name, props as Record<string, unknown>);
}

export function jobFailed(props: Events["job_failed"], message: string | undefined) {
  const wrong = vet("job_failed", props);
  if (wrong) return refused(wrong);
  enqueue("job_failed", { ...props, message: tidy(message ?? "", 200) });
}

function refused(why: string) {
  logWarn("telemetry", `refused: ${why}`);
  const e = new Error(why);
  e.name = "TelemetryRefused";
  e.stack = "";
  fault(e, "telemetry");
}

const tidy = (s: string, max = 300) => redact(s).replace(/\s+/g, " ").trim().slice(0, max);
export const frames = (stack: string) =>
  stack.split("\n").map((l) => /^\s*(?:at\s+)?(?:([^\s@(]+)\s*[@(]\s*)?(?:[^\s()]*\/)?([^/\s():?]+)(?:\?[^:\s]*)?:(\d+):(\d+)\)?\s*$/.exec(l)).filter((m) => !!m).slice(0, 12).map((m) => ({ platform: "custom", lang: "javascript", function: m[1] || "?", filename: m[2], lineno: Number(m[3]), colno: Number(m[4]) }));

const spent = new Map<string, number>();
export function fault(error: unknown, site: "ui" | "promise" | "telemetry", handled = true) {
  const n = spent.get(site) ?? 0;
  if (n >= 5) return;
  spent.set(site, n + 1);
  const err = error instanceof Error ? error : undefined;
  enqueue("$exception", { site, $exception_list: [{ type: tidy(err?.name ?? "Error", 80), value: tidy(String(err?.message ?? error ?? "unknown")), mechanism: { handled, synthetic: false }, stacktrace: { type: "raw", frames: err?.stack ? frames(err.stack) : [] } }] });
}

export function startTelemetry(o: { version: string; os: string; lang: string; enabled: () => boolean }): { first: boolean } {
  on = o.enabled;
  const os_version = o.os.replace(/^macOS\s*/, "");
  common = { $lib: "ondra", $lib_version: o.version, app_version: o.version, os: "macos", os_version, lang: o.lang, $session_id: uuid7() };
  person = { $set: { app_version: o.version, os: "macos", os_version, lang: o.lang }, $set_once: { first_seen: new Date().toISOString(), first_version: o.version } };
  const { first } = live() ? installId() : { first: false };
  let minutes = 0;
  const active = () => minutes && (track("app_active", { minutes }), (minutes = 0));
  setInterval(() => document.hasFocus() && ++minutes >= 5 && active(), 60_000);
  window.addEventListener("error", (e) => fault(e.error ?? e.message, "ui", false));
  window.addEventListener("unhandledrejection", (e) => fault(e.reason, "promise", false));
  window.addEventListener("pagehide", () => (active(), void flushTelemetry()));
  document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && void flushTelemetry());
  return { first };
}

export function sendFeedback(text: string, o: { version: string; os: string; where: string; logs?: string }) {
  if (!canSendFeedback) return Promise.reject(new Error("NO_KEY"));
  if (!inTauri) return Promise.resolve();
  const props = { $survey_id: SURVEY, $survey_response: text, app_version: o.version, os_version: o.os, where: o.where, ...(o.logs ? { logs: o.logs } : {}) };
  return post([shape("survey sent", props, installId().id || crypto.randomUUID())]);
}
