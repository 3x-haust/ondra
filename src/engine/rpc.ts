import { createSignal } from "solid-js";
import { agentAlive, agentSend, engineInfo, onEvent, type EngineInfo } from "../lib/native";
import { t } from "../i18n";

interface AgentHandlers {
  event: (ev: any) => void;
  exit?: (code: number | null) => void;
}

const handlers = new Map<string, AgentHandlers>();
const waiting = new Map<string, (ev: any) => void>();
const stderrTail = new Map<string, string[]>();
const alive = new Set<string>();
const [infoSig, setInfo] = createSignal<EngineInfo | null>(null);
const empty: EngineInfo = { enginePath: null, engineVersion: null, dataDir: "", home: "" };

export const engine = {
  get info() {
    return infoSig() ?? empty;
  },
  get ready() {
    const i = infoSig();
    return !i || !!i.enginePath;
  },
  get checked() {
    return !!infoSig();
  },
};

export const expand = (p: string) => (p === "~" || p.startsWith("~/") ? engine.info.home + p.slice(1) : p);
export const tilde = (p: string) => {
  const h = engine.info.home;
  return h && p.startsWith(h) ? `~${p.slice(h.length)}` : p;
};

type Unlisten = () => void;
const subs = ((globalThis as { __ondraRpcSubs?: Unlisten[] }).__ondraRpcSubs ??= []);

let starting: Promise<void> = Promise.resolve();
export function startRpc(): Promise<void> {
  return (starting = starting.catch(() => {}).then(start));
}

async function start() {
  setInfo(await engineInfo());
  for (const id of await agentAlive()) alive.add(id);
  for (const un of subs.splice(0)) un();
  subs.push(await onEvent<{ id: string; ev: any }>("agent:event", ({ id, ev }) => {
    if (ev.type === "response" && ev.id && waiting.has(ev.id)) {
      waiting.get(ev.id)!(ev);
      waiting.delete(ev.id);
      return;
    }
    handlers.get(id)?.event(ev);
  }));
  subs.push(await onEvent<{ id: string; code: number | null }>("agent:exit", ({ id, code }) => {
    alive.delete(id);
    handlers.get(id)?.exit?.(code);
  }));
  subs.push(await onEvent<{ id: string; line: string }>("agent:stderr", ({ id, line }) => {
    const tail = stderrTail.get(id) ?? [];
    tail.push(line);
    stderrTail.set(id, tail.slice(-12));
  }));
}

export async function refreshEngine() {
  setInfo(await engineInfo());
}

export const isAlive = (id: string) => alive.has(id);
export const markAlive = (id: string) => alive.add(id);
export const markDead = (id: string) => alive.delete(id);
export const stderrOf = (id: string) => (stderrTail.get(id) ?? []).join("\n");
export const clearStderr = (id: string) => stderrTail.delete(id);
export const listen = (id: string, h: AgentHandlers) => handlers.set(id, h);

let seq = 0;
export function request(agentId: string, command: Record<string, unknown>, timeoutMs?: number): Promise<any> {
  const id = `r${++seq}`;
  timeoutMs ??= command.type === "prompt" ? 15 * 60_000 : command.type === "compact" ? 10 * 60_000 : 30_000;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error(t("{s}초 동안 응답이 없어요 ({cmd})", { s: Math.round(timeoutMs! / 1000), cmd: String(command.type) })));
    }, timeoutMs);
    waiting.set(id, (ev) => {
      clearTimeout(timer);
      ev.success === false ? reject(new Error(ev.error ?? t("{cmd} 실패", { cmd: String(command.type) }))) : resolve(ev.data);
    });
    const cmd = command.type === "prompt" && !command.streamingBehavior ? { ...command, streamingBehavior: "followUp" } : command;
    agentSend(agentId, { ...cmd, id }).catch((e) => {
      clearTimeout(timer);
      waiting.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

export function providerSays(message: string): string {
  const at = message.indexOf("{");
  if (at >= 0) {
    try {
      const j = JSON.parse(message.slice(at));
      const said = j?.error?.message ?? j?.message ?? (typeof j?.error === "string" ? j.error : undefined);
      if (typeof said === "string" && said.trim()) return said.replace(/\s+/g, " ").trim();
    } catch {
    }
  }
  return message.replace(/^\s*\d{3}\b[:\s]*/, "").replace(/\s+/g, " ").trim();
}

const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n).replace(/\s+\S*$/, "")}…`);

export function explain(message: string): string {
  const m = message.match(/'([^']+)' model is not supported/i);
  if (m) return t("이 계정에서 쓸 수 없는 모델 · {m}", { m: m[1] });
  if (isRefusal(message)) return t("모델 제공사의 정책 검사에 걸려서 답을 못 했어요 · 말을 바꿔서 다시 보내 주세요");
  if (isUsageLimit(message)) return t("사용 한도 도달 · {msg}", { msg: clip(providerSays(message), 140) });
  if (isSignIn(message)) return t("로그인이 필요해요 · 설정 › 계정");
  if (/no (api key|credentials)|not configured/i.test(message)) return t("연결된 계정이 없어요 · 설정 › 계정");
  return message.replace(/\s+/g, " ").slice(0, 220);
}

export const isUsageLimit = (e: string) => /rate.?limit|usage.?limit|exceed your account|\b429\b|quota|too many requests/i.test(e) && !/context|too long|prompt is too/i.test(e);

export const isSignIn = (e: string) => /unauthori[sz]ed|invalid.*token|\b(401|403)\b|\blog ?in\b|authentication failed/i.test(e);

export const isSignedOut = (e: string) =>
  /invalid_grant|refresh token (has )?(expired|been revoked|revoked|is invalid)|refresh_token_(reused|invalidated|expired)|session has ended|please log in again/i.test(e);

export const isRefusal = (message: string) => /blocked as it seems to violate|violat\w* (our|anthropic's|the) (usage polic|terms)/i.test(message);

export const isModelError = (message: string) =>
  /model is not supported|model_not_found|does not exist|not available|unknown model|no access to model/i.test(message);
