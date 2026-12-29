import { createStore } from "solid-js/store";
import { engineModels } from "../lib/native";
import { accountById, state, updateAccount } from "../state/store";
import { canUseTools } from "./connections";
import { keepLevels } from "./modelLevels";

const KEY = "ondra.models.v1";
const read = (): Record<string, string[]> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
};
const [lists, setLists] = createStore<Record<string, string[]>>(read());
const inflight = new Map<string, Promise<string[]>>();
const fresh = new Set<string>();

const RANK = [/opus/i, /sonnet/i, /gpt-6/i, /gpt-5\.6/i, /gpt-5/i, /gemini.*pro/i, /claude/i, /gpt/i];
const WEAK = /mini|nano|haiku|flash|lite/i;
const score = (m: string) => {
  const i = RANK.findIndex((r) => r.test(m));
  return (i < 0 ? RANK.length : i) + (WEAK.test(m) ? 20 : 0);
};
export const idOf = (m: string) => m.split("/").pop() ?? m;
const ofProviders = (providers: string[], m: string) => !providers.length || providers.some((p) => m.startsWith(`${p}/`));

export function bestModel(accountId: string, list: string[], bad: Set<string> = new Set()): string | null {
  const logged = accountById(accountId)?.providers ?? [];
  const pool = list
    .filter((m) => !bad.has(idOf(m)))
    .filter((m) => ofProviders(logged, m))
    .sort((x, y) => Number(!canUseTools(accountId, x)) - Number(!canUseTools(accountId, y)) || score(x) - score(y));
  return pool[0] ?? null;
}

function fillModel(accountId: string, list: string[]) {
  const a = accountById(accountId);
  if (!a || !a.providers.length || !list.length) return;
  if (a.model) return;
  const pick = bestModel(accountId, list, new Set(a.badModels.map(idOf))) ?? bestModel(accountId, list);
  if (pick) updateAccount(accountId, (x) => (x.model = pick));
}

export async function ensureModel(accountId: string): Promise<string | undefined> {
  const a = accountById(accountId);
  if (!a) return undefined;
  if (!a.model) fillModel(accountId, await modelsOf(accountId).catch(() => [] as string[]));
  return accountById(accountId)?.model || undefined;
}

export async function refreshModels(accountId: string, force = false): Promise<string[]> {
  const list = await readModelList(accountId, force);
  fillModel(accountId, list);
  return list;
}

export function readModelList(accountId: string, force = false): Promise<string[]> {
  const conn = state.accounts.find((a) => a.id === accountId)?.connection;
  if (conn) {
    const l = conn.models.map((m) => `${conn.provider}/${m.id}`);
    setLists(accountId, l);
    return Promise.resolve(l);
  }
  if (!force && fresh.has(accountId)) return Promise.resolve(lists[accountId] ?? []);
  const going = inflight.get(accountId);
  if (going && !force) return going;
  const p = engineModels(accountId)
    .then((rows) => {
      const l = rows.map((r) => (typeof r === "string" ? r : r.id));
      keepLevels(accountId, rows.filter((r) => typeof r !== "string"));
      fresh.add(accountId);
      if (l.length) {
        setLists(accountId, l);
        try {
          localStorage.setItem(KEY, JSON.stringify(lists));
        } catch {
        }
      }
      return l.length ? l : (lists[accountId] ?? []);
    })
    .catch(() => lists[accountId] ?? [])
    .finally(() => inflight.delete(accountId));
  inflight.set(accountId, p);
  return p;
}

export const modelsNow = (accountId: string): string[] | undefined => lists[accountId];

export const offers = (accountId: string, model: string): boolean => accountById(accountId)?.model === model || !!modelsNow(accountId)?.includes(model);

export async function modelsOf(accountId: string): Promise<string[]> {
  const have = lists[accountId];
  if (have?.length) {
    void refreshModels(accountId);
    return have;
  }
  return refreshModels(accountId);
}

export function warmModels() {
  for (const a of state.accounts) {
    if (!a.providers.length) continue;
    const have = lists[a.id];
    if (have?.length) fillModel(a.id, have);
    void refreshModels(a.id);
  }
}

type Parsed = { m: string; provider: string; family: string; version: number[]; dated: boolean };
function parse(m: string): Parsed {
  const [provider, ...rest] = m.split("/");
  const id = rest.join("/") || provider;
  const dated = /-\d{8}$|-\d{4}-\d{2}-\d{2}$|-latest$|-preview(-\d+)?$/.test(id);
  const base = id.replace(/-\d{8}$|-\d{4}-\d{2}-\d{2}$/, "");
  const version = (base.match(/\d+/g) ?? []).map(Number);
  const family = base.replace(/[-.]?\d+(?=[-.]|$)/g, "").replace(/--+/g, "-").replace(/^-|-$/g, "") || base;
  return { m, provider, family, version, dated };
}
const newer = (a: number[], b: number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (b[i] ?? 0) - (a[i] ?? 0);
  return 0;
};

function uses(): Map<string, number> {
  const n = new Map<string, number>();
  for (const t of state.tasks) if (t.model) n.set(t.model, (n.get(t.model) ?? 0) + 1);
  for (const a of state.accounts) if (a.model) n.set(a.model, (n.get(a.model) ?? 0) + 2);
  return n;
}

const small = (p: Parsed) => (/haiku|mini|nano|lite|flash|luna/.test(p.family) ? 1 : 0);

type Ranked = { often: string[]; latest: [provider: string, models: string[]][]; older: string[] };

export function rankModels(list: string[]): Ranked {
  const used = uses();
  const all = list.map(parse);
  const byFam = new Map<string, Parsed[]>();
  for (const p of all) {
    const k = `${p.provider}/${p.family}`;
    byFam.set(k, [...(byFam.get(k) ?? []), p]);
  }
  const latestSet = new Set<string>();
  for (const ps of byFam.values()) {
    const clean = ps.filter((p) => !p.dated);
    const top = (clean.length ? clean : ps).sort((a, b) => newer(a.version, b.version))[0];
    if (top) latestSet.add(top.m);
  }
  const often = [...used.entries()]
    .filter(([m]) => list.includes(m))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([m]) => m);
  const famUse = (p: Parsed) => all.filter((x) => x.provider === p.provider && x.family === p.family).reduce((s, x) => s + (used.get(x.m) ?? 0), 0);
  const providers = [...new Set(all.map((p) => p.provider))];
  const latest = providers
    .map((pv): [string, string[]] => [
      pv,
      all
        .filter((p) => p.provider === pv && latestSet.has(p.m) && !often.includes(p.m))
        .sort((a, b) => famUse(b) - famUse(a) || small(a) - small(b) || newer(a.version, b.version) || a.family.localeCompare(b.family))
        .map((p) => p.m),
    ])
    .filter(([, l]) => l.length);
  const older = all
    .filter((p) => !latestSet.has(p.m) && !often.includes(p.m))
    .sort((a, b) => a.provider.localeCompare(b.provider) || a.family.localeCompare(b.family) || newer(a.version, b.version))
    .map((p) => p.m);
  return { often, latest, older };
}
