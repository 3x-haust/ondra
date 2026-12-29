import { AGENT_NAME } from "../lib/freshAgent";
import { chatPrefix, discordApi } from "../lib/native";
import { allowed } from "./discordPeople";
import { setState, state } from "../state/store";
import type { AgentSettings } from "../state/types";

export type Form = NonNullable<AgentSettings["form"]>;

const DEFAULT_MIN = 30;
const MAX_MIN = 240;
const HOOK = "Ondra 변신";

let timer: ReturnType<typeof setTimeout> | undefined;
const hooks = new Map<string, { id: string; token: string } | null>();

const setForm = (form: Form | undefined) => setState("settings", "agent", (a) => (a ? { ...a, form } : a));

export const isDitto = (a: AgentSettings | undefined = state.settings.agent) => !!a && /메타몽|ditto/i.test(a.name);

export function formNow(a: AgentSettings | undefined = state.settings.agent, now = Date.now()): Form | undefined {
  return isDitto(a) && a?.form && a.form.until > now ? a.form : undefined;
}

export function formNote(a: AgentSettings | undefined, now = Date.now()): string {
  const f = formNow(a, now);
  if (!f) return "";
  const left = Math.max(1, Math.round((f.until - now) / 60_000));
  return `지금 너는 ${f.who}(으)로 변신해 있어 (${left}분쯤 남음). 속은 그대로 너라 누가 누군지는 알지만, 겉으로는 ${f.who}가 실제로 할 법한 말과 행동만 해: ${f.who}의 말투, 성격, ${f.who} 입장에서 본 사람 사이(누구를 뭐라고 부르는지, 누구랑 친한지). "주인", "${a?.name || AGENT_NAME}", "변신", 네 일처럼 너만 할 말은 하지 마. 서버 사람이면 그 사람이 실제로 쓴 말을 찾아 읽고 따라 해. 변신이 풀리면 원래 너로 돌아와.`;
}

export function become(o: { who: string; picture?: string; minutes?: number }): { who: string; until: number; picture?: string } | { error: string } {
  if (!isDitto()) return { error: "only Metamong can turn into someone (the agent's name, in Settings › 에이전트)" };
  const who = o.who.trim().slice(0, 80);
  if (!who || /discord|clyde/i.test(who)) return { error: "that name can't be a Discord name (empty, or has discord/clyde in it)" };
  const picture = o.picture?.trim();
  if (picture && !/^https?:\/\//.test(picture)) return { error: "picture is the web address of their picture (https://…), as found by searching" };
  const minutes = Math.min(MAX_MIN, Math.max(1, Math.round(o.minutes ?? DEFAULT_MIN)));
  const until = Date.now() + minutes * 60_000;
  setForm({ who, until, ...(picture ? { picture } : {}) });
  keepTime();
  return { who, until, ...(picture ? { picture } : {}) };
}

export function back(): { back: true } {
  if (timer) clearTimeout(timer), (timer = undefined);
  setForm(undefined);
  return { back: true };
}

export function keepTime() {
  if (timer) clearTimeout(timer), (timer = undefined);
  const f = state.settings.agent?.form;
  if (!f) return;
  const left = f.until - Date.now();
  if (left <= 0) return void back();
  timer = setTimeout(() => void back(), Math.min(left, 2 ** 31 - 1));
}

async function hookOf(channel: string): Promise<{ id: string; token: string } | null> {
  if (hooks.has(channel)) return hooks.get(channel)!;
  let h: { id: string; token: string } | null = null;
  try {
    const list = (await discordApi("GET", `/channels/${channel}/webhooks`)) as { id: string; name?: string; token?: string }[];
    const had = list.find((w) => w.name === HOOK && w.token);
    const made = had ?? ((await discordApi("POST", `/channels/${channel}/webhooks`, { name: HOOK })) as { id: string; token?: string });
    if (made?.id && made.token) h = { id: made.id, token: made.token };
  } catch {
    h = null;
  }
  hooks.set(channel, h);
  return h;
}

export async function sayAsForm(channel: string, text: string, pings: string[] = []): Promise<string[] | undefined> {
  const f = formNow();
  if (!f) return undefined;
  if (chatPrefix(channel) === "sl") return (await import("./messengers/slack")).sendAs(channel, text, f.who, f.picture).catch(() => undefined);
  const h = await hookOf(channel);
  if (!h) return undefined;
  const ids: string[] = [];
  try {
    for (let i = 0; i < text.length; i += 2000) {
      const m = (await discordApi("POST", `/webhooks/${h.id}/${h.token}?wait=true`, { content: text.slice(i, i + 2000), username: f.who, ...(f.picture ? { avatar_url: f.picture } : {}), allowed_mentions: allowed(pings) })) as { id?: string };
      if (m?.id) ids.push(m.id);
    }
  } catch {
    hooks.delete(channel);
    if (!ids.length) return undefined;
  }
  return ids;
}
