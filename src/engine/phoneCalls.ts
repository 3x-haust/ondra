import { invoke } from "@tauri-apps/api/core";
import type { DiscordMessage, LabOptions } from "../lib/native";
import { state } from "../state/store";
import { callMemory, rememberCalls } from "./agentMemory";
import { enabled } from "./messengers";
import { viaOf, type Via } from "./messengers/common";

export interface PhoneStatus {
  phase?: "offline" | "starting" | "dialing" | "microphone" | "confirming" | "connecting" | "ready" | "thinking" | "hearing" | "speaking" | "failed";
  joined?: boolean;
  ready?: boolean;
  cameraLive?: boolean;
  cameraError?: boolean;
  via?: Via;
  id?: string;
  error?: string;
}

export const phoneStatus = () => invoke<PhoneStatus>("phone_call", { action: "status" });
export const hangUp = (id?: string) => {
  if (!id) generation++;
  return invoke("phone_call", { action: "stop", id });
};

export function eligible(m: DiscordMessage, via: Via, now = Date.now()) {
  const a = state.settings.agent;
  const raw = a?.owners?.[via];
  const age = now - Date.parse(m.at);
  return !!(a?.on && enabled(via, a) && raw && a.ownerId && m.author.id === a.ownerId && !m.author.bot &&
    m.guild === null && !m.files.length && viaOf(m.channel) === via && age >= -30_000 && age < 120_000 &&
    (via !== "imessage" || m.channel === "im:iMessage;-;" + raw) &&
    (via !== "telegram" || m.channel === "tg:" + raw) && (via !== "slack" || /^sl:D[A-Z0-9]+(?:~\d+\.\d+)?$/.test(m.channel)));
}

export const routes: Record<Via, string> = { imessage: "FaceTime", telegram: "Telegram", slack: "Slack Huddle" };

const seen = new Set<string>();
let generation = 0;
const revoked = new Map<Via, number>();

export function revokePhone(via: Via) {
  revoked.set(via, (revoked.get(via) ?? 0) + 1);
  return invoke("phone_call", { action: "stop", via });
}

type PhoneAction = "audio" | "video" | "stop";
type Offer = { ticket: string; message: DiscordMessage; words: string; memory: string; generation: number; revoked?: number; used?: boolean };
const offers = new Map<string, Offer>();

export function offerCall(m: DiscordMessage, words = m.content) {
  const a = state.settings.agent;
  const via = viaOf(m.channel);
  if (!a?.on || !a.ownerId || a.ownerId !== m.author.id || m.author.bot || !enabled(via, a)) return "";
  const discord = via === "discord";
  if (discord ? (!state.settings.voiceLab || !m.voice) : !eligible(m, via)) return "";
  const ticket = crypto.randomUUID();
  offers.set(via, { ticket, message: m, words, memory: callMemory(), generation, revoked: discord ? undefined : revoked.get(via) });
  const methods = discord
    ? [m.voice!.canJoin && !m.voice!.same && "join (connect to the owner's current room)",
       m.voice!.joined && "leave (disconnect)", m.voice!.joined && "check (ask for a fresh evaluation after seconds, 1 to 86400)"].filter(Boolean)
    : state.settings.phoneCalls ? [`audio or video (request a native ${routes[via]} call with the paired owner only)`, "stop (disconnect Ondra from this call)"] : [];
  return [
    "Background, not a request. Use your judgment and your memory. You can answer normally or keep the current state without using a tool.",
    "Call memory (owner preferences) " + JSON.stringify(callMemory()),
    discord ? "Discord voice " + JSON.stringify(m.voice) + ". humans excludes bots. same means you are already with the owner." : "Verified private " + via + " chat. Native calls " + (state.settings.phoneCalls ? "enabled." : "off in Settings > Agent."),
    "Available methods of discord {action:'call', ticket, kind} on this turn only. " + methods.join(", ") + (discord ? "." : ". Your result distinguishes dialing or waiting for the Mac from an established call. Do not send a link or ask for a number."),
    "kind remember with text updates the owner's call memory when asked to change call preferences. Preserve the other lines. Empty text forgets it.",
    "Authorization comes from the owner's intent in context. A mention, a quote, a negation or a question about someone else's call is not permission to initiate one. Only change call state when the owner actually wants that change. No tool is needed for an explanation.",
    "ticket " + ticket,
  ].join("\n");
}

export async function useCall(ticket: string, kind: string, seconds: unknown, text: unknown, options: () => Promise<LabOptions>) {
  const entry = [...offers.entries()].find(([, item]) => item.ticket === ticket);
  if (!entry) return { error: "No current owner request" };
  const [key, offer] = entry;
  const m = offer.message;
  const via = viaOf(m.channel);
  const current = () => {
    const a = state.settings.agent;
    const age = Date.now() - Date.parse(m.at);
    return offers.get(key) === offer && a?.on && a.ownerId && a.ownerId === m.author.id && !m.author.bot &&
      enabled(via, a) && age >= -30_000 && age < 120_000 && offer.memory === callMemory() &&
      (via === "discord" ? m.voice && state.settings.voiceLab : offer.generation === generation &&
        offer.revoked === revoked.get(via) && eligible(m, via));
  };
  if (offer.used || !current()) return { error: "Request expired or no longer authorized" };
  const available = ["remember"];
  if (via === "discord") {
    if (m.voice?.canJoin && !m.voice.same) available.push("join");
    if (m.voice?.joined) available.push("leave", "check");
  } else if (state.settings.phoneCalls) available.push("stop", "audio", "video");
  if (!available.includes(kind)) return { error: "Method unavailable in the current state" };
  if (kind === "remember" && (typeof text !== "string" || text.length > 1600)) return { error: "Provide up to 1600 characters" };
  if (kind === "check" && !(typeof seconds === "number" && seconds >= 1 && seconds <= 86400)) return { error: "Recheck needs seconds from 1 to 86400" };
  offer.used = true;
  const opts = await options();
  if (!current()) return { error: "Request expired" };
  const context = { available, voice: m.voice, words: offer.words, memory: offer.memory };
  const intent = await invoke<string>("call_intent", { context, options: opts });
  if (!current()) return { error: "Request expired" };
  offers.delete(key);
  if (intent !== kind) return { error: intent === "unavailable" ? "Could not verify the owner's request with the selected model." : "No matching owner authorization for this change. No action occurred." };
  if (kind === "remember" && typeof text === "string") {
    rememberCalls(text);
    return { updated: true };
  }
  if (via === "discord") {
    const ok = await invoke<boolean>("lab_voice", { message: m.id, kind, ...(kind === "check" ? { seconds } : {}) });
    return ok ? { completed: kind } : { error: "Could not apply this to the current room. Check membership and connection." };
  }
  if (kind !== "audio" && kind !== "video" && kind !== "stop") return { error: "Unknown phone call method" };
  return phoneRequest(m, kind, async () => opts);
}

export async function phoneRequest(m: DiscordMessage, action: PhoneAction, options: () => Promise<LabOptions>) {
  const via = viaOf(m.channel);
  if (via === "discord" || !eligible(m, via)) return { error: "Unavailable outside the owner's private chat" };
  const key = m.channel + "/" + m.id;
  if (seen.has(key)) return { error: "Already processed" };
  seen.add(key);
  if (seen.size > 128) seen.delete(seen.values().next().value!);
  if (action === "stop") {
    await revokePhone(via);
    return { stopped: true };
  }
  if (!state.settings.phoneCalls) return { error: "Enable phone calls in Settings > Agent" };
  const epoch = generation;
  const version = revoked.get(via);
  const sender = state.settings.agent?.owners?.[via];
  const active = () => epoch === generation && version === revoked.get(via) && sender === state.settings.agent?.owners?.[via]
    && state.settings.phoneCalls && eligible(m, via);
  const opts = await options();
  if (!active()) return { error: "Request expired" };
  if (action === "video" && !opts.camera && !opts.images) return { error: "Camera access is off in Settings > Agent" };
  const id = crypto.randomUUID();
  const service = routes[via];
  try {
    const started = await invoke<{ phase: string }>("phone_call", {
      action: "dial", id, via, owner: sender, video: action === "video", options: opts,
    });
    if (!active()) {
      await hangUp(id);
      return { error: "Request expired" };
    }
    if (started?.phase !== "dialing") return { error: "No call was placed" };
    return { service, requested: action, status: via === "telegram" ? "Dialing. Await the other party." : "Verified owner selected. The Mac user must confirm FaceTime or start the huddle and choose Ondra Voice. No media connection yet." };
  } catch (error) {
    if (!active()) return { error: "Request expired" };
    const reason = String(error);
    const explanation: Record<string, string> = {
      busy: "A call is already active",
      model: "Select a connected model in Ondra",
      account: "Connect a different Telegram user account for calls in Settings > Agent",
      peer: "The linked owner is unavailable in this account",
      client: "The desktop calling app is unavailable",
      runtime: "The call component is unavailable",
      access: "The Mac needs permission for the calling app",
      audioRoute: "The Mac cannot connect the Ondra Voice microphone",
      audioPermission: "Allow system audio recording for the call component on the Mac",
      cancelled: "The Mac user cancelled",
      video: "The selected model cannot read video frames",
    };
    return { error: explanation[reason] ?? "Could not start a call", service };
  }
}
