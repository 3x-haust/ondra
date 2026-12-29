import { freshAgent } from "../../lib/freshAgent";
import { discordTokenHas, onEvent, setChatRoute, setOwnerDmRoute, slackApi, slackTokenHas, slackTokenSet, telegramTokenHas, telegramTokenSet, type ChatRoute, type DiscordEvent, type IMessageRow } from "../../lib/native";
import { setState, state } from "../../state/store";
import type { Messenger } from "../../state/types";
import { logError, logInfo } from "../../lib/log";
import { agent, PREFIX, setDeliver, VIAS, type Via } from "./common";
import * as telegram from "./telegram";
import * as slack from "./slack";
import * as imessage from "./imessage";

export type MessengerStatus = { state: "off" | "connecting" | "on" | "stopped"; why?: string; name?: string };

const ways: Record<Via, { route: ChatRoute; start: () => Promise<void>; stop: () => Promise<void> | void }> = {
  telegram: { route: telegram.route, start: telegram.start, stop: telegram.stop },
  slack: { route: slack.route, start: slack.start, stop: slack.stop },
  imessage: { route: imessage.route, start: imessage.start, stop: imessage.stop },
};

const statuses: Record<Via, MessengerStatus> = { telegram: { state: "off" }, slack: { state: "off" }, imessage: { state: "off" } };
const watchers = new Set<(via: Via, s: MessengerStatus) => void>();
function setStatus(via: Via, s: MessengerStatus) {
  statuses[via] = s;
  for (const fn of watchers) fn(via, s);
}
export const messengerStatus = (via: Via) => statuses[via];
export const anyMessengerOn = () => VIAS.some((v) => statuses[v].state === "on");
export function onMessengerStatus(fn: (via: Via, s: MessengerStatus) => void): () => void {
  watchers.add(fn);
  for (const v of VIAS) fn(v, statuses[v]);
  return () => watchers.delete(fn);
}

export const onMac = () => typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);

export const enabled = (via: Messenger, a = agent()) => a?.messengers?.[via] ?? via !== "imessage";

export async function available(via: Messenger): Promise<boolean> {
  if (via === "imessage") return onMac();
  if (via === "discord") return discordTokenHas().catch(() => false);
  if (via === "telegram") return telegramTokenHas().catch(() => false);
  const has = await slackTokenHas().catch(() => ({ bot: false, app: false }));
  return has.bot && has.app;
}

export const ready = async (via: Messenger) => enabled(via) && await available(via);

export const ALL_MESSENGERS: Messenger[] = ["discord", ...VIAS];
export const anyReady = async () => (await Promise.all(ALL_MESSENGERS.map((v) => ready(v)))).some(Boolean);

const slackDm = new Map<string, string>();
function ownerDm(to?: string): string | undefined {
  const a = agent();
  const via = a?.dmOn;
  if (!to || to !== a?.ownerId) return undefined;
  if (!via || via === "discord" || statuses[via].state !== "on") return undefined;
  const raw = a?.owners?.[via];
  if (!raw) return undefined;
  if (via === "telegram") return telegram.channelId(raw);
  if (via === "slack") return slackDm.get(raw);
  return imessage.dmChannel(raw);
}

export async function ownerDms(): Promise<{ via: Via; id: string }[]> {
  const out: { via: Via; id: string }[] = [];
  for (const via of VIAS) {
    const raw = agent()?.owners?.[via];
    if (!raw || statuses[via].state !== "on") continue;
    if (via === "slack") await openSlackDm();
    const id = via === "telegram" ? telegram.channelId(raw) : via === "slack" ? slackDm.get(raw) : imessage.dmChannel(raw);
    if (id) out.push({ via, id });
  }
  return out;
}

async function openSlackDm() {
  const raw = agent()?.owners?.slack;
  if (!raw || slackDm.has(raw)) return;
  const got = await slackApi("conversations.open", { users: raw }).catch(() => undefined);
  if (got?.channel?.id) slackDm.set(raw, slack.channelId(got.channel.id));
}

type Raw = { via: Via; kind: string; why?: string; [k: string]: unknown };

function onRaw(ev: Raw) {
  const via = ev.via;
  if (!ways[via]) return;
  if (ev.kind === "stopped") {
    setChatRoute(PREFIX[via], undefined);
    return setStatus(via, { state: "stopped", why: ev.why });
  }
  if (ev.kind === "trouble") {
    logError("agent", `${via}: ${ev.why}`);
    return setStatus(via, { state: via === "imessage" ? "stopped" : "connecting", why: ev.why });
  }
  if (ev.kind === "reconnecting") return setStatus(via, { ...statuses[via], state: "connecting" });
  if (ev.kind === "ready") {
    if (via === "telegram") telegram.setMe({ id: Number(ev.id), name: String(ev.name ?? ""), username: ev.username ? String(ev.username) : undefined });
    if (via === "slack") {
      slack.setMe({ user: String(ev.id ?? ""), bot: ev.bot ? String(ev.bot) : undefined, team: String(ev.team ?? ""), teamId: String(ev.team_id ?? "") });
      void openSlackDm();
    }
    const name = via === "telegram" && ev.username ? `@${ev.username}` : via === "slack" ? String(ev.team ?? "") : undefined;
    logInfo("agent", `${via} connected${name ? ` as ${name}` : ""}`);
    return setStatus(via, { state: "on", name });
  }
  try {
    if (via === "telegram" && ev.kind === "update") telegram.onUpdate(ev.update as Parameters<typeof telegram.onUpdate>[0]);
    if (via === "slack" && ev.kind === "event") slack.onEvent(String(ev.type), ev.payload as Parameters<typeof slack.onEvent>[1]);
    if (via === "imessage" && ev.kind === "message") imessage.onRow(ev.message as IMessageRow);
  } catch (e) {
    logError("agent", `${via}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

let unlisten: (() => void) | undefined;

export async function startMessengers(deliver: (ev: DiscordEvent) => void): Promise<void> {
  setDeliver(deliver);
  setOwnerDmRoute(ownerDm);
  unlisten ??= await onEvent<Raw>("messenger", onRaw);
  await Promise.all(VIAS.map((via) => startOne(via)));
}

export async function startOne(via: Via): Promise<void> {
  if (!(await ready(via))) return stopOne(via);
  if (via === "telegram") await telegram.restore();
  setChatRoute(PREFIX[via], ways[via].route);
  if (statuses[via].state === "on") return;
  setStatus(via, { state: "connecting" });
  await ways[via].start().catch((e) => setStatus(via, { state: "stopped", why: e instanceof Error ? e.message : String(e) }));
}

export async function stopOne(via: Via): Promise<void> {
  setChatRoute(PREFIX[via], undefined);
  await Promise.resolve(ways[via].stop()).catch(() => {});
  setStatus(via, { state: "off" });
}

export async function stopMessengers(): Promise<void> {
  unlisten?.();
  unlisten = undefined;
  setOwnerDmRoute(undefined);
  setDeliver(undefined);
  await telegram.forget();
  slack.recent.clear();
  slackDm.clear();
  await Promise.all(VIAS.map((via) => stopOne(via)));
}

export { appOf, buttonsIn, claimCode, claimOpen, APP, SELF, VIAS, viaOf, type Via } from "./common";

export type TokenSlot = "telegram" | "slackBot" | "slackApp";
export type MessengersPage = {
  status: Record<Messenger, MessengerStatus>;
  tokens: Record<TokenSlot | "discord", boolean>;
  mac: boolean;
};

export function configured(page: MessengersPage | undefined, via: Messenger) {
  if (!page) return false;
  if (via === "imessage") return page.mac;
  if (via === "slack") return page.tokens.slackBot && page.tokens.slackApp;
  return !!page.tokens[via];
}

export const canRun = (page: MessengersPage | undefined, a = agent()) =>
  ALL_MESSENGERS.some((v) => configured(page, v) && enabled(v, a));

export async function messengersPage(discord: () => MessengerStatus): Promise<MessengersPage> {
  const [dc, tg, sl] = await Promise.all([available("discord"), available("telegram"), slackTokenHas().catch(() => ({ bot: false, app: false }))]);
  return { status: { discord: discord(), ...statuses }, tokens: { discord: dc, telegram: tg, slackBot: sl.bot, slackApp: sl.app }, mac: onMac() };
}

const slotVia: Record<TokenSlot, Via> = { telegram: "telegram", slackBot: "slack", slackApp: "slack" };

async function revokeCall(via: Via) {
  if (!state.settings.phoneCalls) return;
  try {
    await (await import("../phoneCalls")).revokePhone(via);
  } catch {
    logError("agent", "Could not end the phone call");
  }
}

async function restart(via: Via) {
  await revokeCall(via);
  if (agent()?.on && agent()?.messengers?.[via] !== false) await stopOne(via).then(() => startOne(via));
}

export async function setMessengerToken(slot: TokenSlot, value: string): Promise<void> {
  const v = value.trim();
  if (slot === "telegram") await telegramTokenSet(v);
  else await slackTokenSet(slot === "slackBot" ? "bot" : "app", v);
  await restart(slotVia[slot]);
}

export async function setMessengerOn(via: Messenger, on: boolean): Promise<void> {
  if (on && !(await available(via))) throw new Error("bad request");
  const a = agent() ?? freshAgent();
  setState("settings", "agent", { ...a, messengers: { ...a.messengers, [via]: on }, v: 2 });
  if (!agent()?.on) return;
  if (!on && via !== "discord") await revokeCall(via);
  if (!on && !(await anyReady())) {
    const { setAgent, stopAgent } = await import("../discord");
    setAgent({ on: false });
    return stopAgent();
  }
  if (via === "discord") return (await import("../discord")).syncDiscord();
  await (on ? startOne(via) : stopOne(via));
}

export function unlinkOwner(via: Via) {
  const a = agent();
  if (!a?.owners?.[via]) return;
  const owners = { ...a.owners };
  delete owners[via];
  void revokeCall(via);
  const ownerId = a.ownerId === `${PREFIX[via]}:${a.owners[via]}` ? undefined : a.ownerId;
  setState("settings", "agent", { ...a, owners, ownerId, ...(a.dmOn === via ? { dmOn: undefined } : {}), v: 2 });
}

export function setDmOn(v: string) {
  const a = agent();
  if (!a) return;
  const ok = v === "discord" || (VIAS as string[]).includes(v);
  if (!ok) throw new Error("bad request");
  setState("settings", "agent", { ...a, dmOn: v as Messenger, v: 2 });
}
