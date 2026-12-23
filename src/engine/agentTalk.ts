import { autoOf } from "../state/autoPick";
import type { CaptainMessage, SpaceId } from "../state/types";
import { AGENT_CHAT, ownSpaces, state } from "../state/store";
import { holding } from "./agentHub";
import { onJobEndNote, throwThought } from "./captain";
import { oneShot } from "./aside";
import { chatChannel, chatMessage, setFarAccount } from "./agentFarAccount";

const endNotes = new Map<string, string>();

const str = (v: unknown, most = 200_000) => (typeof v === "string" ? v.slice(0, most) : undefined);
const ownSpace = (v: unknown): SpaceId => {
  const space = typeof v === "string" ? ownSpaces().find((s) => s.id === v)?.id : undefined;
  if (!space) throw new Error("그 워크스페이스는 쓸 수 없어요");
  return space;
};

export function discordOf(v: unknown): CaptainMessage["discord"] | undefined {
  const d = (v ?? {}) as Record<string, unknown>;
  const channel = chatChannel(d.channel);
  if (!channel) return undefined;
  const also = Array.isArray(d.also) ? d.also.map(chatMessage).filter((x): x is string => !!x).slice(0, 50) : [];
  const interaction = str(d.interaction, 200);
  return { channel, message: chatMessage(d.message) ?? "", ...(also.length ? { also } : {}), ...(interaction ? { interaction } : {}) };
}

export function agentSay(o: unknown): string {
  const a = (o ?? {}) as Record<string, unknown>;
  if (typeof a.by === "number" && Date.now() > a.by) throw new Error("too late");
  const space = ownSpace(a.space);
  const text = str(a.text);
  if (!text?.trim() || (a.project !== undefined && a.project !== AGENT_CHAT)) throw new Error("bad request");
  const discord = discordOf(a.discord);
  const endNote = str(a.endNote, 60_000);
  if (discord && endNote) endNotes.set(discord.channel, endNote);
  const account = str(a.account, 64);
  if (discord) setFarAccount(discord.channel, account && (autoOf(account) || state.accounts.some((x) => x.id === account && x.space === space)) ? account : undefined);
  const id = (x: unknown) => (typeof x === "string" && /^[\w-]{1,64}$/.test(x) && !state.captain.some((m) => m.id === x) ? x : undefined);
  return throwThought(text, space, { project: AGENT_CHAT, note: str(a.note), discord, ids: { me: id(a.me), reply: id(a.reply) } });
}

export async function agentOneShot(o: unknown): Promise<string> {
  const a = (o ?? {}) as Record<string, unknown>;
  const space = ownSpace(a.space);
  const prompt = str(a.prompt);
  if (!prompt?.trim()) throw new Error("bad request");
  return oneShot(space, "~", prompt);
}

onJobEndNote((t) => (!holding() && t.agent?.channel ? endNotes.get(t.agent.channel) : undefined));
