import { freshAgent } from "../../lib/freshAgent";
import type { ChatSearch, DiscordEvent, DiscordMessage } from "../../lib/native";
import { chatPrefix } from "../../lib/native";
import { setState, state } from "../../state/store";
import type { AgentSettings, Messenger } from "../../state/types";

export type Via = Exclude<Messenger, "discord">;
export const VIAS: Via[] = ["telegram", "slack", "imessage"];
export const PREFIX: Record<Via, string> = { telegram: "tg", slack: "sl", imessage: "im" };
const BY_PREFIX: Record<string, Via> = { tg: "telegram", sl: "slack", im: "imessage" };
export const APP: Record<Messenger, { en: string; ko: string }> = {
  discord: { en: "Discord", ko: "디스코드" },
  telegram: { en: "Telegram", ko: "텔레그램" },
  slack: { en: "Slack", ko: "슬랙" },
  imessage: { en: "iMessage", ko: "아이메시지" },
};

export const viaOf = (id?: string | null): Messenger => BY_PREFIX[chatPrefix(id) ?? ""] ?? "discord";
export const appOf = (id?: string | null, ko = false) => APP[viaOf(id)][ko ? "ko" : "en"];
export const buttonsIn = (channel?: string | null) => viaOf(channel) !== "imessage";

export const agent = (): AgentSettings | undefined => state.settings.agent;

export const SELF = "ondra";
let deliver: ((ev: DiscordEvent) => void) | undefined;
export function setDeliver(fn: ((ev: DiscordEvent) => void) | undefined) {
  deliver = fn;
}
export const give = (ev: DiscordEvent) => deliver?.(ev);
export const bot = () => SELF;

export function personId(via: Via, raw: string): string {
  const a = agent();
  if (raw && a?.owners?.[via] === raw && a.ownerId) return a.ownerId;
  return `${PREFIX[via]}:${raw}`;
}

export function rawPerson(via: Via, id: string): string | undefined {
  const a = agent();
  if (a?.ownerId && id === a.ownerId) return a.owners?.[via];
  const p = `${PREFIX[via]}:`;
  return id.startsWith(p) ? id.slice(p.length) : undefined;
}

const CLAIM_MS = 15 * 60_000;
let claim: { code: string; until: number } | undefined;
export function claimCode(now = Date.now()): string {
  if (!claim || claim.until < now) claim = { code: String(100000 + Math.floor(Math.random() * 900000)), until: now + CLAIM_MS };
  return claim.code;
}
export const claimOpen = (now = Date.now()) => !!claim && claim.until >= now;

export function tryClaim(via: Via, raw: string, text: string, now = Date.now()): boolean {
  if (!claim || claim.until < now || !raw) return false;
  const said = text.trim().replace(/^\/start(@\S+)?\s*/i, "");
  if (said !== claim.code) return false;
  const a = agent() ?? freshAgent();
  setState("settings", "agent", { ...a, owners: { ...a.owners, [via]: raw }, ...(a.ownerId ? {} : { ownerId: `${PREFIX[via]}:${raw}` }), v: 2 });
  claim = undefined;
  return true;
}

export class Recent {
  private by = new Map<string, DiscordMessage[]>();
  constructor(private most = 80) {}
  add(m: DiscordMessage) {
    const list = this.by.get(m.channel) ?? [];
    if (list.some((x) => x.id === m.id)) return;
    list.push(m);
    if (list.length > this.most) list.splice(0, list.length - this.most);
    this.by.set(m.channel, list);
  }
  list(channel: string, before?: string, limit = 20): DiscordMessage[] {
    const all = this.by.get(channel) ?? [];
    const at = before ? all.findIndex((x) => x.id === before) : -1;
    const upTo = at >= 0 ? all.slice(0, at) : all;
    return upTo.slice(-Math.max(1, Math.min(limit, 100)));
  }
  find(channel: string, id: string) {
    return this.by.get(channel)?.find((x) => x.id === id);
  }
  search(guild: string, q: ChatSearch, page = 25): { total: number; messages: DiscordMessage[] } {
    const want = q.text?.trim().toLowerCase();
    const hits = [...this.by]
      .filter(([c]) => (q.channel ? c === q.channel : c === guild || c.startsWith(`${guild}~`)))
      .flatMap(([, l]) => l)
      .filter((m) => (!q.from || m.author.id === q.from) && (!want || m.content.toLowerCase().includes(want)))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    const from = Math.max(0, Math.floor(q.offset ?? 0));
    return { total: hits.length, messages: hits.slice(from, from + page) };
  }
  dump(): [string, DiscordMessage[]][] {
    return [...this.by];
  }
  fill(rows: [string, DiscordMessage[]][]) {
    for (const [channel, old] of rows) {
      const now = this.by.get(channel) ?? [];
      const have = new Set(now.map((m) => m.id));
      this.by.set(channel, [...old.filter((m) => !have.has(m.id)), ...now].slice(-this.most));
    }
  }
  change(m: DiscordMessage) {
    const list = this.by.get(m.channel);
    const at = list?.findIndex((x) => x.id === m.id) ?? -1;
    if (at >= 0) list![at] = m;
  }
  drop(channel: string, id: string) {
    const list = this.by.get(channel);
    if (list) this.by.set(channel, list.filter((x) => x.id !== id));
  }
  clear() {
    this.by.clear();
  }
}

export function plain(text: string, name: (id: string) => string | undefined = () => undefined, room: (id: string) => string | undefined = () => undefined): string {
  let fence = false;
  return text
    .split("\n")
    .map((l) => {
      if (/^\s*```/.test(l)) return (fence = !fence), l;
      if (fence) return l;
      return l
        .replace(/^-#\s+/, "")
        .replace(/^#{1,3}\s+/, "")
        .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label: string, url: string) => (label === url ? url : `${label} ${url}`))
        .replace(/`([^`\n]+)`/g, "$1")
        .replace(/\*\*(.+?)\*\*/g, "$1")
        .replace(/__(.+?)__/g, "$1")
        .replace(/<a?:([\w~]+):\d+>/g, ":$1:")
        .replace(/<@!?([^>\s|]+)>/g, (_, id: string) => name(id) ?? "")
        .replace(/<#([^>\s|]+)>/g, (_, id: string) => room(id) ?? "")
        .replace(/<t:(\d+)(:\w)?>/g, (_, s: string) => new Date(Number(s) * 1000).toLocaleString());
    })
    .join("\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export type Btn = { label: string; id?: string; url?: string; on?: boolean; off?: boolean; menu?: string; value?: string; multi?: boolean };

type Comp = { type?: number; components?: Comp[]; label?: string; emoji?: { name?: string }; custom_id?: string; url?: string; style?: number; disabled?: boolean; options?: { label: string; value: string; default?: boolean }[]; max_values?: number; placeholder?: string };

export function buttonRows(components: unknown): Btn[][] {
  const rows: Btn[][] = [];
  for (const row of (Array.isArray(components) ? components : []) as Comp[]) {
    const out: Btn[] = [];
    for (const c of row.components ?? []) {
      if (c.type === 2) {
        const label = [c.emoji?.name, c.label].filter(Boolean).join(" ") || "·";
        out.push(c.url ? { label, url: c.url } : { label, id: c.custom_id, on: !!c.disabled && c.style === 3, off: !!c.disabled });
      }
      if (c.type === 3) {
        const multi = (c.max_values ?? 1) > 1;
        for (const o of c.options ?? []) out.push({ label: o.label, menu: c.custom_id, value: o.value, on: !!o.default, off: !!c.disabled, multi });
      }
    }
    if (out.length) rows.push(out);
  }
  return rows;
}

export function numbered(components: unknown): string {
  const all = buttonRows(components).flat();
  if (all.some((b) => b.off)) return "";
  const picks = all.filter((b) => b.id && !b.menu && !b.id.startsWith("ondra:open:") && !b.id.startsWith("ondra:own:"));
  const links = all.filter((b) => b.url);
  return [...picks.map((b, i) => `${i + 1}. ${b.label}`), ...links.map((b) => `${b.label}: ${b.url}`)].join("\n");
}

export class Keys {
  private map = new Map<string, unknown>();
  private n = 0;
  constructor(private most = 2000) {}
  put(v: unknown): string {
    const k = (++this.n).toString(36);
    this.map.set(k, v);
    if (this.map.size > this.most) this.map.delete(this.map.keys().next().value!);
    return k;
  }
  get<T>(k: string): T | undefined {
    return this.map.get(k) as T | undefined;
  }
}

export const ephemeral = (body: unknown) => ((body as { flags?: number } | undefined)?.flags ?? 0) & 64;
export const contentOf = (body: unknown) => String((body as { content?: unknown } | undefined)?.content ?? "");
export const componentsOf = (body: unknown) => (body as { components?: unknown } | undefined)?.components;
export const replyOf = (body: unknown) => (body as { message_reference?: { message_id?: string } } | undefined)?.message_reference?.message_id;

export type ApiPath =
  | { op: "dm"; to: string }
  | { op: "post"; channel: string }
  | { op: "edit"; channel: string; message: string }
  | { op: "delete"; channel: string; message: string }
  | { op: "pin" | "unpin"; channel: string; message: string }
  | { op: "recent"; channel: string }
  | { op: "thread"; channel: string; message?: string }
  | { op: "room"; channel: string; method: string }
  | { op: "other" };

export function apiPath(method: string, path: string, body?: unknown): ApiPath {
  const m = method.toUpperCase();
  const p = path.split("?")[0];
  if (p === "/users/@me/channels" && m === "POST") return { op: "dm", to: String((body as { recipient_id?: string } | undefined)?.recipient_id ?? "") };
  const seg = p.split("/").filter(Boolean).map(decodeURIComponent);
  if (seg[0] !== "channels" || !seg[1]) return { op: "other" };
  const channel = seg[1];
  if (seg.length === 2) return m === "PATCH" || m === "DELETE" ? { op: "room", channel, method: m } : { op: "other" };
  if (seg[2] === "threads" && m === "POST") return { op: "thread", channel };
  if (seg[2] === "pins" && seg[3]) return { op: m === "DELETE" ? "unpin" : "pin", channel, message: seg[3] };
  if (seg[2] !== "messages") return { op: "other" };
  if (seg.length === 3) return m === "POST" ? { op: "post", channel } : m === "GET" ? { op: "recent", channel } : { op: "other" };
  if (seg[3] === "pins" && seg[4]) return { op: m === "DELETE" ? "unpin" : "pin", channel, message: seg[4] };
  if (seg.length === 4) return m === "PATCH" ? { op: "edit", channel, message: seg[3] } : m === "DELETE" ? { op: "delete", channel, message: seg[3] } : { op: "other" };
  if (seg[4] === "threads" && m === "POST") return { op: "thread", channel, message: seg[3] };
  return { op: "other" };
}

export const cannot = (via: Via, what: string) => Promise.reject(new Error(`${APP[via].ko}에서는 ${what}`));

export function whyNot(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/50MB/.test(message)) return "텔레그램은 파일 하나에 50MB까지만 올릴 수 있어요.";
  if (/413|too large|too big|too many bytes|size limit|용량|크기 초과|파일이 너무 커/i.test(message)) return "메신저의 파일 용량 제한을 넘었어요.";
  if (/403|permission|forbidden|not enough rights|권한/i.test(message)) return "이 대화에 파일을 올릴 권한을 확인해 주세요.";
  if (/429|잠시 막|rate limit/i.test(message)) return "메신저가 요청을 잠시 제한했어요.";
  return "파일을 읽거나 메신저에 전송할 수 없었어요.";
}
