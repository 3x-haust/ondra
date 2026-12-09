import { accountById, updateAccount } from "../state/store";
import { bestModel, idOf, modelsOf } from "./modelList";

export function effortFor(accountId: string, model?: string): string | undefined {
  const a = accountById(accountId);
  if (!a) return undefined;
  const m = model || a.model;
  return (m && a.efforts?.[m]) || a.effort || undefined;
}
export function setModelEffort(x: { model: string; effort?: string; efforts?: Record<string, string> }, model: string, effort: string) {
  if (model) x.model = model;
  const m = model || x.model;
  if (m && effort) x.efforts = { ...(x.efforts ?? {}), [m]: effort };
}

export function modelFor(accountId: string): string | undefined {
  const a = accountById(accountId);
  return a?.model || undefined;
}

export async function nextModel(accountId: string, failed: string | undefined): Promise<string | null> {
  const a = accountById(accountId);
  if (!a) return null;
  const bad = new Set(a.badModels.map(idOf));
  if (failed) bad.add(idOf(failed));
  if (a.model) bad.add(idOf(a.model));
  const pick = bestModel(accountId, await modelsOf(accountId), bad);
  updateAccount(accountId, (x) => {
    x.badModels = [...bad];
    x.model = pick ?? "";
  });
  return pick;
}

export const failedModelIn = (message: string) => message.match(/'([^']+)' model/i)?.[1];
