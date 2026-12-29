import { createStore } from "solid-js/store";
import { accountEmail, accountLimits, accountRenew, hubLimits, type HubAccount, type Limit } from "../lib/native";
import { state, updateAccount } from "./store";
import { t } from "../i18n";
import { recordLimits } from "./usageTrail";

const [limits, setLimits] = createStore<Record<string, Limit[]>>({});
const asked = new Map<string, number>();

export { limits };

interface Pool { rows: HubAccount[]; err: string }
const [pools, setPools] = createStore<Record<string, Pool>>({});
export const poolOf = (accountId: string): Pool | undefined => pools[accountId];
const still = (l: Limit, at: number): Limit => (l.resetsAt && l.resetsAt <= at ? { ...l, used: 0, resetsAt: undefined } : l);
export function pooled(accountId: string, service: string, at = Date.now()): Limit[] {
  const all = (pools[accountId]?.rows ?? []).filter((r) => r.service === service).flatMap((r) => r.limits.map((l) => still(l, at)));
  return [...new Set(all.map((l) => l.window))].map((window) => {
    const same = all.filter((l) => l.window === window);
    const next = same.flatMap((l) => (l.resetsAt ? [l.resetsAt] : []));
    return { provider: same[0].provider, window, used: same.reduce((n, l) => n + l.used, 0) / same.length, ...(next.length ? { resetsAt: Math.min(...next) } : {}) };
  });
}
async function refreshPool(accountId: string, provider: string) {
  try {
    setPools(accountId, { rows: await hubLimits(accountId, provider), err: "" });
  } catch (e) {
    setPools(accountId, { rows: pools[accountId]?.rows ?? [], err: String(e instanceof Error ? e.message : e) });
  }
}

export const usageOf = (accountId: string, at = Date.now()): Limit[] =>
  (limits[accountId] ?? []).filter((l) => l.window > 0).map((l) => still(l, at));

export const creditsOf = (accountId: string): string | undefined => (limits[accountId] ?? []).find((l) => l.window === 0 && l.credits)?.credits;

let watching = false;
export async function refreshAllLimits(accountIds: string[]) {
  await Promise.all(accountIds.map((id) => refreshLimits(id, true)));
}

export function watchLimits(accountIds: () => string[]) {
  if (watching) return;
  watching = true;
  const all = (force: boolean) => {
    for (const id of accountIds()) void refreshLimits(id, force);
  };
  setInterval(() => all(true), 2 * 60_000);
  window.addEventListener("focus", () => all(false));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) all(false);
  });
}

export async function refreshLimits(accountId: string, force = false) {
  const last = asked.get(accountId) ?? 0;
  if (!force && Date.now() - last < 60_000) return;
  asked.set(accountId, Date.now());
  const conn = state.accounts.find((x) => x.id === accountId)?.connection;
  if (conn) return conn.pool ? refreshPool(accountId, conn.provider) : undefined;
  try {
    const renew = await accountRenew(accountId).catch(() => "failed" as const);
    const a = state.accounts.find((x) => x.id === accountId);
    if (a && renew === "signedOut" && !a.signedOut) updateAccount(accountId, (x) => (x.signedOut = Date.now()));
    if (a && renew === "fresh" && a.signedOut) updateAccount(accountId, (x) => (x.signedOut = undefined));
    const l = await accountLimits(accountId);
    if (l.length) {
      setLimits(accountId, l);
      recordLimits(accountId, l);
    }
  } catch {
  }
}

export function windowLabel(min: number) {
  if (min <= 300) return t("5시간");
  if (min >= 10_000 && min <= 10_100) return t("주간");
  if (min >= 1440) return t("{n}일", { n: Math.round(min / 1440) });
  return t("{n}시간", { n: Math.round(min / 60) });
}

export function elapsedOf(l: Pick<Limit, "window" | "resetsAt">, at = Date.now()): number | undefined {
  if (!l.resetsAt || l.window <= 0) return undefined;
  const len = l.window * 60_000;
  return Math.max(0, Math.min(1, (len - (l.resetsAt - at)) / len));
}

export type Pace = "ahead" | "on" | "under";
export function paceOf(l: Pick<Limit, "window" | "resetsAt" | "used">, at = Date.now()): Pace | undefined {
  const e = elapsedOf(l, at);
  if (e === undefined) return undefined;
  const gap = l.used - e * 100;
  return gap > 5 ? "ahead" : gap < -5 ? "under" : "on";
}

export function resetIn(ms: number) {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return t("{m}분", { m });
  const h = Math.round(m / 60);
  return h < 48 ? t("{n}시간", { n: h }) : t("{n}일", { n: Math.round(h / 24) });
}

export const snapshot = (accountId: string) => (limits[accountId] ?? []).filter((l) => l.window > 0).map((l) => ({ window: l.window, used: Math.round(l.used) }));

export const [emails, setEmails] = createStore<Record<string, string>>({});
const askedEmail = new Set<string>();
export async function loadEmail(accountId: string) {
  if (askedEmail.has(accountId)) return;
  askedEmail.add(accountId);
  const e = await accountEmail(accountId);
  if (e) setEmails(accountId, e);
}
