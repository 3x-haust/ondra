import type { LabOptions } from "../lib/native";
import { autoOf, isAutoPick } from "../state/autoPick";
import { accountsIn, setState, state } from "../state/store";
import type { Account } from "../state/types";
import { agentHome, placeFor } from "./agentPlaces";
import { presetOf } from "./connections";
import { modelsNow, readModelList } from "./modelList";
import { chooseAccount } from "./tasks";

export interface CallModel {
  id: string;
  account: string;
  model: string;
  name?: string;
  image?: boolean;
  tools?: boolean;
  api: boolean;
}

export function callHome() {
  return agentHome(state.settings.agent ?? { on: false, name: "" }, undefined, false);
}

function connected(a: Account) {
  if (!a.providers.length || a.signedOut || !/^[\w-]+$/.test(a.id)) return false;
  if (!a.connection) return true;
  if (presetOf(a.connection.preset).local) return false;
  try {
    const url = new URL(a.connection.baseUrl);
    const host = url.hostname.replace(/\.$/, "");
    if (url.protocol !== "https:" || url.username || url.password) return false;
    if (host.startsWith("[")) return /^\[[23][a-f0-9]{3}:/.test(host);
    return host.includes(".") && !/\.(local|localhost|internal|lan)$/.test(host) &&
      !/^(0|127|10|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[789]\d|1[01]\d|12[0-7]))\./.test(host);
  } catch {
    return false;
  }
}

export const callAccounts = () => accountsIn(callHome()).filter(connected);
export const callPick = () => state.settings.voiceModels?.[callHome()] || "auto";

function describe(a: Account, model: string): CallModel | undefined {
  if (!/^[\w-]+\/[\w][\w.:+/-]{0,239}$/.test(model) || !a.providers.includes(model.split("/")[0])) return;
  const conn = a.connection;
  const item = conn?.models.find((m) => model === conn.provider + "/" + m.id);
  if (conn && !item) return;
  return {
    id: a.id + ":" + model, account: a.id, model, api: !!conn,
    ...(item && { name: item.name || item.id, image: item.image, tools: item.tools }),
  };
}

const compare = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const version = (model: string) => model.slice(model.indexOf("/") + 1).match(/\d+(?:[.-]\d+)*/)?.[0].replace(/-/g, ".") ?? "";

export function callChoices() {
  return callAccounts().flatMap((a) => {
    const list = a.connection?.models.map((m) => a.connection!.provider + "/" + m.id) ??
      [...(modelsNow(a.id) ?? [])].sort((x, y) => compare.compare(version(y), version(x)) || compare.compare(x, y));
    return [...new Set([a.model, ...list])].map((model) => describe(a, model)).filter((m): m is CallModel => !!m);
  });
}

export async function loadCallChoices() {
  await Promise.all(callAccounts().filter((a) => !a.connection).map((a) => readModelList(a.id)));
}

export function setCallModel(id: string) {
  const space = callHome();
  if (id !== "auto" && !callChoices().some((m) => m.id === id)) throw new Error("Unavailable call model");
  setState("settings", "voiceModels", (old) => ({ ...old, [space]: id }));
}

export function agentCallModel() {
  const a = state.settings.agent;
  const place = a && placeFor(a);
  const pick = place?.kind === "device" ? undefined : place?.account;
  const id = isAutoPick(pick) ? chooseAccount(callHome(), "", autoOf(pick) ? pick : undefined) : pick;
  const account = callAccounts().find((x) => x.id === id);
  return account && describe(account, account.model);
}

export function callModel(): CallModel | undefined {
  const id = callPick();
  if (id === "auto") return agentCallModel();
  const account = callAccounts().find((a) => id.startsWith(a.id + ":"));
  if (!account) return;
  const model = id.slice(account.id.length + 1);
  const list = modelsNow(account.id);
  if (!account.connection && model !== account.model && list?.length && !list.includes(model)) return;
  return describe(account, model);
}

export function callOptions(): LabOptions {
  const m = callModel();
  return {
    images: !!m && state.settings.voiceImages !== false && m.image !== false,
    camera: !!m && state.settings.voiceLiveCamera !== false && m.image !== false,
    computer: !!m && state.settings.voiceComputer !== false && m.tools !== false,
    ...(m && { profile: { account: m.account, model: m.model } }),
  };
}

export function callModelPage(name: (account: Account, short: boolean) => string) {
  const accounts = callAccounts();
  const short = accounts.map((a) => name(a, true));
  const names = accounts.map((a, i) => short.indexOf(short[i]) === short.lastIndexOf(short[i]) ? short[i] : name(a, false));
  return {
    pick: callPick(), model: callModel(), agent: agentCallModel(), choices: callChoices(),
    names: Object.fromEntries(accounts.map((a, i) => {
      const label = names[i];
      return [a.id, names.indexOf(label) !== names.lastIndexOf(label) ? label + " " + (i + 1) : label];
    })),
  };
}

export type CallModelPage = ReturnType<typeof callModelPage>;
