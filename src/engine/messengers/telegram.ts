import { engineInfo, fsRead, fsWrite, modalFor, telegramApi, telegramSaveFile, telegramSendAlbum, telegramSendFile, telegramStart, telegramStop, type ChatRoute, type DiscordChannel, type DiscordMessage } from "../../lib/native";
import { seeChannels, seePeople, seeServers } from "../discordPeople";
import { logInfo, logWarn } from "../../lib/log";
import { agent, apiPath, bot, buttonRows, cannot, componentsOf, contentOf, ephemeral, give, Keys, personId, pieces, plain, rawPerson, Recent, replyOf, tryClaim, type Btn } from "./common";

type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
type TgChat = { id: number; type: string; title?: string; first_name?: string; is_forum?: boolean };
type TgFile = { file_id: string; file_name?: string; file_size?: number };
export type TgMessage = {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  from?: TgUser;
  sender_chat?: TgChat;
  chat: TgChat;
  date: number;
  text?: string;
  caption?: string;
  entities?: { type: string; offset: number; length: number; user?: TgUser }[];
  caption_entities?: { type: string; offset: number; length: number; user?: TgUser }[];
  reply_to_message?: TgMessage;
  photo?: TgFile[];
  document?: TgFile;
  video?: TgFile;
  voice?: TgFile;
  audio?: TgFile;
  animation?: TgFile;
  video_note?: TgFile;
  sticker?: { emoji?: string };
  quote?: { text?: string };
  forum_topic_created?: { name: string };
  forum_topic_edited?: { name?: string };
};
type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };
type TgUpdate = { update_id: number; message?: TgMessage; edited_message?: TgMessage; callback_query?: TgCallback };

export type Me = { id: number; name: string; username?: string };

const PREFIX = "tg:";
const MAX = 4096;
export const recent = new Recent(400);
const keys = new Keys();
const people = new Map<string, { name: string; user?: string }>();
const groups = new Map<string, { name: string; forum: boolean }>();
const topics = new Map<string, string>();
const boards = new Map<string, Btn[][]>();
const texts = new Map<string, string>();
let me: Me | undefined;

export const place = (id: string): { chat: string; topic?: number } => {
  const [chat, topic] = id.slice(PREFIX.length).split("~");
  return { chat, ...(topic ? { topic: Number(topic) } : {}) };
};
export const channelId = (chat: number | string, topic?: number) => `${PREFIX}${chat}${topic ? `~${topic}` : ""}`;
const nameOf = (u?: TgUser) => [u?.first_name, u?.last_name].filter(Boolean).join(" ") || u?.username || "";

function whoTag(id: string): string | undefined {
  const p = people.get(id);
  if (p) return p.user ? `@${p.user}` : p.name;
  const raw = rawPerson("telegram", id);
  return raw ? people.get(`${PREFIX}${raw}`)?.user : undefined;
}
const roomTag = (id: string) => {
  const n = topics.get(id) ?? groups.get(id)?.name;
  return n ? `#${n}` : undefined;
};
const say = (text: string) => plain(text, whoTag, roomTag);

function textWithMentions(text: string, entities: TgMessage["entities"] = []): { text: string; mentions: string[] } {
  const mentions = new Set<string>();
  let out = "";
  let at = 0;
  for (const e of [...entities].sort((x, y) => x.offset - y.offset)) {
    const part = text.slice(e.offset, e.offset + e.length);
    if (e.type === "mention" && me?.username && part.toLowerCase() === `@${me.username.toLowerCase()}`) {
      out += text.slice(at, e.offset) + `<@${bot()}>`;
      mentions.add(bot());
      at = e.offset + e.length;
    } else if (e.type === "text_mention" && e.user) {
      const id = e.user.id === me?.id ? bot() : personId("telegram", String(e.user.id));
      mentions.add(id);
    } else if (e.type === "bot_command" && me?.username && part.toLowerCase().endsWith(`@${me.username.toLowerCase()}`)) {
      out += text.slice(at, e.offset) + part.slice(0, part.lastIndexOf("@"));
      mentions.add(bot());
      at = e.offset + e.length;
    }
  }
  return { text: out + text.slice(at), mentions: [...mentions] };
}

function filesOf(m: TgMessage): string[] {
  const out: string[] = [];
  const big = m.photo?.length ? m.photo[m.photo.length - 1] : undefined;
  if (big) out.push(`tg-file:${big.file_id}:photo.jpg`);
  for (const f of [m.animation ?? m.document, m.video, m.voice, m.audio, m.video_note]) if (f) out.push(`tg-file:${f.file_id}:${f.file_name ?? "file"}`);
  return out;
}

function quotedOf(r: TgMessage, part?: string): NonNullable<DiscordMessage["quoted"]> {
  const own = !!r.from && r.from.id === me?.id;
  const whole = textWithMentions(r.text ?? r.caption ?? r.sticker?.emoji ?? "", r.entities ?? r.caption_entities).text;
  return {
    id: String(r.message_id),
    who: own ? bot() : r.from ? personId("telegram", String(r.from.id)) : channelId(r.sender_chat?.id ?? r.chat.id),
    name: own ? (agent()?.name ?? me?.name ?? "") : r.from ? nameOf(r.from) : (r.sender_chat?.title ?? ""),
    text: part && part !== whole ? `${whole}\n(${part})` : whole,
    files: filesOf(r),
  };
}

export function incoming(m: TgMessage): DiscordMessage {
  const priv = m.chat.type === "private";
  const topic = m.is_topic_message ? m.message_thread_id : undefined;
  const channel = channelId(m.chat.id, topic);
  const from = m.from;
  const mine = !!from && from.id === me?.id;
  const author = mine
    ? { id: bot(), name: agent()?.name ?? me?.name ?? "", bot: true }
    : { id: from ? personId("telegram", String(from.id)) : channelId(m.sender_chat?.id ?? m.chat.id), name: from ? nameOf(from) : (m.sender_chat?.title ?? ""), bot: !!from?.is_bot, ...(from?.username ? { user: from.username } : {}) };
  const said = textWithMentions(m.text ?? m.caption ?? m.sticker?.emoji ?? "", m.entities ?? m.caption_entities);
  const r = m.reply_to_message;
  const realReply = r && !(topic && r.message_id === topic);
  const replyTo = realReply ? (r.from?.id === me?.id ? bot() : r.from ? personId("telegram", String(r.from.id)) : undefined) : undefined;
  return {
    id: String(m.message_id),
    channel,
    guild: priv ? null : channelId(m.chat.id),
    author,
    content: said.text,
    mentions: said.mentions,
    reply_to: replyTo ?? null,
    reply_msg: realReply ? String(r.message_id) : null,
    ...(realReply ? { quoted: quotedOf(r, m.quote?.text) } : {}),
    files: filesOf(m),
    at: new Date(m.date * 1000).toISOString(),
  };
}

function see(m: TgMessage) {
  if (m.from && m.from.id !== me?.id) {
    const id = personId("telegram", String(m.from.id));
    people.set(id, { name: nameOf(m.from), user: m.from.username });
    people.set(`${PREFIX}${m.from.id}`, { name: nameOf(m.from), user: m.from.username });
  }
  if (m.chat.type === "private") return;
  const guild = channelId(m.chat.id);
  const name = m.chat.title ?? "";
  groups.set(guild, { name, forum: !!m.chat.is_forum });
  const topicName = m.forum_topic_created?.name ?? m.forum_topic_edited?.name ?? m.reply_to_message?.forum_topic_created?.name;
  if (m.is_topic_message && m.message_thread_id && topicName) topics.set(channelId(m.chat.id, m.message_thread_id), topicName);
  seeServers([{ id: guild, name }]);
  const here = m.is_topic_message && m.message_thread_id ? channelId(m.chat.id, m.message_thread_id) : guild;
  seeChannels([{ id: here, name: topics.get(here) ?? name, kind: "text" }], guild);
}

export function keyboard(components: unknown): { inline_keyboard: { text: string; callback_data?: string; url?: string }[][] } | undefined {
  const rows = buttonRows(components);
  if (!rows.length) return undefined;
  if (rows.flat().some((b) => b.off)) {
    const chosen = rows.flat().filter((b) => b.on && !b.menu);
    return chosen.length ? { inline_keyboard: [chosen.map((b) => ({ text: `✓ ${b.label}`, callback_data: "-" }))] } : { inline_keyboard: [] };
  }
  return {
    inline_keyboard: rows.flatMap((row) => {
      const menu = row.every((b) => b.menu);
      const out = row.map((b) => (b.url ? { text: b.label, url: b.url } : { text: `${b.menu && b.on ? "● " : ""}${b.label}`.slice(0, 64), callback_data: keys.put(b) }));
      if (!menu || out.length <= 2) return [out];
      const split: (typeof out)[] = [];
      for (let i = 0; i < out.length; i += 2) split.push(out.slice(i, i + 2));
      return split;
    }),
  };
}

function keepMine(channel: string, id: string, content: string, files: string[] = []) {
  recent.add({ id, channel, guild: null, author: { id: bot(), name: agent()?.name ?? "", bot: true }, content, mentions: [], files, at: new Date().toISOString() });
  keep();
}

const leafOf = (path: string) => path.split("/").pop() || path;
function sentFile(channel: string, m: Partial<TgMessage>, path: string, caption = "") {
  if (!m.message_id) return;
  const got = filesOf(m as TgMessage)[0];
  keepMine(channel, String(m.message_id), caption, [got ? `${got.split(":").slice(0, 2).join(":")}:${leafOf(path)}` : leafOf(path)]);
}

let storeAt: Promise<string> | undefined;
const storePath = () => (storeAt ??= engineInfo().then((i) => `${i.dataDir.replace(/\/$/, "")}/agent/telegram.json`));
let keeping: ReturnType<typeof setTimeout> | undefined;
let restored = false;

async function store() {
  clearTimeout(keeping);
  keeping = undefined;
  if (!restored) return;
  const rows = recent.dump();
  const body = JSON.stringify({ v: 1, recent: rows, people: [...people], groups: [...groups], topics: [...topics] });
  await storePath().then((p) => fsWrite(p, body)).catch((e) => logWarn("agent", `telegram history: ${e instanceof Error ? e.message : String(e)}`));
}
function keep() {
  if (restored) keeping ??= setTimeout(() => void store(), 2000);
}

export async function restore(): Promise<void> {
  if (restored) return;
  const raw = await storePath().then(fsRead).then((f) => (f.binary ? "" : (f.text ?? "")), () => "");
  try {
    const got = JSON.parse(raw || "{}");
    if (Array.isArray(got.recent)) recent.fill(got.recent);
    for (const [k, v] of got.people ?? []) if (!people.has(k)) people.set(k, v);
    for (const [k, v] of got.groups ?? []) if (!groups.has(k)) groups.set(k, v);
    for (const [k, v] of got.topics ?? []) if (!topics.has(k)) topics.set(k, v);
  } catch (e) {
    logWarn("agent", `telegram history: ${e instanceof Error ? e.message : String(e)}`);
  }
  restored = true;
}

export async function forget(): Promise<void> {
  if (keeping) await store();
  restored = false;
  recent.clear();
}

async function sendText(channel: string, text: string, o: { reply?: string; components?: unknown } = {}): Promise<string[]> {
  const { chat, topic } = place(channel);
  const markup = keyboard(o.components);
  const parts = pieces(say(text) || (markup ? "·" : ""), MAX);
  const ids: string[] = [];
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    const sent = await telegramApi("sendMessage", {
      chat_id: chat,
      text: part,
      ...(topic ? { message_thread_id: topic } : {}),
      ...(i === 0 && o.reply ? { reply_parameters: { message_id: Number(o.reply), allow_sending_without_reply: true } } : {}),
      ...(last && markup ? { reply_markup: markup } : {}),
    });
    if (sent?.message_id) {
      const id = String(sent.message_id);
      ids.push(id);
      texts.set(`${channel}|${id}`, part);
      if (last && markup) boards.set(`${channel}|${id}`, buttonRows(o.components));
      keepMine(channel, id, part);
    }
  }
  return ids;
}

async function editMessage(channel: string, message: string, body: unknown) {
  const { chat } = place(channel);
  const comps = componentsOf(body);
  const markup = comps !== undefined ? (keyboard(comps) ?? { inline_keyboard: [] }) : undefined;
  if (comps !== undefined) boards.set(`${channel}|${message}`, buttonRows(comps));
  const content = (body as { content?: string }).content;
  if (content !== undefined) {
    const text = say(content).slice(0, MAX) || "·";
    texts.set(`${channel}|${message}`, text);
    await telegramApi("editMessageText", { chat_id: chat, message_id: Number(message), text, ...(markup ? { reply_markup: markup } : {}) });
  } else if (markup) {
    await telegramApi("editMessageReplyMarkup", { chat_id: chat, message_id: Number(message), reply_markup: markup });
  }
  return { id: message };
}

async function isForum(chat: string): Promise<boolean> {
  const g = groups.get(channelId(chat));
  if (g) return g.forum;
  const got = await telegramApi("getChat", { chat_id: chat }).catch(() => undefined);
  groups.set(channelId(chat), { name: got?.title ?? "", forum: !!got?.is_forum });
  return !!got?.is_forum;
}

async function newTopic(channel: string, name: string): Promise<{ id: string }> {
  const { chat } = place(channel);
  if (!(await isForum(chat))) return cannot("telegram", "주제(토픽)를 켠 그룹에서만 스레드를 만들 수 있어요");
  const t = await telegramApi("createForumTopic", { chat_id: chat, name: name.slice(0, 128) });
  const id = channelId(chat, t.message_thread_id);
  topics.set(id, name);
  return { id };
}

async function api(method: string, path: string, body?: unknown, files?: string[]): Promise<any> {
  const p = apiPath(method, path, body);
  switch (p.op) {
    case "dm": {
      const raw = rawPerson("telegram", p.to);
      return raw ? { id: channelId(raw) } : cannot("telegram", "그 사람과 DM을 열 수 없어요 (먼저 봇에게 말을 걸어야 해요)");
    }
    case "post": {
      const board = componentsOf(body);
      const ids = files?.length && !keyboard(board)
        ? await sendFiles(p.channel, files, contentOf(body), replyOf(body))
        : [...(files?.length ? await sendFiles(p.channel, files) : []), ...(await sendText(p.channel, contentOf(body), { reply: replyOf(body), components: board }))];
      return { id: ids[ids.length - 1] };
    }
    case "edit":
      return editMessage(p.channel, p.message, body ?? {});
    case "delete":
      await telegramApi("deleteMessage", { chat_id: place(p.channel).chat, message_id: Number(p.message) });
      recent.drop(p.channel, p.message);
      keep();
      return {};
    case "pin":
      await telegramApi("pinChatMessage", { chat_id: place(p.channel).chat, message_id: Number(p.message), disable_notification: true });
      return {};
    case "unpin":
      await telegramApi("unpinChatMessage", { chat_id: place(p.channel).chat, message_id: Number(p.message) });
      return {};
    case "recent":
      return [];
    case "thread":
      return newTopic(p.channel, String((body as { name?: string } | undefined)?.name ?? "일"));
    case "room": {
      const { chat, topic } = place(p.channel);
      if (!topic) return cannot("telegram", "그룹 자체는 바꿀 수 없어요");
      const b = (body ?? {}) as { name?: string; archived?: boolean };
      if (b.name) await telegramApi("editForumTopic", { chat_id: chat, message_thread_id: topic, name: b.name.slice(0, 128) }).catch(() => {});
      if (b.archived) await telegramApi("closeForumTopic", { chat_id: chat, message_thread_id: topic }).catch(() => {});
      if (p.method === "DELETE") await telegramApi("deleteForumTopic", { chat_id: chat, message_thread_id: topic });
      return {};
    }
    default:
      return cannot("telegram", `이건 할 수 없어요 (${method} ${path.split("?")[0]})`);
  }
}

async function sendFile(channel: string, path: string, text?: string, replyTo?: string): Promise<string[]> {
  const { chat, topic } = place(channel);
  const caption = text ? say(text) : undefined;
  const m = await telegramSendFile(chat, path, { caption, thread: topic, ...(replyTo ? { replyTo: Number(replyTo) } : {}) });
  if (m) sentFile(channel, m, path, caption);
  return m?.message_id ? [String(m.message_id)] : [];
}

const CAPTION = 1024;

const seen = (path: string) => /\.(png|jpe?g|webp|mp4|mov)$/i.test(path);

async function sendGroup(channel: string, paths: string[], caption?: string, replyTo?: string): Promise<string[]> {
  if (!paths.length) return [];
  const { chat, topic } = place(channel);
  if (paths.length > 1) {
    const album = await telegramSendAlbum(chat, paths, { caption: caption ? say(caption) : undefined, thread: topic, ...(replyTo ? { replyTo: Number(replyTo) } : {}) }).catch((e) => (logWarn("agent", `telegram album: ${e instanceof Error ? e.message : String(e)}`), undefined));
    if (album) {
      album.forEach((m, i) => sentFile(channel, m as Partial<TgMessage>, paths[i], i === 0 && caption ? say(caption) : ""));
      return album.flatMap((m) => (m.message_id ? [String(m.message_id)] : []));
    }
  }
  const ids: string[] = [];
  for (const [i, p] of paths.entries()) ids.push(...(await sendFile(channel, p, i === 0 ? caption : undefined, i === 0 ? replyTo : undefined)));
  return ids;
}

async function sendFiles(channel: string, paths: string[], text = "", replyTo?: string): Promise<string[]> {
  const long = say(text).length > CAPTION;
  const ids = long ? await sendText(channel, text, { reply: replyTo }) : [];
  let caption = long || !text ? undefined : text;
  let reply = long ? undefined : replyTo;
  for (const kind of [paths.filter(seen), paths.filter((p) => !seen(p))]) {
    for (let i = 0; i < kind.length; i += 10) {
      ids.push(...(await sendGroup(channel, kind.slice(i, i + 10), caption, reply)));
      caption = undefined;
      reply = undefined;
    }
  }
  return ids;
}

const pending = new Map<string, { chat: string; topic?: number; timer?: ReturnType<typeof setTimeout> }>();

function answer(id: string, text?: string) {
  const p = pending.get(id);
  if (!p?.timer) return false;
  clearTimeout(p.timer);
  p.timer = undefined;
  void telegramApi("answerCallbackQuery", { callback_query_id: id, ...(text ? { text: text.slice(0, 200) } : {}) }).catch(() => {});
  return true;
}

async function reply(id: string, body: unknown): Promise<any> {
  const raw = id.slice(PREFIX.length);
  const p = pending.get(raw);
  const text = contentOf(body);
  if (ephemeral(body) && answer(raw, say(text))) return { id: "" };
  answer(raw);
  const where = p ? channelId(p.chat, p.topic) : undefined;
  if (!where || (!text.trim() && !componentsOf(body))) return { id: "" };
  const ids = await sendText(where, text, { components: componentsOf(body) });
  return { id: ids[0] };
}

type Asking = { custom_id: string; fields: { id: string; label: string; required: boolean }[]; got: Record<string, string>; channel: string; user: string; message?: string; asked?: string };
const asking = new Map<string, Asking>();

function modalFields(modal: unknown): Asking["fields"] {
  const out: Asking["fields"] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as { type?: number; custom_id?: string; label?: string; required?: boolean; components?: unknown; component?: unknown };
    if (o.type === 4 && o.custom_id) out.push({ id: o.custom_id, label: o.label ?? o.custom_id, required: !!o.required });
    walk(o.components);
    walk(o.component);
  };
  walk((modal as { components?: unknown }).components);
  return out;
}

async function askNext(key: string) {
  const s = asking.get(key)!;
  const f = s.fields.find((x) => !(x.id in s.got));
  if (!f) {
    asking.delete(key);
    give({ kind: "interaction", interaction: { id: `${PREFIX}m${Date.now()}`, kind: "modal", channel: s.channel, guild: null, user: { id: s.user, name: "", bot: false }, message: s.message, custom_id: s.custom_id, fields: s.got } });
    return;
  }
  const ids = await sendText(s.channel, `${f.label}${f.required ? "" : " (없으면 -)"}`).catch(() => [] as string[]);
  s.asked = ids[0];
}

function typedAnswer(m: DiscordMessage): boolean {
  const key = `${m.channel}|${m.author.id}`;
  const s = asking.get(key);
  if (!s) return false;
  const f = s.fields.find((x) => !(x.id in s.got));
  if (!f) return false;
  const v = m.content.trim();
  s.got[f.id] = v === "-" && !f.required ? "" : v;
  void askNext(key);
  return true;
}

function clicked(q: TgCallback) {
  const m = q.message;
  if (!m) return void telegramApi("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {});
  const channel = channelId(m.chat.id, m.is_topic_message ? m.message_thread_id : undefined);
  const b = q.data && q.data !== "-" ? keys.get<Btn>(q.data) : undefined;
  if (!b) return void telegramApi("answerCallbackQuery", { callback_query_id: q.id, text: q.data === "-" ? "" : "지난 버튼이라 못 눌러요" }).catch(() => {});
  const user = { id: q.from.id === me?.id ? bot() : personId("telegram", String(q.from.id)), name: nameOf(q.from), bot: !!q.from.is_bot };
  const guild = m.chat.type === "private" ? null : channelId(m.chat.id);
  const message = String(m.message_id);
  if (b.id && modalFor(b.id)) {
    void telegramApi("answerCallbackQuery", { callback_query_id: q.id }).catch(() => {});
    const modal = modalFor(b.id) as { custom_id: string; title?: string };
    const key = `${channel}|${user.id}`;
    asking.set(key, { custom_id: modal.custom_id, fields: modalFields(modal), got: {}, channel, user: user.id, message });
    if (modal.title) void sendText(channel, `✏️ ${modal.title}`).then(() => askNext(key));
    else void askNext(key);
    return;
  }
  pending.set(q.id, { chat: String(m.chat.id), topic: m.is_topic_message ? m.message_thread_id : undefined, timer: setTimeout(() => answer(q.id), 2500) });
  if (pending.size > 300) pending.delete(pending.keys().next().value!);
  const id = `${PREFIX}${q.id}`;
  if (b.menu) {
    const board = boards.get(`${channel}|${message}`) ?? [];
    const same = board.flat().filter((x) => x.menu === b.menu);
    const values = b.multi ? same.filter((x) => (x.value === b.value ? !x.on : x.on)).map((x) => x.value!) : [b.value!];
    give({ kind: "interaction", interaction: { id, kind: "component", channel, guild, user, message, custom_id: b.menu, values } });
    return;
  }
  give({ kind: "interaction", interaction: { id, kind: "component", channel, guild, user, message, custom_id: b.id } });
}

export function onUpdate(u: TgUpdate) {
  if (u.callback_query) return clicked(u.callback_query);
  if (u.edited_message) {
    recent.change(incoming(u.edited_message));
    return keep();
  }
  const m = u.message;
  if (!m) return;
  see(m);
  if (m.forum_topic_created || m.forum_topic_edited) return;
  const d = incoming(m);
  seePeople([d]);
  recent.add(d);
  keep();
  if (m.chat.type === "private" && m.from && tryClaim("telegram", String(m.from.id), d.content)) {
    void sendText(d.channel, "주인으로 등록했어요. 이제 여기서 일을 시킬 수 있어요");
    return;
  }
  if (typedAnswer(d)) return;
  if (m.chat.type !== "private") logInfo("agent", `telegram ${m.chat.type} message${d.mentions.includes(bot()) ? " mentioning me" : ""}${me?.username ? "" : " (my username is unknown)"}`);
  give({ kind: "message", message: d });
}

export function setMe(x: Me | undefined) {
  me = x;
}

const NEAR: Record<string, string> = { "😂": "🤣", "✅": "👌", "😅": "😁", "🥹": "😢", "😊": "🥰", "🚀": "🔥", "💪": "🔥", "⭐": "🤩", "✨": "🤩" };
export const reactionOf = (emoji: string) => {
  const bare = emoji.replace(/\uFE0F/g, "");
  return NEAR[bare] ?? bare;
};

export const route: ChatRoute = {
  send: (channel, text, replyTo) => sendText(channel, text, { reply: replyTo }),
  sendFile,
  sendFiles,
  react: (channel, message, emoji) => telegramApi("setMessageReaction", { chat_id: place(channel).chat, message_id: Number(message), reaction: [{ type: "emoji", emoji: reactionOf(emoji) }] }),
  unreact: (channel, message) => telegramApi("setMessageReaction", { chat_id: place(channel).chat, message_id: Number(message), reaction: [] }),
  remove: async (channel, message) => {
    await telegramApi("deleteMessage", { chat_id: place(channel).chat, message_id: Number(message) });
    recent.drop(channel, message);
    keep();
  },
  typing: async (channel) => {
    const { chat, topic } = place(channel);
    await telegramApi("sendChatAction", { chat_id: chat, action: "typing", ...(topic ? { message_thread_id: topic } : {}) });
  },
  history: async (channel, before, limit) => recent.list(channel, before, limit),
  search: async (guild, q) => recent.search(guild, q),
  api,
  reply,
  saveFile: (url) => {
    const [, file, ...name] = url.split(":");
    return telegramSaveFile(file, name.join(":") || undefined);
  },
  servers: async () => [...groups].map(([id, g]) => ({ id, name: g.name })),
  channels: async (guild): Promise<DiscordChannel[]> => {
    const g = groups.get(guild);
    const own = [...topics].filter(([id]) => id.startsWith(`${guild}~`)).map(([id, name]) => ({ id, name, kind: "text" }));
    return [{ id: guild, name: g?.name ?? guild, kind: "text" }, ...own];
  },
  channelCreate: async (guild, name) => {
    const t = await newTopic(guild, name);
    return { id: t.id, name, kind: "text" };
  },
  channelDelete: async (channel) => {
    const { chat, topic } = place(channel);
    if (!topic) return cannot("telegram", "그룹은 지울 수 없어요");
    await telegramApi("deleteForumTopic", { chat_id: chat, message_thread_id: topic });
    topics.delete(channel);
  },
};

export const start = telegramStart;
export const stop = () => {
  me = undefined;
  for (const p of pending.values()) clearTimeout(p.timer);
  pending.clear();
  asking.clear();
  return telegramStop();
};

export const lastText = (channel: string, message: string) => texts.get(`${channel}|${message}`) ?? recent.find(channel, message)?.content;
