import { accountById } from "../state/store";
import type { Account, Connection, ConnectionApi, ConnectionModel } from "../state/types";
import type { FoundModel } from "../lib/native";
import { canPersist, joinMode, PERSISTENT, speedsOf, splitMode, type ModelRef, type Speed } from "../../extensions/lib/modes";
import { engineLevels, PICKABLE } from "./modelLevels";

export const APIS: { id: ConnectionApi; label: string }[] = [
  { id: "openai-completions", label: "OpenAI 호환 · Chat Completions" },
  { id: "openai-responses", label: "OpenAI · Responses" },
  { id: "anthropic-messages", label: "Anthropic 호환 · Messages" },
  { id: "google-generative-ai", label: "Google Gemini" },
];

type Preset = {
  id: string;
  name: string;
  baseUrl: string;
  api: ConnectionApi;
  local?: boolean;
  key: "none" | "optional" | "required";
  example?: string;
};

export const PRESETS: Preset[] = [
  { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", api: "openai-completions", local: true, key: "none" },
  { id: "lmstudio", name: "LM Studio", baseUrl: "http://localhost:1234/v1", api: "openai-completions", local: true, key: "none" },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions", key: "required" },
  { id: "cliproxy", name: "CLIProxyAPI", baseUrl: "", api: "anthropic-messages", key: "required", example: "http://192.168.0.10:8317" },
  { id: "openai", name: "OpenAI 호환", baseUrl: "", api: "openai-completions", key: "optional", example: "https://api.example.com/v1" },
  { id: "anthropic", name: "Anthropic 호환", baseUrl: "", api: "anthropic-messages", key: "optional", example: "https://api.example.com" },
  { id: "custom", name: "직접 입력", baseUrl: "", api: "openai-completions", key: "optional", example: "http://localhost:8000/v1" },
];
export const presetOf = (id: string | undefined) => PRESETS.find((p) => p.id === id) ?? PRESETS[PRESETS.length - 1];
export const GENERIC_PRESETS = new Set(["openai", "anthropic", "custom"]);

export function presetForm(id: string) {
  const p = presetOf(id);
  return { preset: p.id, name: GENERIC_PRESETS.has(p.id) ? "" : p.name, baseUrl: p.baseUrl, api: p.api, needsKey: p.key === "required", keyless: p.key === "none" };
}

export const defaults = (local: boolean) => (local ? { contextWindow: 32768, maxTokens: 8192 } : { contextWindow: 128000, maxTokens: 16384 });

export function modelFromFound(f: FoundModel, local: boolean): ConnectionModel {
  const d = defaults(local);
  const contextWindow = f.contextWindow ?? d.contextWindow;
  return {
    id: f.id,
    ...(f.name ? { name: f.name } : {}),
    contextWindow,
    maxTokens: Math.min(f.maxTokens ?? d.maxTokens, Math.max(1024, Math.floor(contextWindow / 2))),
    tools: f.tools ?? true,
    reasoning: f.reasoning ?? false,
    image: f.image ?? false,
  };
}

export function providerId(name: string, taken: string[] = []): string {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "conn";
  let id = `direct-${slug}`;
  for (let n = 2; taken.includes(id); n++) id = `direct-${slug}-${n}`;
  return id;
}

export const isHub = (preset: string | undefined) => preset === "cliproxy";
export const hubApi = (id: string): ConnectionApi => (/^claude/i.test(id) ? "anthropic-messages" : /^(gpt|codex|o\d)/i.test(id) ? "openai-responses" : "openai-completions");
export const hubBase = (api: ConnectionApi, url: string) => (api === "anthropic-messages" ? normalBase(api, url) : `${normalBase("anthropic-messages", url)}/v1`);

function claudeAge(id: string): number {
  const m = /^claude-[a-z]+-(\d+)(?:-(\d{1,2})(?!\d))?/i.exec(id);
  return m ? Number(m[1]) + Number(m[2] ?? 0) / 100 : 0;
}

export function hubModel(m: ConnectionModel): ConnectionModel {
  const api = hubApi(m.id);
  if (api === "openai-completions") return m;
  const age = claudeAge(m.id);
  const efforts =
    api === "openai-responses" ? (/5\.[6-9]|^gpt-[6-9]/.test(m.id) ? ["low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high", "xhigh"])
    : age >= 4.07 ? ["low", "medium", "high", "xhigh", "max"]
    : age >= 4.06 ? ["low", "medium", "high", "max"]
    : ["low", "medium", "high"];
  return { ...m, tools: true, image: true, reasoning: true, efforts };
}

export function normalBase(api: ConnectionApi, url: string): string {
  const u = url.trim().replace(/\/+$/, "").replace(/\/management\.html$/, "");
  return api === "anthropic-messages" ? u.replace(/\/v1$/, "") : u;
}

const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const RANK: Record<string, number> = { none: 0, off: 0, minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };

export function levelMap(efforts: string[] | undefined): Record<string, string | null> | undefined {
  const allowed = [...new Set((efforts ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e in RANK))];
  if (!allowed.length) return undefined;
  const map: Record<string, string | null> = {};
  for (const level of LEVELS) {
    if (level === "off") {
      map.off = allowed.find((a) => RANK[a] === 0) ?? null;
      continue;
    }
    const on = allowed.filter((a) => RANK[a] > 0);
    if (!on.length) {
      map[level] = null;
      continue;
    }
    map[level] = on.reduce((best, a) => {
      const d = Math.abs(RANK[a] - RANK[level]);
      const bd = Math.abs(RANK[best] - RANK[level]);
      return d < bd || (d === bd && RANK[a] > RANK[best]) ? a : best;
    });
  }
  return map;
}

function compatFor(c: Pick<Connection, "api" | "preset" | "baseUrl">): Record<string, unknown> | undefined {
  if (c.api === "openai-completions") {
    if (c.preset === "openrouter" || c.baseUrl.includes("openrouter.ai")) return undefined;
    return { supportsDeveloperRole: false, supportsStore: false, maxTokensField: "max_tokens" };
  }
  if (c.api === "anthropic-messages") return { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false };
  return undefined;
}

function hubParts(c: Connection, id: string): Record<string, unknown> {
  if (!isHub(c.preset)) return {};
  const api = hubApi(id);
  const compat =
    api === "anthropic-messages" ? { supportsEagerToolInputStreaming: false, supportsLongCacheRetention: false, ...(claudeAge(id) >= 4.06 ? { forceAdaptiveThinking: true } : {}) }
    : api === "openai-responses" ? { supportsLongCacheRetention: false, supportsMaxOutputTokens: false }
    : { supportsDeveloperRole: false, supportsStore: false, maxTokensField: "max_tokens" };
  return { api, baseUrl: hubBase(api, c.baseUrl), compat };
}

export function providerEntry(c: Connection, name: string): Record<string, unknown> {
  const compat = compatFor(c);
  return {
    name: name.trim() || c.provider,
    baseUrl: normalBase(c.api, c.baseUrl),
    api: c.api,
    ...(compat ? { compat } : {}),
    models: c.models.map((m) => {
      const map = m.reasoning ? levelMap(m.efforts) : undefined;
      return {
        id: m.id,
        ...(m.name && m.name !== m.id ? { name: m.name } : {}),
        ...hubParts(c, m.id),
        reasoning: m.reasoning,
        ...(map ? { thinkingLevelMap: map } : {}),
        input: m.image ? ["text", "image"] : ["text"],
        contextWindow: Math.max(1024, Math.round(m.contextWindow)),
        maxTokens: Math.max(256, Math.min(Math.round(m.maxTokens), Math.round(m.contextWindow))),
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
    }),
  };
}

export const connectionOf = (accountId: string | undefined): Connection | undefined => (accountId ? accountById(accountId)?.connection : undefined);
export const isDirect = (a: Account | undefined) => !!a?.connection;

export function connModel(accountId: string | undefined, model: string | undefined): ConnectionModel | undefined {
  const c = connectionOf(accountId);
  if (!c || !model) return undefined;
  const id = model.startsWith(`${c.provider}/`) ? model.slice(c.provider.length + 1) : undefined;
  return id === undefined ? undefined : c.models.find((m) => m.id === id);
}

export function refOf(accountId: string | undefined, model: string | undefined): ModelRef | undefined {
  if (!model) return undefined;
  const i = model.indexOf("/");
  const c = connectionOf(accountId);
  return { provider: model.slice(0, i), id: model.slice(i + 1), ...(c ? { baseUrl: c.baseUrl, hub: isHub(c.preset) } : {}) };
}
export function speedsFor(accountId: string | undefined, model: string | undefined): Exclude<Speed, "">[] {
  const ref = refOf(accountId, model);
  return ref ? speedsOf(ref) : [];
}
function plainLevels(accountId: string | undefined, model: string | undefined): string[] | undefined {
  const m = connModel(accountId, model);
  if (!m) return engineLevels(accountId, model);
  if (!m.reasoning) return [];
  const map = levelMap(m.efforts);
  if (!map) return undefined;
  const takes = new Set(Object.values(map));
  const levels = PICKABLE.filter((l) => takes.has(l));
  return levels.length ? levels : undefined;
}
export function effortLevels(accountId: string | undefined, model: string | undefined): string[] | undefined {
  const levels = plainLevels(accountId, model);
  const ref = refOf(accountId, model);
  return ref && canPersist(ref) && levels?.length !== 0 ? [...(levels ?? PICKABLE), PERSISTENT] : levels;
}
export function nearLevel(levels: string[] | undefined, effort: string): string {
  if (!levels) return effort === PERSISTENT ? "xhigh" : effort;
  if (!levels.length) return "";
  if (levels.includes(effort)) return effort;
  const plain = levels.filter((l) => l !== PERSISTENT);
  const want = RANK[effort === PERSISTENT ? "xhigh" : effort] ?? RANK.high;
  return plain.reduce((best, l) => (Math.abs(RANK[l] - want) <= Math.abs(RANK[best] - want) ? l : best), plain[0]);
}
export function effortShown(accountId: string | undefined, model: string | undefined, value: string): string {
  const { effort } = splitMode(value);
  const levels = effortLevels(accountId, model);
  const to = levels && !levels.includes(effort) ? levelMap(connModel(accountId, model)?.efforts)?.[effort] : undefined;
  return to && levels?.includes(to) ? to : nearLevel(levels, effort);
}
export function modeShown(accountId: string | undefined, model: string | undefined, value: string): string {
  const { speed } = splitMode(value);
  const effort = effortShown(accountId, model, value);
  return speed && effort && speedsFor(accountId, model).includes(speed) ? joinMode(effort, speed) : effort;
}

export function modeLists(accountId: string, models: string[]): { levels: Record<string, string[]>; speeds: Record<string, string[]> } {
  const some = (of: (m: string) => string[] | undefined, empty: boolean) => Object.fromEntries(models.flatMap((m) => {
    const l = of(m);
    return l && (empty || l.length) ? [[m, l]] : [];
  }));
  return { levels: some((m) => effortLevels(accountId, m), true), speeds: some((m) => speedsFor(accountId, m), false) };
}

export function canUseTools(accountId: string | undefined, model: string | undefined): boolean {
  return connModel(accountId, model)?.tools !== false;
}

export function connModelLabel(accountId: string | undefined, model: string): string | undefined {
  const c = connectionOf(accountId);
  if (!c || !model.startsWith(`${c.provider}/`)) return undefined;
  const m = connModel(accountId, model);
  return m?.name || model.slice(c.provider.length + 1);
}

export function firstModel(c: Connection): string {
  const m = c.models.find((x) => x.tools) ?? c.models[0];
  return m ? `${c.provider}/${m.id}` : "";
}

export const toolsRefused = (message: string) =>
  /does not support tools|tools? (?:use |calling )?(?:is |are )?not supported|not support(?:ed)? (?:for )?(?:tool|function)|tool_choice.*not supported|function calling is not (?:enabled|supported)/i.test(message);
