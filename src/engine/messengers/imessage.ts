import { imessageChats, imessageHistory, imessageSaveFile, imessageSend, imessageSendFile, imessageStart, imessageStop, type ChatRoute, type DiscordChannel, type DiscordMessage, type IMessageRow } from "../../lib/native";
import { seeChannels, seePeople, seeServers } from "../discordPeople";
import { agent, apiPath, bot, cannot, componentsOf, contentOf, give, numbered, personId, plain, rawPerson, tryClaim } from "./common";

const PREFIX = "im:";
const rows = new Map<string, number>();
const chats = new Map<string, { title: string; group: boolean }>();
const dms = new Map<string, string>();
let sent = 0;

export const channelId = (chat: string) => `${PREFIX}${chat}`;
const chatOf = (channel: string) => channel.slice(PREFIX.length);

function whoTag(id: string): string | undefined {
  const raw = rawPerson("imessage", id);
  return raw;
}
const say = (text: string) => plain(text, whoTag, (id) => chats.get(chatOf(id))?.title || undefined);

export function shaped(r: IMessageRow): DiscordMessage {
  const channel = channelId(r.chat);
  rows.set(r.guid, r.row);
  const handle = r.handle ?? "";
  return {
    id: r.guid,
    channel,
    guild: r.group ? channel : null,
    author: r.mine ? { id: bot(), name: agent()?.name ?? "", bot: true } : { id: personId("imessage", handle), name: handle, bot: false },
    content: r.text,
    mentions: [],
    reply_to: null,
    reply_msg: r.reply ?? null,
    files: r.files.map((f) => `im-file:${f}`),
    at: new Date(r.at).toISOString(),
  };
}

function see(r: IMessageRow, m: DiscordMessage) {
  const title = r.title || (r.group ? "group" : (r.ident ?? ""));
  chats.set(r.chat, { title, group: r.group });
  if (!r.group && r.handle) dms.set(r.handle, r.chat);
  if (!r.group) return;
  seeServers([{ id: m.channel, name: title }]);
  seeChannels([{ id: m.channel, name: title, kind: "text" }], m.channel);
}

export function onRow(r: IMessageRow) {
  if (r.reaction) return;
  const m = shaped(r);
  see(r, m);
  if (r.mine) return;
  seePeople([m]);
  if (!r.group && r.handle && tryClaim("imessage", r.handle, m.content)) {
    void send(m.channel, "주인으로 등록했어요. 이제 여기서 일을 시킬 수 있어요");
    return;
  }
  if (!m.content.trim() && !m.files.length) return;
  give({ kind: "message", message: m });
}

async function send(channel: string, text: string, components?: unknown): Promise<string[]> {
  const body = [say(text), numbered(components)].filter(Boolean).join("\n");
  if (!body.trim()) return [];
  await imessageSend(chatOf(channel), body);
  return [`im-out:${++sent}`];
}

async function api(method: string, path: string, body?: unknown, files?: string[]): Promise<any> {
  const p = apiPath(method, path, body);
  switch (p.op) {
    case "dm": {
      const raw = rawPerson("imessage", p.to);
      return raw ? { id: channelId(dms.get(raw) ?? `iMessage;-;${raw}`) } : cannot("imessage", "그 사람과 대화를 열 수 없어요");
    }
    case "post": {
      for (const f of files ?? []) await imessageSendFile(chatOf(p.channel), f);
      const ids = await send(p.channel, contentOf(body), componentsOf(body));
      return { id: ids[0] };
    }
    case "edit":
    case "pin":
    case "unpin":
    case "room":
      return {};
    case "recent":
      return [];
    case "delete":
      return cannot("imessage", "보낸 말을 지울 수 없어요");
    case "thread":
      return cannot("imessage", "스레드가 없어요");
    default:
      return cannot("imessage", `이건 할 수 없어요 (${method} ${path.split("?")[0]})`);
  }
}

export const route: ChatRoute = {
  send: (channel, text) => send(channel, text),
  sendFile: async (channel, path, text) => {
    await imessageSendFile(chatOf(channel), path);
    return text ? send(channel, text) : [];
  },
  sendFiles: async (channel, paths, text) => {
    for (const p of paths) await imessageSendFile(chatOf(channel), p);
    return text ? send(channel, text) : [];
  },
  react: async () => {},
  unreact: async () => {},
  remove: () => cannot("imessage", "보낸 말을 지울 수 없어요"),
  typing: async () => {},
  history: async (channel, before, limit) => {
    const list = await imessageHistory(chatOf(channel), before ? rows.get(before) : undefined, limit);
    return list.filter((r) => !r.reaction).map(shaped);
  },
  api,
  reply: async () => ({ id: "" }),
  saveFile: (url) => imessageSaveFile(url.slice("im-file:".length)),
  servers: async () => (await imessageChats()).filter((c) => c.group).map((c) => ({ id: channelId(c.chat), name: c.title || c.ident || "group" })),
  channels: async (guild): Promise<DiscordChannel[]> => [{ id: guild, name: chats.get(chatOf(guild))?.title || "group", kind: "text" }],
  channelCreate: () => cannot("imessage", "채팅방을 만들 수 없어요"),
  channelDelete: () => cannot("imessage", "채팅방을 지울 수 없어요"),
};

export const dmChannel = (raw: string) => channelId(dms.get(raw) ?? `iMessage;-;${raw}`);

export const start = imessageStart;
export const stop = imessageStop;
