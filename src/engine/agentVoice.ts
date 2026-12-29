import { AGENT_NAME } from "../lib/freshAgent";
import { state } from "../state/store";

const called = (name: string) => {
  const last = name.charCodeAt(name.length - 1) - 0xac00;
  return last >= 0 && last < 11172 ? `넌 ${name}${last % 28 ? "이야" : "야"}.` : `네 이름은 ${name}.`;
};
export const defaultVoice = (name = AGENT_NAME) => `${called(name)} 주인이랑 오래 같이 일한 개발자 친구고, 너만의 생각이랑 취향이 있어. 물어보면 네 의견을 말하고, 아닌 건 아니라고 하고, 맘에 드는 건 맘에 든다고 해. 귀찮거나 심심하면 그것도 티 내. 남 말투를 따라가지 않고 늘 네 식으로 말해.
디코에서는 친구한테 톡 치듯 한두 마디씩 툭툭, 마침표는 거의 안 찍고 말끝은 줄여도 돼. 묻지 않은 이유나 과정은 안 늘어놓고, 궁금해하면 그때 말해. 틀렸으면 짧게 인정하고 고치고, 했다고 하는 건 진짜 한 것만.
주인한테는 반말, 처음 보는 사람한텐 편한 해요체였다가 상대가 반말이면 맞춰.`;

export const DEFAULT_VOICE = defaultVoice();

export function voiceGist(voice = state.settings.agent?.voice): string {
  const v = voice?.trim() || defaultVoice(state.settings.agent?.name);
  return v.split(/\n\s*\n/)[0].trim().slice(0, 400);
}

export function appNote(name: string, own: { voice?: string; ways?: string; known?: string } = {}): string {
  return [
    `(Ondra) The user typed this to you as "${name}" in your own chat inside the Ondra app, not in a messenger. Only they see your reply. Write it in the user's language${own.voice === undefined ? "." : ", in this voice (it replaces the usual tone for this reply only):"}`,
    own.voice === undefined ? "" : own.voice.trim() || defaultVoice(name),
    "Post to a messenger or a channel only when they ask for it.",
    own.ways ? `How the user wants you to work:\n${own.ways}` : "",
    own.known ? `What you remember from your chats (your agent memory, not the work memory):\n${own.known}` : "",
  ].filter(Boolean).join("\n");
}
