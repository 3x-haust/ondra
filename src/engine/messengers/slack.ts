import { modalFor, slackApi, slackSaveFile, slackSendFile, slackStart, slackStop, type ChatRoute, type DiscordChannel, type DiscordMessage } from "../../lib/native";
import { seeChannels, seePeople, seeServers } from "../discordPeople";
import { agent, apiPath, bot, buttonRows, cannot, componentsOf, contentOf, ephemeral, give, Keys, personId, plain, rawPerson, Recent, tryClaim, type Btn } from "./common";

export type SlackMe = { user: string; bot?: string; team: string; teamId: string };
type SlackFile = { url_private_download?: string; url_private?: string; name?: string };
export type SlackEvent = {
  type: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  text?: string;
  ts: string;
  thread_ts?: string;
  parent_user_id?: string;
  channel?: string;
  channel_type?: string;
  files?: SlackFile[];
};

const PREFIX = "sl:";
export const recent = new Recent();
const keys = new Keys();
const names = new Map<string, { name: string; user?: string }>();
const rooms = new Map<string, string>();
const texts = new Map<string, string>();
let me: SlackMe | undefined;

export const place = (id: string): { channel: string; thread?: string } => {
  const [channel, thread] = id.slice(PREFIX.length).split("~");
  return { channel, ...(thread ? { thread } : {}) };
};
export const channelId = (channel: string, thread?: string) => `${PREFIX}${channel}${thread ? `~${thread}` : ""}`;
const dmRoom = (channel: string) => channel.startsWith("D");

function whoTag(id: string): string | undefined {
  const raw = rawPerson("slack", id);
  return raw ? `<@${raw}>` : undefined;
}

export function toSlack(text: string): string {
  return plain(
    text.replace(/\*\*([^*\n]+)\*\*/g, "*$1*"),
    whoTag,
    (id) => (id.startsWith(PREFIX) ? `<#${place(id).channel}>` : undefined),
  );
}

export function fromSlack(text: string): { text: string; mentions: string[] } {
  const mentions = new Set<string>();
  const out = text
    .replace(/<@([UW][A-Z0-9]+)(\|[^>]*)?>/g, (_, u: string) => {
      const id = u === me?.user ? bot() : personId("slack", u);
      mentions.add(id);
      return `<@${id}>`;
    })
    .replace(/<#([CG][A-Z0-9]+)(\|([^>]*))?>/g, (_, c: string, __: string, name?: string) => `#${name || rooms.get(c) || c}`)
    .replace(/<!(here|channel|everyone)(\|[^>]*)?>/g, "@$1")
    .replace(/<((?:https?|mailto):[^|>]+)(\|[^>]*)?>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  return { text: out, mentions: [...mentions] };
}

const at = (ts: string) => new Date(Math.round(Number(ts) * 1000)).toISOString();

async function nameOf(user: string): Promise<{ name: string; user?: string }> {
  const known = names.get(user);
  if (known) return known;
  const got = await slackApi("users.info", { user }).catch(() => undefined);
  const u = got?.user;
  const n = { name: u?.profile?.display_name || u?.real_name || u?.name || user, user: u?.name };
  names.set(user, n);
  return n;
}

async function roomName(channel: string): Promise<string> {
  const known = rooms.get(channel);
  if (known !== undefined) return known;
  const got = await slackApi("conversations.info", { channel }).catch(() => undefined);
  const name = got?.channel?.name ?? "";
  rooms.set(channel, name);
  return name;
}

export function shaped(e: SlackEvent, channel: string, who: { name: string; user?: string }): DiscordMessage {
  const mine = !!me && (e.user === me.user || (!!e.bot_id && e.bot_id === me.bot));
  const said = fromSlack(e.text ?? "");
  const threaded = !!e.thread_ts && e.thread_ts !== e.ts;
  const here = threaded ? channelId(channel, e.thread_ts) : channelId(channel);
  return {
    id: e.ts,
    channel: here,
    guild: dmRoom(channel) ? null : `${PREFIX}${me?.teamId ?? "team"}`,
    author: mine ? { id: bot(), name: agent()?.name ?? "", bot: true } : { id: e.user ? personId("slack", e.user) : `${PREFIX}${e.bot_id ?? "?"}`, name: who.name, bot: !e.user, ...(who.user ? { user: who.user } : {}) },
    content: said.text,
    mentions: said.mentions,
    reply_to: threaded && e.parent_user_id ? (e.parent_user_id === me?.user ? bot() : personId("slack", e.parent_user_id)) : null,
    reply_msg: threaded ? (e.thread_ts ?? null) : null,
    files: (e.files ?? []).map((f) => f.url_private_download ?? f.url_private).filter((u): u is string => !!u),
    at: at(e.ts),
  };
}

const KEEP = new Set([undefined, "file_share", "thread_broadcast", "me_message"]);

async function onMessage(e: SlackEvent) {
  if (e.type !== "message" || !KEEP.has(e.subtype) || !e.channel) return;
  const who = e.user ? await nameOf(e.user) : { name: "bot" };
  const m = shaped(e, e.channel, who);
  if (!dmRoom(e.channel)) {
    const guild = m.guild!;
    seeServers([{ id: guild, name: me?.team ?? "Slack" }]);
    seeChannels([{ id: channelId(e.channel), name: await roomName(e.channel), kind: "text" }], guild);
  }
  seePeople([m]);
  recent.add(m);
  if (m.author.id === bot()) return;
  if (dmRoom(e.channel) && e.user && tryClaim("slack", e.user, m.content)) {
    void sendText(m.channel, "주인으로 등록했어요. 이제 여기서 일을 시킬 수 있어요");
    return;
  }
  give({ kind: "message", message: m });
}

const pt = (text: string, most = 75) => ({ type: "plain_text", text: (text || "·").slice(0, most), emoji: true });

export function blocks(text: string, components: unknown): unknown[] | undefined {
  const rows = buttonRows(components);
  if (!rows.length) return undefined;
  const out: unknown[] = [];
  if (text.trim()) out.push({ type: "section", text: { type: "mrkdwn", text: text.slice(0, 3000) } });
  if (rows.flat().some((b) => b.off)) {
    const chosen = rows.flat().filter((b) => b.on && !b.menu);
    if (chosen.length) out.push({ type: "context", elements: [{ type: "mrkdwn", text: chosen.map((b) => `✓ ${b.label}`).join("  ") }] });
    return out;
  }
  for (const row of rows) {
    const elements: unknown[] = [];
    const menus = new Map<string, Btn[]>();
    for (const b of row) {
      if (b.menu) menus.set(b.menu, [...(menus.get(b.menu) ?? []), b]);
      else if (b.url) elements.push({ type: "button", text: pt(b.label), url: b.url, action_id: `url:${keys.put(b.url)}` });
      else if (b.id) elements.push({ type: "button", text: pt(b.label), action_id: b.id.slice(0, 255), value: "1" });
    }
    for (const [id, opts] of menus) {
      const options = opts.slice(0, 100).map((o) => ({ text: pt(o.label), value: (o.value ?? "").slice(0, 150) }));
      const chosen = options.filter((_, i) => opts[i].on);
      const multi = opts.some((o) => o.multi);
      elements.push({
        type: multi ? "multi_static_select" : "static_select",
        action_id: id.slice(0, 255),
        placeholder: pt(opts[0]?.label.split(":")[0] ?? "고르기", 150),
        options,
        ...(multi ? (chosen.length ? { initial_options: chosen } : {}) : chosen[0] ? { initial_option: chosen[0] } : {}),
      });
    }
    if (elements.length) out.push({ type: "actions", elements: elements.slice(0, 25) });
  }
  return out;
}

async function sendText(channel: string, text: string, o: { components?: unknown; as?: { username: string; icon_url?: string } } = {}): Promise<string[]> {
  const { channel: c, thread } = place(channel);
  const body = toSlack(text);
  const b = blocks(body, o.components);
  if (!body && !b) return [];
  const sent = await slackApi("chat.postMessage", { channel: c, text: body || "·", ...(thread ? { thread_ts: thread } : {}), ...(b ? { blocks: b } : {}), ...(o.as ?? {}), unfurl_links: false });
  const id = sent?.ts as string | undefined;
  if (!id) return [];
  texts.set(`${c}|${id}`, body);
  recent.add({ id, channel, guild: null, author: { id: bot(), name: agent()?.name ?? "", bot: true }, content: body, mentions: [], files: [], at: at(id) });
  return [id];
}

async function editMessage(channel: string, message: string, body: unknown) {
  const { channel: c } = place(channel);
  const content = (body as { content?: string }).content;
  const text = content !== undefined ? toSlack(content) : (texts.get(`${c}|${message}`) ?? "");
  if (content !== undefined) texts.set(`${c}|${message}`, text);
  const comps = componentsOf(body);
  const b = comps !== undefined ? (blocks(text, comps) ?? (text ? [{ type: "section", text: { type: "mrkdwn", text: text.slice(0, 3000) } }] : [])) : undefined;
  await slackApi("chat.update", { channel: c, ts: message, text: text || "·", ...(b ? { blocks: b } : {}) });
  return { id: message };
}

async function api(method: string, path: string, body?: unknown, files?: string[]): Promise<any> {
  const p = apiPath(method, path, body);
  switch (p.op) {
    case "dm": {
      const raw = rawPerson("slack", p.to);
      if (!raw) return cannot("slack", "그 사람과 DM을 열 수 없어요");
      const got = await slackApi("conversations.open", { users: raw });
      return { id: channelId(got.channel.id) };
    }
    case "post": {
      for (const f of files ?? []) await sendFile(p.channel, f);
      const ids = await sendText(p.channel, contentOf(body), { components: componentsOf(body) });
      return { id: ids[0] };
    }
    case "edit":
      return editMessage(p.channel, p.message, body ?? {});
    case "delete":
      await slackApi("chat.delete", { channel: place(p.channel).channel, ts: p.message });
      recent.drop(p.channel, p.message);
      return {};
    case "pin":
      await slackApi("pins.add", { channel: place(p.channel).channel, timestamp: p.message });
      return {};
    case "unpin":
      await slackApi("pins.remove", { channel: place(p.channel).channel, timestamp: p.message });
      return {};
    case "recent":
      return [];
    case "thread": {
      const { channel: c } = place(p.channel);
      if (p.message) return { id: channelId(c, p.message) };
      const ids = await sendText(p.channel, `🧵 ${String((body as { name?: string } | undefined)?.name ?? "")}`);
      return ids[0] ? { id: channelId(c, ids[0]) } : cannot("slack", "스레드를 만들지 못했어요");
    }
    case "room":
      if (p.method === "DELETE" && !place(p.channel).thread) {
        await slackApi("conversations.archive", { channel: place(p.channel).channel });
      }
      return {};
    default:
      return cannot("slack", `이건 할 수 없어요 (${method} ${path.split("?")[0]})`);
  }
}

async function sendFile(channel: string, path: string, text?: string): Promise<string[]> {
  const { channel: c, thread } = place(channel);
  await slackSendFile(c, path, { text: text ? toSlack(text) : undefined, thread });
  return [];
}

const EMOJI: Record<string, string> = {
  "👍": "+1", "👎": "-1", "😂": "joy", "🤣": "rolling_on_the_floor_laughing", "❤️": "heart", "🎉": "tada", "👀": "eyes", "✅": "white_check_mark", "🔥": "fire", "😭": "sob",
  "🙏": "pray", "😅": "sweat_smile", "😮": "open_mouth", "👏": "clap", "💯": "100", "🥲": "smiling_face_with_tear", "😢": "cry", "😆": "laughing", "🤔": "thinking_face", "👌": "ok_hand",
  "😍": "heart_eyes", "🙌": "raised_hands", "😎": "sunglasses", "💀": "skull", "🫡": "saluting_face", "😊": "blush", "🙂": "slightly_smiling_face", "😉": "wink", "🥹": "face_holding_back_tears", "😳": "flushed",
  "🤯": "exploding_head", "💪": "muscle", "✨": "sparkles", "⭐": "star", "🚀": "rocket", "🤝": "handshake", "😴": "sleeping", "🤷": "shrug", "🙃": "upside_down_face", "😡": "rage",
};
export const emojiName = (e: string) => {
  const t = e.trim();
  const named = /^:([\w+-]+):$/.exec(t)?.[1];
  return named ?? EMOJI[t] ?? EMOJI[t.replace(/️/g, "")];
};

async function react(channel: string, message: string, emoji: string, on: boolean) {
  const name = emojiName(emoji);
  if (!name) return;
  await slackApi(on ? "reactions.add" : "reactions.remove", { channel: place(channel).channel, timestamp: message, name });
}

async function history(channel: string, before?: string, limit = 20): Promise<DiscordMessage[]> {
  const { channel: c, thread } = place(channel);
  const got = thread
    ? await slackApi("conversations.replies", { channel: c, ts: thread, limit: Math.min(limit + 1, 100), ...(before ? { latest: before, inclusive: false } : {}) })
    : await slackApi("conversations.history", { channel: c, limit: Math.min(limit, 100), ...(before ? { latest: before, inclusive: false } : {}) });
  const list = ((got?.messages ?? []) as SlackEvent[]).filter((e) => KEEP.has(e.subtype) || e.bot_id);
  const out: DiscordMessage[] = [];
  for (const e of list) {
    const who = e.user ? await nameOf(e.user) : { name: "bot" };
    out.push(shaped({ ...e, thread_ts: thread ? (e.ts === thread ? undefined : thread) : undefined }, c, who));
  }
  const sorted = out.sort((x, y) => Number(x.id) - Number(y.id)).map((m) => (thread ? { ...m, channel } : m));
  return sorted.slice(-limit);
}

type Clicked = { channel: string; thread?: string; user: string; at: number };
const pending = new Map<string, Clicked>();
let clicks = 0;

async function reply(id: string, body: unknown): Promise<any> {
  const p = pending.get(id);
  if (!p) return { id: "" };
  const text = toSlack(contentOf(body));
  if (ephemeral(body)) {
    await slackApi("chat.postEphemeral", { channel: p.channel, user: p.user, text: text || "·", ...(p.thread ? { thread_ts: p.thread } : {}) });
    return { id: "" };
  }
  const ids = await sendText(channelId(p.channel, p.thread), contentOf(body), { components: componentsOf(body) });
  return { id: ids[0] };
}

export function slackModal(modal: unknown, meta: Record<string, unknown>): unknown {
  const m = modal as { custom_id: string; title?: string };
  const fields: unknown[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as { type?: number; custom_id?: string; label?: string; required?: boolean; style?: number; value?: string; placeholder?: string; max_length?: number; components?: unknown };
    if (o.type === 4 && o.custom_id)
      fields.push({
        type: "input",
        block_id: o.custom_id,
        optional: !o.required,
        label: pt(o.label ?? o.custom_id, 2000),
        element: { type: "plain_text_input", action_id: "v", multiline: o.style === 2, ...(o.value ? { initial_value: o.value } : {}), ...(o.placeholder ? { placeholder: pt(o.placeholder, 150) } : {}), ...(o.max_length ? { max_length: o.max_length } : {}) },
      });
    walk(o.components);
  };
  walk((modal as { components?: unknown }).components);
  return { type: "modal", callback_id: "ondra", private_metadata: JSON.stringify({ ...meta, custom_id: m.custom_id }).slice(0, 3000), title: pt(m.title ?? "Ondra", 24), submit: pt("보내기", 24), close: pt("닫기", 24), blocks: fields };
}

type Action = { action_id: string; type: string; value?: string; selected_option?: { value: string }; selected_options?: { value: string }[] };
type Interactive = {
  type: string;
  user: { id: string; name?: string; username?: string };
  trigger_id?: string;
  channel?: { id: string };
  container?: { channel_id?: string; message_ts?: string; thread_ts?: string };
  message?: { ts: string; thread_ts?: string };
  actions?: Action[];
  view?: { private_metadata?: string; state?: { values?: Record<string, Record<string, { value?: string | null }>> } };
};

async function onInteractive(p: Interactive) {
  const user = { id: p.user.id === me?.user ? bot() : personId("slack", p.user.id), name: (await nameOf(p.user.id)).name, bot: false };
  if (p.type === "view_submission") {
    const meta = JSON.parse(p.view?.private_metadata || "{}") as { custom_id?: string; channel?: string; message?: string };
    if (!meta.custom_id || !meta.channel) return;
    const fields: Record<string, string> = {};
    for (const [block, v] of Object.entries(p.view?.state?.values ?? {})) fields[block] = v.v?.value ?? "";
    give({ kind: "interaction", interaction: { id: `${PREFIX}v${++clicks}`, kind: "modal", channel: meta.channel, guild: null, user, message: meta.message, custom_id: meta.custom_id, fields } });
    return;
  }
  if (p.type !== "block_actions" || !p.actions?.length) return;
  const act = p.actions[0];
  if (act.action_id.startsWith("url:")) return;
  const c = p.channel?.id ?? p.container?.channel_id;
  if (!c) return;
  const ts = p.message?.ts ?? p.container?.message_ts;
  const thread = p.message?.thread_ts && p.message.thread_ts !== ts ? p.message.thread_ts : p.container?.thread_ts !== ts ? p.container?.thread_ts : undefined;
  const channel = channelId(c, thread);
  const modal = modalFor(act.action_id);
  if (modal && p.trigger_id) {
    await slackApi("views.open", { trigger_id: p.trigger_id, view: slackModal(modal, { channel, message: ts }) }).catch(() => {});
    return;
  }
  const id = `${PREFIX}i${++clicks}`;
  pending.set(id, { channel: c, thread, user: p.user.id, at: Date.now() });
  if (pending.size > 300) pending.delete(pending.keys().next().value!);
  const guild = dmRoom(c) ? null : `${PREFIX}${me?.teamId ?? "team"}`;
  const values = act.selected_options ? act.selected_options.map((o) => o.value) : act.selected_option ? [act.selected_option.value] : undefined;
  give({ kind: "interaction", interaction: { id, kind: "component", channel, guild, user, message: ts, custom_id: act.action_id, ...(values ? { values } : {}) } });
}

export function onEvent(type: string, payload: { event?: SlackEvent } & Partial<Interactive>) {
  if (type === "events_api" && payload.event) return void onMessage(payload.event);
  if (type === "interactive" && payload.type && payload.user) return void onInteractive(payload as Interactive);
}

export function setMe(x: SlackMe | undefined) {
  me = x;
}

export const sendAs = (channel: string, text: string, who: string, picture?: string) => sendText(channel, text, { as: { username: who.slice(0, 80), ...(picture ? { icon_url: picture } : {}) } });

export const route: ChatRoute = {
  send: (channel, text) => sendText(channel, text),
  sendFile,
  sendFiles: async (channel, paths, text) => {
    for (const [i, p] of paths.entries()) await sendFile(channel, p, i === 0 ? text : undefined);
    return [];
  },
  react: (channel, message, emoji) => react(channel, message, emoji, true),
  unreact: (channel, message, emoji) => react(channel, message, emoji, false),
  remove: async (channel, message) => {
    await slackApi("chat.delete", { channel: place(channel).channel, ts: message });
    recent.drop(channel, message);
  },
  typing: async () => {},
  history,
  api,
  reply,
  saveFile: (url) => slackSaveFile(url),
  servers: async () => (me ? [{ id: `${PREFIX}${me.teamId}`, name: me.team }] : []),
  channels: async (): Promise<DiscordChannel[]> => {
    const got = await slackApi("users.conversations", { types: "public_channel,private_channel", exclude_archived: true, limit: 200 });
    return ((got?.channels ?? []) as { id: string; name: string; topic?: { value?: string } }[]).map((c) => (rooms.set(c.id, c.name), { id: channelId(c.id), name: c.name, kind: "text", topic: c.topic?.value || null }));
  },
  channelCreate: async (_guild, name, o) => {
    const clean = name.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "ondra";
    const made = await slackApi("conversations.create", { name: clean, is_private: !!o.only?.length });
    const c = made.channel as { id: string; name: string };
    const owners = (o.only ?? []).map((id) => rawPerson("slack", id)).filter(Boolean);
    if (owners.length) await slackApi("conversations.invite", { channel: c.id, users: owners.join(",") }).catch(() => {});
    if (o.topic) await slackApi("conversations.setTopic", { channel: c.id, topic: o.topic }).catch(() => {});
    rooms.set(c.id, c.name);
    return { id: channelId(c.id), name: c.name, kind: "text" };
  },
  channelDelete: async (channel) => {
    await slackApi("conversations.archive", { channel: place(channel).channel });
  },
};

export const start = slackStart;
export const stop = () => {
  me = undefined;
  pending.clear();
  return slackStop();
};
