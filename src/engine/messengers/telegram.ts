import { engineInfo, farStat, fsKeep, fsRead, modalFor, telegramApi, telegramSaveFile, telegramSendAlbum, telegramSendFile, telegramStart, telegramStop, type ChatRoute, type DiscordChannel, type DiscordMessage } from "../../lib/native";
import { seeChannels, seePeople, seeServers } from "../discordPeople";
import { logInfo, logWarn } from "../../lib/log";
import { agent, apiPath, bot, buttonRows, cannot, componentsOf, contentOf, ephemeral, give, Keys, personId, rawPerson, Recent, replyOf, tryClaim, whyNot, type Btn } from "./common";
import { part, parts, rich, type Entity, type Rich } from "./telegramText";

type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
type TgChat = { id: number; type: string; title?: string; first_name?: string; is_forum?: boolean };
type TgFile = { file_id: string; file_unique_id?: string; file_name?: string; file_size?: number };
export type TgMessage = {
  message_id: number;
  message_thread_id?: number;
  media_group_id?: string;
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

function whoTag(id: string): { text: string; id?: number } | undefined {
  const raw = rawPerson("telegram", id);
  const p = people.get(id) ?? (raw ? people.get(`${PREFIX}${raw}`) : undefined);
  if (!p) return undefined;
  return p.user ? { text: `@${p.user}` } : { text: p.name, ...(raw ? { id: Number(raw) } : {}) };
}
const roomTag = (id: string) => {
  const n = topics.get(id) ?? groups.get(id)?.name;
  return n ? `#${n}` : undefined;
};
const say = (text: string) => rich(text, whoTag, roomTag);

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

type Own = { path: string; size?: number };
const own = new Map<string, Own>();
const ownIds = new Map<string, Own>();
const capped = <T>(map: Map<string, T>, key: string, v: T) => {
  map.delete(key);
  map.set(key, v);
  if (map.size > 300) map.delete(map.keys().next().value!);
};

const sentAs = (m: TgMessage): [TgFile, string][] => {
  const photo = m.photo?.length ? m.photo[m.photo.length - 1] : undefined;
  const all: [TgFile | undefined, string][] = [[photo, "photo.jpg"], [m.animation, "animation.mp4"], [m.animation ? undefined : m.document, "file"], [m.video, "video.mp4"], [m.voice, "voice.ogg"], [m.audio, "audio.mp3"], [m.video_note, "video.mp4"]];
  return all.filter((x): x is [TgFile, string] => !!x[0]);
};

function filesOf(m: TgMessage): string[] {
  return sentAs(m).map(([f, name]) => {
    const mine = f.file_unique_id ? own.get(f.file_unique_id) : undefined;
    if (mine) capped(ownIds, f.file_id, mine);
    return `tg-file:${f.file_id}:${f.file_name ?? name}`;
  });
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
  const [f] = sentAs(m as TgMessage)[0] ?? [];
  if (f?.file_unique_id && !m.photo) capped(own, f.file_unique_id, { path, size: f.file_size });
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
  const body = JSON.stringify({ v: 1, recent: rows, people: [...people], groups: [...groups], topics: [...topics], own: [...own] });
  await storePath().then((p) => fsKeep(p, body)).catch((e) => logWarn("agent", `telegram history: ${e instanceof Error ? e.message : String(e)}`));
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
    for (const [k, v] of got.own ?? []) if (!own.has(k)) own.set(k, v);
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

const refusedMarks = (e: unknown) => /entit/i.test(e instanceof Error ? e.message : String(e));

async function withMarks(method: string, body: Record<string, unknown>, entities: Entity[]): Promise<any> {
  if (!entities.length) return telegramApi(method, body);
  return telegramApi(method, { ...body, entities }).catch((e) => (refusedMarks(e) ? telegramApi(method, body) : Promise.reject(e)));
}

async function sendText(channel: string, text: string, o: { reply?: string; components?: unknown } = {}): Promise<string[]> {
  return sendRich(channel, say(text), o);
}

async function sendRich(channel: string, words: Rich, o: { reply?: string; components?: unknown } = {}): Promise<string[]> {
  const { chat, topic } = place(channel);
  const markup = keyboard(o.components);
  const all = parts(words.text ? words : { text: markup ? "·" : "", entities: [] }, MAX);
  const ids: string[] = [];
  for (const [i, p] of all.entries()) {
    const last = i === all.length - 1;
    const sent = await withMarks("sendMessage", {
      chat_id: chat,
      text: p.text,
      ...(topic ? { message_thread_id: topic } : {}),
      ...(i === 0 && o.reply ? { reply_parameters: { message_id: Number(o.reply), allow_sending_without_reply: true } } : {}),
      ...(last && markup ? { reply_markup: markup } : {}),
    }, p.entities);
    if (sent?.message_id) {
      const id = String(sent.message_id);
      ids.push(id);
      texts.set(`${channel}|${id}`, p.text);
      if (last && markup) boards.set(`${channel}|${id}`, buttonRows(o.components));
      keepMine(channel, id, p.text);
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
    const words = part(say(content), 0, MAX);
    const text = words.text || "·";
    texts.set(`${channel}|${message}`, text);
    await withMarks("editMessageText", { chat_id: chat, message_id: Number(message), text, ...(markup ? { reply_markup: markup } : {}) }, words.entities);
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
      const alone = !!files?.length && !keyboard(board);
      const got = files?.length ? await sendEach(p.channel, files, alone ? contentOf(body) : "", alone ? replyOf(body) : undefined) : { ids: [], failed: [] };
      const ids = alone ? got.ids : [...got.ids, ...(await sendText(p.channel, contentOf(body), { reply: replyOf(body), components: board }))];
      if (got.failed.length) throw new Error(`글과 나머지 파일은 올렸어요. 못 올린 파일만 다시 보내 주세요: ${got.failed.map((f) => `${leafOf(f.path)} (${whyNot(f.error)})`).join(", ")}`);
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

const CAPTION = 1024;
type Words = { caption?: string; entities?: Entity[] };
const wordsOf = (r?: Rich): Words => (r?.text ? { caption: r.text, ...(r.entities.length ? { entities: r.entities } : {}) } : { caption: undefined });

async function sendOne(channel: string, path: string, words?: Rich, replyTo?: string): Promise<string[]> {
  const { chat, topic } = place(channel);
  const m = await telegramSendFile(chat, path, { ...wordsOf(words), thread: topic, ...(replyTo ? { replyTo: Number(replyTo) } : {}) });
  if (m) sentFile(channel, m, path, words?.text);
  return m?.message_id ? [String(m.message_id)] : [];
}

const seen = (path: string) => /\.(png|jpe?g|webp|mp4|m4v|mov)$/i.test(path);

type Sent = { ids: string[]; failed: { path: string; error: unknown }[] };

async function sendEach(channel: string, paths: string[], text = "", replyTo?: string): Promise<Sent> {
  const words = say(text);
  const { chat, topic } = place(channel);
  const long = words.text.length > CAPTION;
  const out: Sent = { ids: long ? await sendRich(channel, words, { reply: replyTo }) : [], failed: [] };
  let caption = long || !words.text ? undefined : words;
  let reply = long ? undefined : replyTo;
  const went = (ids: string[]) => {
    out.ids.push(...ids);
    caption = undefined;
    reply = undefined;
  };
  for (const kind of [paths.filter(seen), paths.filter((p) => !seen(p))]) {
    for (let i = 0; i < kind.length; i += 10) {
      const some = kind.slice(i, i + 10);
      if (some.length > 1) {
        const album = await telegramSendAlbum(chat, some, { ...wordsOf(caption), thread: topic, ...(reply ? { replyTo: Number(reply) } : {}) }).catch((e) => (logWarn("agent", `telegram album: ${e instanceof Error ? e.message : String(e)}`), undefined));
        if (album) {
          album.forEach((m, k) => sentFile(channel, m as Partial<TgMessage>, some[k], k === 0 ? caption?.text : ""));
          went(album.flatMap((m) => (m.message_id ? [String(m.message_id)] : [])));
          continue;
        }
      }
      for (const path of some) {
        try {
          went(await sendOne(channel, path, caption, reply));
        } catch (error) {
          logWarn("agent", `telegram file: ${error instanceof Error ? error.message : String(error)}`);
          out.failed.push({ path, error });
        }
      }
    }
  }
  if (caption) went(await sendRich(channel, caption, { reply }));
  if (!out.ids.length && out.failed.length) throw out.failed[0].error;
  return out;
}

async function sendFiles(channel: string, paths: string[], text = "", replyTo?: string): Promise<string[]> {
  const { ids, failed } = await sendEach(channel, paths, text, replyTo);
  if (failed.length) await sendText(channel, failed.map((f) => `첨부 실패 · ${leafOf(f.path)} · ${whyNot(f.error)}`).join("\n")).catch(() => {});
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
  if (ephemeral(body) && answer(raw, say(text).text)) return { id: "" };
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

const albums = new Map<string, { m: TgMessage; d: DiscordMessage; timer: ReturnType<typeof setTimeout> }>();
export const ALBUM = { ms: 1000 };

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
  if (!m.media_group_id) return arrived(m, d);
  const key = `${m.chat.id}|${m.media_group_id}`;
  const had = albums.get(key);
  if (had) clearTimeout(had.timer);
  const whole = had
    ? { ...had.d, content: [had.d.content, d.content].filter(Boolean).join("\n"), mentions: [...new Set([...had.d.mentions, ...d.mentions])], files: [...had.d.files, ...d.files] }
    : d;
  const first = had?.m ?? m;
  albums.set(key, { m: first, d: whole, timer: setTimeout(() => (albums.delete(key), arrived(first, whole)), ALBUM.ms) });
}

function arrived(m: TgMessage, d: DiscordMessage) {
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

async function saveFile(url: string): Promise<string> {
  const [, file, ...name] = url.split(":");
  const mine = ownIds.get(file);
  const there = mine ? await farStat(mine.path).catch(() => null) : null;
  if (mine && there && !there.dir && !there.sensitive && there.size === mine.size) return mine.path;
  return telegramSaveFile(file, name.join(":") || undefined);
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
  sendFile: (channel, path, text) => sendFiles(channel, [path], text),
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
  saveFile,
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
  for (const x of albums.values()) clearTimeout(x.timer);
  albums.clear();
  asking.clear();
  return telegramStop();
};

export const lastText = (channel: string, message: string) => texts.get(`${channel}|${message}`) ?? recent.find(channel, message)?.content;
