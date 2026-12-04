import { onEvent, setChatRoute, setOwnerDmRoute, slackApi, slackTokenHas, telegramTokenHas, type ChatRoute, type DiscordEvent, type IMessageRow } from "../../lib/native";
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

export async function ready(via: Via): Promise<boolean> {
  const a = agent();
  if (via === "imessage") return a?.messengers?.imessage === true && onMac();
  if (a?.messengers?.[via] === false) return false;
  if (via === "telegram") return telegramTokenHas().catch(() => false);
  const has = await slackTokenHas().catch(() => ({ bot: false, app: false }));
  return has.bot && has.app;
}

export const anyReady = async () => (await Promise.all(VIAS.map((v) => ready(v)))).some(Boolean);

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
  telegram.recent.clear();
  slack.recent.clear();
  slackDm.clear();
  await Promise.all(VIAS.map((via) => stopOne(via)));
}

export { appOf, buttonsIn, claimCode, claimOpen, APP, SELF, VIAS, viaOf, type Via } from "./common";
