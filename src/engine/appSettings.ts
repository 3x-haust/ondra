import { freshAgent } from "../lib/freshAgent";
import { AUTO_PICKS, autoOf } from "../state/autoPick";
import { agentHome, deviceAccounts } from "./agentPlaces";
import { discordTokenFromSecret, discordTokenHas, discordTokenSet } from "../lib/native";
import { setState, state } from "../state/store";
import type { AgentPlace, Permission } from "../state/types";
import { reviewersFor } from "./crosscheck";
import { callChoices, callHome, callPick, setCallModel } from "./callModel";

type Kind = { type: "bool" } | { type: "int"; min: number; max: number } | { type: "enum"; of: string[] } | { type: "text"; max: number } | { type: "list"; max: number };
interface Entry {
  where: string;
  kind: Kind;
  get: () => unknown;
  set: (v: never) => void | Promise<void>;
  missing?: unknown;
}

const agent = () => state.settings.agent ?? freshAgent();
const setAgent = async (patch: Record<string, unknown>) => {
  const { setAgent: put, stopAgent } = await import("./discord");
  if (patch.on === true) return (await import("./agentHub")).takeHere();
  put(patch);
  if ("on" in patch) void stopAgent();
};

export const SETTINGS: Record<string, Entry> = {
  "review.models": {
    where: "일반 › 코드 리뷰 › 함께 리뷰할 모델 (\"provider/id\" of logged-in accounts, e.g. [\"openai-codex/gpt-6-astra\", \"anthropic/claude-opus-5-5\"]; each reads the change and the findings are merged; [] = the job's own model)",
    kind: { type: "list", max: 3 },
    missing: [],
    get: () => reviewersFor(state.space).map((r) => r.model || `${r.account} (default)`),
    set: (v: string[]) => {
      const list = (v ?? []).map((m) => String(m).trim()).filter(Boolean);
      const out = list.map((model) => {
        const provider = model.split("/")[0];
        const acct = state.accounts.find((a) => a.space === state.space && a.providers.includes(provider));
        if (!acct) throw new Error(`no account logged in to ${provider} in this workspace`);
        return { account: acct.id, model };
      });
      setState("settings", "reviewersBySpace", (m) => ({ ...(m ?? {}), [state.space]: out }));
    },
  },
  theme: { where: "일반 › 테마", kind: { type: "enum", of: ["system", "dark", "light"] }, get: () => state.settings.theme, set: (v: "system" | "dark" | "light") => setState("settings", "theme", v) },
  language: { where: "일반 › 언어", kind: { type: "enum", of: ["system", "ko", "en"] }, get: () => state.settings.language ?? "system", set: (v: "system" | "ko" | "en") => setState("settings", "language", v) },
  links: { where: "일반 › 링크 열기", kind: { type: "enum", of: ["inside", "outside"] }, get: () => state.settings.links ?? "inside", set: (v: "inside" | "outside") => setState("settings", "links", v) },
  permission: { where: "일반 › 기본 권한 (ask 매번 묻기 · auto 자동 판단 · full 전체 권한)", kind: { type: "enum", of: ["ask", "auto", "full"] }, get: () => state.settings.permission ?? "auto", set: (v: Permission) => setState("settings", "permission", v) },
  isolate: { where: "일반 › 작업 폴더와 GitHub › 작업마다 새 워크트리", kind: { type: "bool" }, get: () => state.settings.isolate, set: (v: boolean) => setState("settings", "isolate", v) },
  learn: { where: "일반 › 확인과 메모리 › 메모리 자동 저장", kind: { type: "bool" }, get: () => state.settings.learn, set: (v: boolean) => setState("settings", "learn", v) },
  appCheck: { where: "일반 › 확인과 메모리 › 끝내기 전에 앱 직접 실행해 보기", kind: { type: "bool" }, missing: true, get: () => state.settings.appCheck !== false, set: (v: boolean) => setState("settings", "appCheck", v) },
  autoMergeFixes: { where: "일반 › 작업 폴더와 GitHub › 확인된 버그 수정은 바로 병합", kind: { type: "bool" }, missing: true, get: () => state.settings.autoMergeFixes !== false, set: (v: boolean) => setState("settings", "autoMergeFixes", v) },
  ruleChecks: { where: "일반 › 확인과 메모리 › 말한 규칙을 코드로 지키기", kind: { type: "bool" }, missing: true, get: () => state.settings.ruleChecks !== false, set: (v: boolean) => setState("settings", "ruleChecks", v) },
  watchPullRequests: { where: "not on the page (asked for: PR 리뷰 자동 대응): new reviews, comments, failed checks and conflicts on a job's pull request go back to that job", kind: { type: "bool" }, get: () => !!state.settings.watchPullRequests, set: (v: boolean) => setState("settings", "watchPullRequests", v) },
  githubWrite: { where: "일반 › 작업 폴더와 GitHub › GitHub 푸시·PR 허용", kind: { type: "bool" }, missing: true, get: () => state.settings.githubWrite !== false, set: (v: boolean) => setState("settings", "githubWrite", v) },
  browserPip: { where: "일반 › 알림과 미리보기 › 작업 브라우저 작게 띄우기", kind: { type: "bool" }, missing: true, get: () => state.settings.browserPip !== false, set: (v: boolean) => setState("settings", "browserPip", v) },
  jobSound: { where: "일반 › 알림과 미리보기 › 알림 소리", kind: { type: "bool" }, missing: true, get: () => state.settings.jobSound !== false, set: (v: boolean) => setState("settings", "jobSound", v) },
  jobSoundVolume: { where: "일반 › 알림과 미리보기 › 소리 크기 (percent)", kind: { type: "int", min: 5, max: 100 }, missing: 50, get: () => Math.round(Math.min(1, Math.max(0, state.settings.jobSoundVolume ?? 0.5)) * 100), set: (v: number) => setState("settings", "jobSoundVolume", v / 100) },
  instructions: { where: "일반 › 공통 지침 (applies to every job)", kind: { type: "text", max: 20_000 }, missing: "", get: () => state.settings.instructions ?? "", set: (v: string) => setState("settings", "instructions", v) },
  remoteAwake: {
    where: "기기 › 잠자기 방지 (while connected to other devices)",
    kind: { type: "bool" },
    get: () => !!state.settings.remoteAwake,
    set: async (v: boolean) => (setState("settings", "remoteAwake", v), (await import("./remote")).keepAwake()),
  },
  focusGuard: { where: "일반 › macOS 권한 › 창 보호", kind: { type: "bool" }, get: () => state.settings.focusGuard, set: (v: boolean) => setState("settings", "focusGuard", v) },
  telemetry: { where: "일반 › 익명 사용 통계 보내기", kind: { type: "bool" }, missing: true, get: () => state.settings.telemetry !== false, set: (v: boolean) => setState("settings", "telemetry", v) },
  skillReflect: { where: "일반 › 확인과 메모리 › 스킬 고치기 제안", kind: { type: "bool" }, get: () => !!state.settings.skillReflect, set: (v: boolean) => setState("settings", "skillReflect", v) },
  "agent.on": { where: "에이전트 › 에이전트 켜기 (needs a bot token: Discord, Telegram or Slack, or iMessage on a Mac)", kind: { type: "bool" }, get: () => agent().on, set: (v: boolean) => setAgent({ on: v }) },
  "agent.name": { where: "에이전트 › 이름", kind: { type: "text", max: 32 }, get: () => agent().name, set: (v: string) => setAgent({ name: v }) },
  "agent.ownerId": { where: "에이전트 › 내 디스코드 ID (digits; empty = the bot's owner)", kind: { type: "text", max: 24 }, get: () => agent().ownerId ?? "", set: (v: string) => setAgent({ ownerId: v.replace(/\D/g, "") || undefined }) },
  "agent.space": { where: "에이전트 › 일하는 곳 › 모든 채널 (a workspace id, a connected device's h:<device>:<id>, or none: found by the project named, else asked)", kind: { type: "enum", of: [] }, get: () => agent().space ?? "none", set: (v: string) => setAgent({ space: v === "none" ? undefined : v }) },
  "agent.others": { where: "에이전트 › 다른 사람과 대화", kind: { type: "bool" }, missing: true, get: () => agent().others !== false, set: (v: boolean) => setAgent({ others: v }) },
  "agent.callModel": {
    where: "에이전트 › 음성·영상 통화 › 통화 모델 (auto follows the agent, account:provider/model applies to calls only and can incur usage charges)",
    kind: { type: "enum", of: [] },
    missing: "auto",
    get: () => callPick(),
    set: (id: string) => setCallModel(id),
  },
  "agent.account": { where: "에이전트 › AI 계정 (an account id of its workspace, auto = the workspace's choice, or auto:<service> = switch only among that service's accounts, e.g. auto:Claude)", kind: { type: "enum", of: [] }, missing: "auto", get: () => agent().account ?? "auto", set: (v: string) => setAgent({ account: v === "auto" ? undefined : v }) },
  "agent.channels": { where: "에이전트 › 대화할 채널 (channel ids; empty = wherever it's called)", kind: { type: "list", max: 200 }, get: () => agent().channels ?? [], set: (v: string[]) => setAgent({ channels: v }) },
  "agent.voice": { where: "에이전트 › 말투와 성격 (empty = the default voice)", kind: { type: "text", max: 20_000 }, get: () => agent().voice ?? "", set: (v: string) => setAgent({ voice: v }) },
};

export const SHARED_SETTINGS = ["theme", "language", "links", "permission", "isolate", "githubWrite", "autoMergeFixes", "appCheck", "learn", "ruleChecks", "skillReflect", "browserPip", "jobSound", "jobSoundVolume", "instructions", "telemetry"] as const;
export type SharedSetting = (typeof SHARED_SETTINGS)[number];
export const sharedSettings = (): Record<string, unknown> => Object.fromEntries(SHARED_SETTINGS.map((k) => [k, SETTINGS[k].get()]));
export async function setShared(key: string, v: unknown): Promise<unknown> {
  if (!(SHARED_SETTINGS as readonly string[]).includes(key)) throw new Error(`no setting ${key}`);
  const c = checked(key, v);
  if (!c.ok) throw new Error(c.why);
  await SETTINGS[key].set(c.value as never);
  return SETTINGS[key].get();
}

export const AGENT_SHARED = ["agent.on", "agent.name", "agent.ownerId", "agent.others", "agent.voice", "agent.space", "agent.account", "agent.callModel", "agent.call", "agent.channels", "agent.token", "agent.tokenValue", "agent.places", "agent.messengerToken", "agent.messengerOn", "agent.unlink", "agent.dmOn", "agent.claim"] as const;
const VIA_KEYS = ["telegram", "slack", "imessage"] as const;
const SLOTS = ["telegram", "slackBot", "slackApp"] as const;
export async function setAgentShared(key: string, v: unknown): Promise<unknown> {
  if (!(AGENT_SHARED as readonly string[]).includes(key)) throw new Error(`no setting ${key}`);
  if (key === "agent.call") return (await import("./callsPage")).callsOp(v);
  if (key === "agent.tokenValue") {
    const token = typeof v === "string" ? v.trim() : "";
    if (!token || token.length > 200) throw new Error("bad request");
    await discordTokenSet(token);
    if (state.settings.agent?.on) void import("./discord").then((m) => m.syncDiscord());
    return true;
  }
  if (["agent.messengerToken", "agent.messengerOn", "agent.unlink", "agent.dmOn", "agent.claim"].includes(key)) return setMessengerShared(key, v);
  if (key === "agent.places") {
    const places = checkedPlaces(v);
    await setAgent({ places });
    return state.settings.agent?.places ?? [];
  }
  if (key === "agent.token") {
    const r = (await writeSettings({ [key]: v }))[key] as { changed: boolean; why?: string };
    if (!r.changed) throw new Error(r.why ?? "bad request");
    return true;
  }
  const c = checked(key, v);
  if (!c.ok) throw new Error(c.why);
  if (key === "agent.space") await setAgent({ space: c.value === "none" ? undefined : c.value, account: undefined });
  else await SETTINGS[key].set(c.value as never);
  return SETTINGS[key].get();
}

async function setMessengerShared(key: string, v: unknown): Promise<unknown> {
  const m = await import("./messengers");
  const o = (v ?? {}) as Record<string, unknown>;
  const via = (x: unknown) => {
    if (!(VIA_KEYS as readonly unknown[]).includes(x)) throw new Error("bad request");
    return x as (typeof VIA_KEYS)[number];
  };
  if (key === "agent.messengerToken") {
    const value = typeof o.value === "string" ? o.value.trim() : "";
    if (!(SLOTS as readonly unknown[]).includes(o.slot) || !value || value.length > 300) throw new Error("bad request");
    await m.setMessengerToken(o.slot as (typeof SLOTS)[number], value);
    return true;
  }
  if (key === "agent.messengerOn") {
    if (typeof o.on !== "boolean") throw new Error("bad request");
    await m.setMessengerOn(o.via === "discord" ? "discord" : via(o.via), o.on);
    return true;
  }
  if (key === "agent.unlink") return m.unlinkOwner(via(v)), true;
  if (key === "agent.dmOn") return m.setDmOn(String(v)), true;
  return m.claimCode();
}

export function checkedPlaces(v: unknown): AgentPlace[] {
  if (!Array.isArray(v) || v.length > 50) throw new Error("bad request");
  const seen = new Set<string>();
  return v.map((x) => {
    const p = (x ?? {}) as Record<string, unknown>;
    const channel = typeof p.channel === "string" ? p.channel : "";
    const ok = (k: string) => p[k] === undefined || typeof p[k] === "string";
    if (!/^(\d{1,24}|(tg|sl|im):[^\s~]{1,200})$/.test(channel) || seen.has(channel) || !ok("label") || !ok("space") || !ok("account")) throw new Error("bad request");
    seen.add(channel);
    const space = (p.space as string | undefined) || undefined;
    const account = (p.account as string | undefined) || undefined;
    if (space && !state.spaces.some((s) => s.id === space)) throw new Error(`no workspace ${space}`);
    if (account && !autoOf(account) && !state.accounts.some((a) => a.id === account) && !deviceAccounts(space).some((a) => a.id === account)) throw new Error(`no account ${account}`);
    const label = typeof p.label === "string" ? p.label.slice(0, 120) : undefined;
    return { channel, ...(label ? { label } : {}), ...(space ? { space } : {}), ...(account ? { account } : {}) } as AgentPlace;
  });
}

const spaceIds = () => ["none", ...state.spaces.map((s) => s.id)];
const agentAccountIds = () => ["auto", ...AUTO_PICKS, ...state.accounts.filter((a) => a.space === agentHome(agent())).map((a) => a.id), ...deviceAccounts(agent().space).map((a) => a.id)];
function kindOf(key: string, e: Entry): Kind {
  if (key === "agent.space") return { type: "enum", of: spaceIds() };
  if (key === "agent.account") return { type: "enum", of: agentAccountIds() };
  if (key === "agent.callModel") return { type: "enum", of: ["auto", ...callChoices().map((m) => m.id)] };
  return e.kind;
}

export async function readSettings(space = state.space): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, e] of Object.entries(SETTINGS)) {
    if (key === "agent.callModel" && space !== callHome()) continue;
    const kind = kindOf(key, e);
    out[key] = { value: e.get(), where: e.where, takes: kind };
  }
  out["agent.token"] = { value: (await discordTokenHas()) ? "set (in the keychain)" : "not set", where: "에이전트 › 봇 토큰", takes: { type: "secret name", note: "write agent.token with the name of a saved secret (Settings › 시크릿); the value moves natively and is never shown" } };
  return out;
}

export function checked(key: string, v: unknown): { ok: true; value: unknown } | { ok: false; why: string } {
  const e = SETTINGS[key];
  if (!e) return { ok: false, why: `no setting ${key}` };
  const kind: Kind = kindOf(key, e);
  switch (kind.type) {
    case "bool":
      return typeof v === "boolean" ? { ok: true, value: v } : v === "true" || v === "false" ? { ok: true, value: v === "true" } : { ok: false, why: `${key} takes true or false` };
    case "int": {
      const n = typeof v === "number" ? v : Number(v);
      return Number.isInteger(n) && n >= kind.min && n <= kind.max ? { ok: true, value: n } : { ok: false, why: `${key} takes a whole number ${kind.min}–${kind.max}` };
    }
    case "enum":
      return kind.of.includes(String(v)) ? { ok: true, value: String(v) } : { ok: false, why: `${key} takes one of ${kind.of.join(", ")}` };
    case "text":
      return typeof v === "string" && v.length <= kind.max ? { ok: true, value: v.trim() } : { ok: false, why: `${key} takes text up to ${kind.max} characters` };
    case "list": {
      const list = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[,\s]+/) : null;
      const clean = list?.map((x) => x.trim()).filter(Boolean);
      return clean && clean.length <= kind.max ? { ok: true, value: clean } : { ok: false, why: `${key} takes a list of up to ${kind.max}` };
    }
  }
}

export async function writeSettings(changes: Record<string, unknown>, space = state.space): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(changes)) {
    if (key === "agent.callModel" && space !== callHome()) {
      out[key] = { changed: false, why: "Call settings belong to another workspace" };
      continue;
    }
    if (key === "agent.token") {
      const name = String(v ?? "").trim();
      try {
        await discordTokenFromSecret(name);
        out[key] = { changed: true, now: `the bot token from secret ${name}` };
        if (state.settings.agent?.on) void import("./discord").then((m) => m.syncDiscord());
      } catch (e) {
        out[key] = { changed: false, why: e instanceof Error ? e.message : String(e) };
      }
      continue;
    }
    const c = checked(key, v);
    if (!c.ok) {
      out[key] = { changed: false, why: c.why };
      continue;
    }
    const before = SETTINGS[key].get();
    try {
      await SETTINGS[key].set(c.value as never);
    } catch (e) {
      out[key] = { changed: false, error: e instanceof Error ? e.message : String(e) };
      continue;
    }
    out[key] = { changed: true, was: before, now: SETTINGS[key].get() };
  }
  return out;
}
