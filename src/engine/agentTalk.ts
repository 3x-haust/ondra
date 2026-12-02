// The Discord agent's talk for a channel whose place is a workspace of this device, while another
// device holds the bot (engine/agentPlaces.ts talkHost): that device passes the user's words on with
// what main is told (agentSay), asks its small questions here (agentOneShot), and posts what this
// device's main says. Main runs here on this device's accounts; its discord tool goes to the device
// that holds the bot (discordHands.ts).
import type { CaptainMessage, SpaceId } from "../state/types";
import { AGENT_CHAT, ownSpaces, state } from "../state/store";
import { holding } from "./agentHub";
import { onJobEndNote, throwThought } from "./captain";
import { oneShot } from "./aside";

/** per Discord channel: how main's line about a job's end is written there, as the holding device last said */
const endNotes = new Map<string, string>();

const str = (v: unknown, most = 200_000) => (typeof v === "string" ? v.slice(0, most) : undefined);
const snowflake = (v: unknown) => (typeof v === "string" && /^\d{5,25}$/.test(v) ? v : undefined);
const ownSpace = (v: unknown): SpaceId => {
  const space = typeof v === "string" ? ownSpaces().find((s) => s.id === v)?.id : undefined;
  if (!space) throw new Error("그 워크스페이스는 쓸 수 없어요");
  return space;
};

/** where on Discord the words came from, as far as it checks out */
export function discordOf(v: unknown): CaptainMessage["discord"] | undefined {
  const d = (v ?? {}) as Record<string, unknown>;
  const channel = snowflake(d.channel);
  if (!channel) return undefined;
  const also = Array.isArray(d.also) ? d.also.map(snowflake).filter((x): x is string => !!x).slice(0, 50) : [];
  const interaction = str(d.interaction, 200);
  return { channel, message: snowflake(d.message) ?? "", ...(also.length ? { also } : {}), ...(interaction ? { interaction } : {}) };
}

/** the user's words from Discord for the agent's chat here: the id of the reply the holding device watches */
export function agentSay(o: unknown): string {
  const a = (o ?? {}) as Record<string, unknown>;
  const space = ownSpace(a.space);
  const text = str(a.text);
  if (!text?.trim() || (a.project !== undefined && a.project !== AGENT_CHAT)) throw new Error("bad request");
  const discord = discordOf(a.discord);
  const endNote = str(a.endNote, 20_000);
  if (discord && endNote) endNotes.set(discord.channel, endNote);
  const id = (x: unknown) => (typeof x === "string" && /^[\w-]{1,64}$/.test(x) && !state.captain.some((m) => m.id === x) ? x : undefined);
  return throwThought(text, space, { project: AGENT_CHAT, note: str(a.note), discord, ids: { me: id(a.me), reply: id(a.reply) } });
}

/** a small question of the agent's (its talk with others, reading an answer): asked here, on this device's accounts */
export async function agentOneShot(o: unknown): Promise<string> {
  const a = (o ?? {}) as Record<string, unknown>;
  const space = ownSpace(a.space);
  const prompt = str(a.prompt);
  if (!prompt?.trim()) throw new Error("bad request");
  return oneShot(space, "~", prompt);
}

// a job the agent's chat here started ended: its line goes to Discord written as the holding device said
onJobEndNote((t) => (!holding() && t.agent?.channel ? endNotes.get(t.agent.channel) : undefined));
